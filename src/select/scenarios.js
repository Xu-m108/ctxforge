import { includesPhrase, tokenize, uniqueTokens, clamp } from './text.js';
import { matchesGlob, normalizePath } from '../core/glob.js';

function keywordMatch(request, keyword) {
  if (includesPhrase(request, keyword)) return 1;

  const keywordTokens = uniqueTokens(keyword);
  if (keywordTokens.length === 0) return 0;

  const requestTokens = new Set(tokenize(request));
  const hits = keywordTokens.filter((token) => requestTokens.has(token)).length;
  return hits / keywordTokens.length >= 0.8 ? 0.8 : 0;
}

function fileSignal(scenario, context) {
  const globs = scenario.fileGlobs ?? [];
  if (globs.length === 0) return { score: 0, configured: false, matches: [] };

  const files = [
    ...(Array.isArray(context.files) ? context.files : []),
    ...(Array.isArray(context.projectSignals?.files) ? context.projectSignals.files : []),
  ].map(normalizePath);

  const matches = [];
  for (const file of files) {
    for (const glob of globs) {
      if (matchesGlob(file, glob)) {
        matches.push(file);
        break;
      }
    }
  }

  return { score: matches.length > 0 ? 1 : 0, configured: true, matches };
}

function projectSignal(scenario, context) {
  const signals = scenario.projectSignals ?? {};
  const dependencies = signals.dependencies ?? [];
  const fileGlobs = signals.files ?? [];
  const availableDependencies = context.projectSignals?.dependencies ?? [];
  const availableFiles = [
    ...(Array.isArray(context.files) ? context.files : []),
    ...(Array.isArray(context.projectSignals?.files) ? context.projectSignals.files : []),
  ];

  const checks = [];
  const matches = [];

  if (dependencies.length > 0) {
    const matched = dependencies.filter((dependency) =>
      availableDependencies.some(
        (available) => available === dependency || available.startsWith(`${dependency}/`),
      ),
    );
    checks.push(matched.length > 0 ? 1 : 0);
    matches.push(...matched);
  }

  if (fileGlobs.length > 0) {
    const matched = availableFiles.filter((file) =>
      fileGlobs.some((glob) => matchesGlob(file, glob)),
    );
    checks.push(matched.length > 0 ? 1 : 0);
    matches.push(...matched);
  }

  if (checks.length === 0) return { score: 0, configured: false, matches: [] };
  return {
    score: checks.reduce((sum, value) => sum + value, 0) / checks.length,
    configured: true,
    matches,
  };
}

/**
 * 多标签场景打分。返回所有场景及其中超过阈值的 active 场景。
 */
export function scoreScenarios(request, context, config) {
  const all = [];

  for (const scenario of Object.values(config.scenarios)) {
    const reasons = [];

    let keywordScore = 0;
    if (scenario.keywords.length > 0) {
      const matches = scenario.keywords
        .map((keyword) => ({ keyword, score: keywordMatch(request, keyword) }))
        .filter((item) => item.score > 0);
      keywordScore = matches.reduce((sum, item) => sum + item.score, 0) / scenario.keywords.length;
      if (matches.length > 0) {
        reasons.push(`keywords: ${matches.map((item) => item.keyword).join(', ')}`);
      }
    } else if (scenario.description) {
      keywordScore = keywordMatch(request, scenario.description) * 0.5;
    }

    const file = fileSignal(scenario, context);
    if (file.matches.length > 0) reasons.push(`files: ${file.matches.slice(0, 3).join(', ')}`);

    const project = projectSignal(scenario, context);
    if (project.matches.length > 0) {
      reasons.push(`project: ${project.matches.slice(0, 3).join(', ')}`);
    }

    const phaseScore =
      scenario.phase && context.phase && scenario.phase === context.phase ? 1 : 0;
    if (phaseScore > 0) reasons.push(`phase: ${context.phase}`);

    const configured = scenario.keywords.length > 0 || file.configured || project.configured;
    const raw = configured
      ? 0.6 * keywordScore + 0.2 * file.score + 0.15 * project.score + 0.05 * phaseScore
      : 0;

    all.push({
      id: scenario.id,
      name: scenario.name,
      score: raw,
      rawScore: raw,
      reasons,
      components: {
        keyword: keywordScore,
        file: file.score,
        project: project.score,
        phase: phaseScore,
      },
    });
  }

  const max = all.reduce((value, scenario) => Math.max(value, scenario.score), 0);
  if (max > 0) {
    for (const scenario of all) scenario.score = clamp(scenario.score / max);
  }

  const active = all
    .filter((scenario) => scenario.score >= config.routing.scenarioThreshold)
    .sort((a, b) => b.score - a.score);

  return { active, all: all.sort((a, b) => b.score - a.score) };
}

/**
 * 场景先验：技能在 active 场景里的最大权重。
 */
export function scenarioPriorForSkill(skill, activeScenarios, config) {
  let prior = 0;
  const reasons = [];

  for (const active of activeScenarios) {
    const scenario = config.scenarios[active.id];
    if (!scenario) continue;
    const weight = Number(
      skill.scenarios?.[active.id] ?? scenario.skillWeights?.[skill.id] ?? 0,
    );
    if (!Number.isFinite(weight) || weight <= 0) continue;

    const contribution = clamp(active.score * weight);
    if (contribution > prior) prior = contribution;
    reasons.push(`scenario:${active.id}(${weight})`);
  }

  return { prior, reasons };
}
