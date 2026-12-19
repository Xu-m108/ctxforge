import { normalizeConfig, validateConfig } from '../core/config.js';
import { hydrateSkills } from '../core/discover.js';
import { estimateTokens } from '../core/tokens.js';
import { buildIndex, createHashingEmbedding, recall } from './recall.js';
import { scoreScenarios } from './scenarios.js';
import { matchFlow, resolveFlowStep, flowSummary } from './flows.js';
import { fuse } from './fusion.js';
import { buildFallback } from './fallback.js';
import { applyBudget } from '../runtime/budget.js';

const EXPLICIT_SKILL = /(?:^|\s)@(?:skill:)?([a-z0-9][a-z0-9-]*)/i;
const EXPLICIT_FLOW = /(?:^|\s)\/(?:flow:)?([a-z0-9][a-z0-9-]*)/i;

function tokenCost(skill) {
  if (Number.isFinite(skill.tokens) && skill.tokens > 0) return skill.tokens;
  return estimateTokens(skill.body || skill.description || '');
}

function selectedItem(skill, score, reasons) {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    tokens: tokenCost(skill),
    path: skill.path,
    score,
    blocked: false,
    reasons,
    components: {},
  };
}

function parseExplicit(request, config) {
  const skillMatch = request.match(EXPLICIT_SKILL);
  if (skillMatch && config.skills.some((skill) => skill.id === skillMatch[1])) {
    return { skill: skillMatch[1], flow: null };
  }

  const flowMatch = request.match(EXPLICIT_FLOW);
  if (flowMatch && config.flows[flowMatch[1]]) {
    return { skill: null, flow: flowMatch[1] };
  }

  return { skill: null, flow: null };
}

