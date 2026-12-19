import { clamp, matchAntiTriggers, normalizeScores, rankScores } from './text.js';

function activeWeights(config, { hasScenarios, hasVector, hasUsage }) {
  const weights = {
    scenario: hasScenarios ? config.routing.weights.scenario : 0,
    keyword: config.routing.weights.keyword,
    vector: hasVector ? config.routing.weights.vector : 0,
    usage: hasUsage ? config.routing.weights.usage : 0,
  };

  const total = Object.values(weights).reduce((sum, value) => sum + value, 0);
  if (total <= 0) return { scenario: 0, keyword: 1, vector: 0, usage: 0 };

  return {
    scenario: weights.scenario / total,
    keyword: weights.keyword / total,
    vector: weights.vector / total,
    usage: weights.usage / total,
  };
}

export function fuse({
  request,
  candidates,
  activeScenarios,
  config,
  usage = {},
  vectorThreshold = 0.2,
}) {
  if (candidates.length === 0) return [];

  const bm25Normalized = normalizeScores(
    new Map(candidates.map((candidate) => [candidate.skill.id, candidate.keywordScore])),
  );
  const vectorNormalized = normalizeScores(
    new Map(candidates.map((candidate) => [candidate.skill.id, candidate.vectorScore])),
  );

  const keywordRanks = rankScores(
    new Map(
      candidates
        .filter((candidate) => candidate.coverage > 0)
        .map((candidate) => [candidate.skill.id, candidate.keywordScore]),
    ),
  );
  const vectorRanks = rankScores(
    new Map(
      candidates
        .filter((candidate) => candidate.vectorScore >= vectorThreshold)
        .map((candidate) => [candidate.skill.id, candidate.vectorScore]),
    ),
  );

  const usageValues = Object.values(usage).filter((value) => Number.isFinite(value));
  const maxUsage = usageValues.length > 0 ? Math.max(...usageValues) : 0;
  const hasUsage = maxUsage > 0;
  const hasVector = candidates.some((candidate) => candidate.vectorScore > 0);
  const weights = activeWeights(config, {
    hasScenarios: activeScenarios.length > 0,
    hasVector,
    hasUsage,
  });

  const useRrf = config.routing.fusion === 'rrf';
  let maxRrf = 0;
  const rrfScores = new Map();

  if (useRrf) {
    for (const candidate of candidates) {
      const keywordRank = keywordRanks.get(candidate.skill.id);
      const vectorRank = vectorRanks.get(candidate.skill.id);
      let score = 0;
      if (keywordRank) score += 1 / (config.routing.rrfK + keywordRank);
      if (vectorRank) score += 1 / (config.routing.rrfK + vectorRank);
      rrfScores.set(candidate.skill.id, score);
      maxRrf = Math.max(maxRrf, score);
    }
  }

  return candidates
    .map((candidate) => {
      const { skill } = candidate;
      const blockedBy = matchAntiTriggers(request, skill.antiTriggers ?? []);
      const bm25 = bm25Normalized.get(skill.id) ?? 0;
      const keywordSignal =
        candidate.coverage > 0 ? 0.75 * candidate.coverage + 0.25 * bm25 : 0;
      const vectorSignal =
        candidate.vectorScore >= vectorThreshold
          ? vectorNormalized.get(skill.id) ?? 0
          : 0;
      const usageSignal = hasUsage ? (usage[skill.id] ?? 0) / maxUsage : 0;
      const rrfSignal = useRrf && maxRrf > 0 ? (rrfScores.get(skill.id) ?? 0) / maxRrf : 0;

      const components = useRrf
        ? {
            scenario: candidate.scenarioPrior,
            keyword: rrfSignal,
            vector: 0,
            usage: usageSignal,
          }
        : {
            scenario: candidate.scenarioPrior,
            keyword: keywordSignal,
            vector: vectorSignal,
            usage: usageSignal,
          };

      let score =
        weights.scenario * components.scenario +
        weights.keyword * components.keyword +
        weights.vector * components.vector +
        weights.usage * components.usage;

      if (blockedBy.length > 0) score = 0;

      const reasons = [...candidate.scenarioReasons];
      if (candidate.coverage > 0) reasons.push(`coverage:${candidate.coverage.toFixed(2)}`);
      if (vectorSignal > 0) reasons.push(`vector:${candidate.vectorScore.toFixed(2)}`);
      if (usageSignal > 0) reasons.push('usage');
      if (blockedBy.length > 0) reasons.push(`blocked:${blockedBy.join(', ')}`);

      return {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        tokens: skill.tokens,
        path: skill.path,
        score: clamp(score),
        blocked: blockedBy.length > 0,
        reasons,
        components,
      };
    })
    .sort((a, b) => b.score - a.score);
}
