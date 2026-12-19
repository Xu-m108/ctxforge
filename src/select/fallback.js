export function buildFallback({ reason, candidates = [], config, query = '' }) {
  const limit = config.routing.fallback.candidates;
  const top = candidates
    .filter((candidate) => !candidate.blocked)
    .slice(0, limit)
    .map((candidate) => ({
      id: candidate.id,
      name: candidate.name,
      description: candidate.description,
      score: candidate.score,
      tokens: candidate.tokens,
    }));

  const hints = {
    no_match: '没有找到足够相关的技能。可以换一种说法，或用 @技能ID 显式指定。',
    low_confidence: '匹配度较低，建议确认候选技能后再加载。',
    ambiguous: '多个技能得分接近，建议让用户确认或显式指定。',
    budget_exceeded: '候选技能的总 token 超过预算，已只保留高优先级项。',
    explicit_missing: '指定的技能或流程不存在，请检查 ID。',
  };

  return {
    enabled: config.routing.fallback.enabled,
    reason,
    mode: top.length > 0 ? 'candidates' : 'none',
    query,
    candidates: top,
    hint: hints[reason] ?? hints.no_match,
  };
}