export async function createRouter(inputConfig, options = {}) {
  const config = normalizeConfig(inputConfig);
  const validation = validateConfig(config);
  if (!validation.valid) {
    const error = new Error(`配置校验失败:\n- ${validation.errors.join('\n- ')}`);
    error.validation = validation;
    throw error;
  }

  config.skills = await hydrateSkills(config.skills, { cwd: options.cwd });
  for (const skill of config.skills) {
    if (!skill.tokens) skill.tokens = tokenCost(skill);
  }

  const skillMap = new Map(config.skills.map((skill) => [skill.id, skill]));
  const embeddingProvider =
    options.embeddingProvider ??
    (options.vector === 'hash' ? createHashingEmbedding() : null);
  const index = await buildIndex(config.skills, { embeddingProvider });
  const sessionCache = new Map();
  const vectorThreshold = config.routing.vectorThreshold ?? 0.2;

  function remember(sessionId, phase, result, flowId = null) {
    if (sessionId) sessionCache.set(sessionId, { phase: phase ?? null, result, flowId });
    return result;
  }

  function clearSession(sessionId) {
    if (sessionId) sessionCache.delete(sessionId);
    else sessionCache.clear();
  }

  async function route(request, context = {}) {
    const text = String(request ?? '').trim();
    const explicit = parseExplicit(text, config);
    const phase = context.phase ?? null;

    const cachedEntry = context.sessionId ? sessionCache.get(context.sessionId) : null;

    if (cachedEntry && !context.force && !explicit.skill && !explicit.flow && cachedEntry.phase === phase) {
      return { ...cachedEntry.result, cached: true };
    }

    const inheritedFlowId =
      !explicit.skill && !context.force && cachedEntry ? cachedEntry.flowId ?? null : null;
    const requestedFlowId = explicit.flow ?? context.flowId ?? inheritedFlowId;

    const flowMatch = explicit.skill
      ? null
      : matchFlow({
          request: text,
          context: { ...context, flowId: requestedFlowId },
          config,
        });

    if (flowMatch?.type === 'missing') {
      return remember(context.sessionId, phase, {
        request: text,
        mode: 'fallback',
        scenarios: [],
        flow: null,
        selected: [],
        dropped: [],
        candidates: [],
        estimatedTokens: 0,
        overBudget: false,
        fallback: buildFallback({
          reason: 'explicit_missing',
          config,
          query: text,
        }),
        cached: false,
        warnings: [`流程不存在: ${flowMatch.id}`],
      });
    }

    if (flowMatch?.type === 'flow') {
      const current = resolveFlowStep(flowMatch.flow, context);
      const skill = current.step ? skillMap.get(current.step.skill) : null;

      if (!skill) {
        return remember(context.sessionId, phase, {
          request: text,
          mode: 'fallback',
          scenarios: [],
          flow: flowSummary(flowMatch.flow, current),
          selected: [],
          dropped: [],
          candidates: [],
          estimatedTokens: 0,
          overBudget: false,
          fallback: buildFallback({
            reason: 'explicit_missing',
            config,
            query: text,
          }),
          cached: false,
          warnings: [`流程 ${flowMatch.flow.id} 的当前步骤没有可用技能`],
        });
      }

      const item = selectedItem(skill, 1, [
        `flow:${flowMatch.flow.id}`,
        ...(current.step.phase ? [`phase:${current.step.phase}`] : []),
        ...flowMatch.reasons,
      ]);

      return remember(context.sessionId, phase, {
        request: text,
        mode: 'flow',
        scenarios: [],
        flow: flowSummary(flowMatch.flow, current),
        selected: [item],
        dropped: [],
        candidates: [],
        estimatedTokens: item.tokens,
        overBudget: false,
        fallback: null,
        cached: false,
        warnings: [],
      }, flowMatch.flow.id);
    }

    if (explicit.skill) {
      const skill = skillMap.get(explicit.skill);
      const item = selectedItem(skill, 1, [`explicit:${explicit.skill}`]);
      const budget = applyBudget([item], {
        maxTokens: config.routing.maxTokens,
        requiredIds: [skill.id],
      });

      return remember(context.sessionId, phase, {
        request: text,
        mode: 'skills',
        scenarios: [],
        flow: null,
        selected: budget.selected,
        dropped: budget.dropped,
        candidates: [],
        estimatedTokens: budget.estimatedTokens,
        overBudget: budget.overBudget,
        fallback: null,
        cached: false,
        warnings: budget.overBudget ? ['显式指定的技能超过预算，仍按指定加载'] : [],
      });
    }

    const scenarioResult = scoreScenarios(text, context, config);
    const recalled = await recall({
      request: text,
      skills: config.skills,
      index,
      activeScenarios: scenarioResult.active,
      config,
      vectorThreshold,
    });

    const scored = fuse({
      request: text,
      candidates: recalled.candidates,
      activeScenarios: scenarioResult.active,
      config,
      usage: context.usage ?? {},
      vectorThreshold,
    }).filter((candidate) => !candidate.blocked && candidate.score > 0);

    if (scored.length === 0) {
      return remember(context.sessionId, phase, {
        request: text,
        mode: 'fallback',
        scenarios: scenarioResult.active,
        scenarioScores: scenarioResult.all,
        flow: null,
        selected: [],
        dropped: [],
        candidates: [],
        estimatedTokens: 0,
        overBudget: false,
        fallback: buildFallback({ reason: 'no_match', config, query: text }),
        cached: false,
        warnings: [],
      });
    }

    const top = scored[0];
    const second = scored[1];

    if (top.score < config.routing.threshold) {
      return remember(context.sessionId, phase, {
        request: text,
        mode: 'fallback',
        scenarios: scenarioResult.active,
        scenarioScores: scenarioResult.all,
        flow: null,
        selected: [],
        dropped: [],
        candidates: scored.slice(0, config.routing.maxCandidates),
        estimatedTokens: 0,
        overBudget: false,
        fallback: buildFallback({
          reason: 'low_confidence',
          candidates: scored,
          config,
          query: text,
        }),
        cached: false,
        warnings: [],
      });
    }

    const margin = second ? top.score - second.score : 1;
    if (second && margin < config.routing.margin && top.score < config.routing.highConfidence) {
      return remember(context.sessionId, phase, {
        request: text,
        mode: 'fallback',
        scenarios: scenarioResult.active,
        scenarioScores: scenarioResult.all,
        flow: null,
        selected: [],
        dropped: [],
        candidates: scored.slice(0, config.routing.maxCandidates),
        estimatedTokens: 0,
        overBudget: false,
        fallback: buildFallback({
          reason: 'ambiguous',
          candidates: scored,
          config,
          query: text,
        }),
        cached: false,
        warnings: [],
      });
    }

    const desired = scored
      .filter(
        (candidate) =>
          candidate.score >= config.routing.threshold &&
          candidate.score >= top.score * config.routing.relativeThreshold,
      )
      .slice(0, config.routing.topK);
    const budget = applyBudget(desired, { maxTokens: config.routing.maxTokens });

    if (budget.selected.length === 0) {
      return remember(context.sessionId, phase, {
        request: text,
        mode: 'fallback',
        scenarios: scenarioResult.active,
        scenarioScores: scenarioResult.all,
        flow: null,
        selected: [],
        dropped: budget.dropped,
        candidates: scored.slice(0, config.routing.maxCandidates),
        estimatedTokens: 0,
        overBudget: true,
        fallback: buildFallback({
          reason: 'budget_exceeded',
          candidates: scored,
          config,
          query: text,
        }),
        cached: false,
        warnings: ['所有候选都超过 token 预算'],
      });
    }

    const warnings = [];
    if (budget.dropped.length > 0) {
      warnings.push(
        `预算限制丢弃了 ${budget.dropped.length} 个候选: ${budget.dropped
          .map((item) => item.id)
          .join(', ')}`,
      );
    }
    if (budget.overBudget) warnings.push('必需技能已超过预算');

    return remember(context.sessionId, phase, {
      request: text,
      mode: 'skills',
      scenarios: scenarioResult.active,
      scenarioScores: scenarioResult.all,
      flow: null,
      selected: budget.selected,
      dropped: budget.dropped,
      candidates: scored.slice(0, config.routing.maxCandidates),
      estimatedTokens: budget.estimatedTokens,
      overBudget: budget.overBudget,
      fallback:
        budget.dropped.length > 0
          ? buildFallback({
              reason: 'budget_exceeded',
              candidates: budget.dropped,
              config,
              query: text,
            })
          : null,
      cached: false,
      warnings,
    });
  }

  return {
    config,
    skills: config.skills,
    index,
    route,
    clearSession,
    embeddingProvider,
  };
}
