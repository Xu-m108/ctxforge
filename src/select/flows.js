import { coverage, includesPhrase, uniqueTokens } from './text.js';

function flowTriggerScore(request, flow) {
  let best = 0;
  const reasons = [];

  for (const trigger of flow.triggers ?? []) {
    if (includesPhrase(request, trigger)) {
      best = 1;
      reasons.push(`trigger:${trigger}`);
    }
  }

  if (best === 1) return { score: best, reasons };

  const triggerText = [...(flow.triggers ?? []), flow.name ?? '', flow.description ?? '']
    .filter(Boolean)
    .join(' ');
  const triggerTokens = uniqueTokens(triggerText);
  if (triggerTokens.length === 0) return { score: 0, reasons };

  const score = coverage(uniqueTokens(request), triggerTokens) * 0.8;
  if (score > 0) reasons.push(`coverage:${score.toFixed(2)}`);
  return { score, reasons };
}

export function matchFlow({ request, context, config }) {
  const explicitId = context.flowId;
  if (explicitId) {
    const flow = config.flows[explicitId];
    if (!flow) return { type: 'missing', id: explicitId };
    return { type: 'flow', flow, score: 1, reasons: [`explicit:${explicitId}`] };
  }

  let best = null;
  for (const flow of Object.values(config.flows)) {
    const { score, reasons } = flowTriggerScore(request, flow);
    if (!best || score > best.score) best = { flow, score, reasons };
  }

  if (best && best.score >= config.routing.flowThreshold) {
    return { type: 'flow', ...best };
  }

  return null;
}

export function resolveFlowStep(flow, context = {}) {
  const steps = flow.steps ?? [];
  if (steps.length === 0) return { step: null, index: -1, next: null };

  if (context.phase) {
    const index = steps.findIndex((step) => step.phase === context.phase);
    if (index !== -1) {
      return { step: steps[index], index, next: steps[index + 1] ?? null };
    }
  }

  if (Array.isArray(context.completedSkills) && context.completedSkills.length > 0) {
    const completed = new Set(context.completedSkills);
    const index = steps.findIndex((step) => !completed.has(step.skill));
    if (index !== -1) {
      return { step: steps[index], index, next: steps[index + 1] ?? null };
    }
  }

  return { step: steps[0], index: 0, next: steps[1] ?? null };
}

export function flowSummary(flow, current) {
  return {
    id: flow.id,
    name: flow.name,
    description: flow.description,
    phase: current?.step?.phase ?? null,
    current: current?.step ?? null,
    next: current?.next ?? null,
    steps: flow.steps,
  };
}
