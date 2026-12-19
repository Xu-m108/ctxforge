import { createBm25, coverage, tokenize, uniqueTokens } from './text.js';
import { scenarioPriorForSkill } from './scenarios.js';

export function buildSkillSearchText(skill) {
  const triggers = (skill.triggers ?? []).join(' ');
  return [
    triggers,
    triggers,
    triggers,
    skill.name ?? '',
    skill.name ?? '',
    skill.description ?? '',
    ...(skill.tags ?? []),
  ]
    .filter(Boolean)
    .join(' ');
}

function skillCoreTokens(skill) {
  const core = [...(skill.triggers ?? []), skill.name ?? '', ...(skill.tags ?? [])]
    .filter(Boolean)
    .join(' ');
  return new Set(tokenize(core || skill.description || ''));
}

export async function buildIndex(skills, { embeddingProvider = null } = {}) {
  const docs = skills.map((skill) => ({ id: skill.id, text: buildSkillSearchText(skill) }));
  const coreTokens = new Map(skills.map((skill) => [skill.id, skillCoreTokens(skill)]));
  let vectors = null;

  if (embeddingProvider) {
    const embeddings = await embeddingProvider.embed(docs.map((doc) => doc.text));
    vectors = new Map(skills.map((skill, index) => [skill.id, embeddings[index]]));
  }

  return {
    bm25: createBm25(docs),
    coreTokens,
    vectors,
    embeddingProvider,
  };
}

export function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    dot += a[index] * b[index];
    normA += a[index] * a[index];
    normB += b[index] * b[index];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * 离线哈希向量：捕捉词形重叠，不提供真正的语义泛化。
 * 适合零依赖演示；生产环境请换成真实 embedding provider。
 */
export function createHashingEmbedding({ dimensions = 512 } = {}) {
  return {
    id: 'hashing',
    kind: 'lexical',
    async embed(texts) {
      return texts.map((text) => {
        const vector = new Float64Array(dimensions);
        for (const token of tokenize(text)) {
          let hash = 2166136261;
          for (const char of token) {
            hash ^= char.codePointAt(0);
            hash = Math.imul(hash, 16777619);
          }
          vector[Math.abs(hash) % dimensions] += 1;
        }

        let norm = 0;
        for (const value of vector) norm += value * value;
        norm = Math.sqrt(norm) || 1;
        return Array.from(vector, (value) => value / norm);
      });
    },
  };
}

/**
 * OpenAI 兼容的 /embeddings 接口。
 */
export function createHttpEmbedding({
  url,
  model,
  apiKey,
  headers = {},
  timeout = 15000,
} = {}) {
  if (!url || !model) throw new Error('createHttpEmbedding 需要 url 和 model');

  return {
    id: `http:${model}`,
    kind: 'semantic',
    async embed(texts) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const response = await fetch(url, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'content-type': 'application/json',
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
            ...headers,
          },
          body: JSON.stringify({ model, input: texts }),
        });

        if (!response.ok) {
          const detail = await response.text().catch(() => '');
          throw new Error(`embedding 请求失败 (${response.status}): ${detail.slice(0, 200)}`);
        }

        const data = await response.json();
        const items = Array.isArray(data.data) ? data.data : [];
        return items
          .slice()
          .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
          .map((item) => item.embedding);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export async function recall({
  request,
  skills,
  index,
  activeScenarios,
  config,
  vectorThreshold = 0.2,
}) {
  const queryTokens = uniqueTokens(request);
  const bm25Scores = index.bm25.score(request);
  let vectorScores = new Map();

  if (index.embeddingProvider) {
    const [queryVector] = await index.embeddingProvider.embed([request]);
    vectorScores = new Map(
      skills.map((skill) => [
        skill.id,
        cosineSimilarity(queryVector, index.vectors.get(skill.id)),
      ]),
    );
  }

  const candidates = [];

  for (const skill of skills) {
    const core = index.coreTokens.get(skill.id) ?? new Set();
    const lexicalCoverage = coverage(queryTokens, core);
    const keywordScore = bm25Scores.get(skill.id) ?? 0;
    const vectorScore = vectorScores.get(skill.id) ?? 0;
    const { prior, reasons } = scenarioPriorForSkill(skill, activeScenarios, config);

    const relevant =
      lexicalCoverage > 0 ||
      vectorScore >= vectorThreshold ||
      prior > 0;

    if (!relevant) continue;

    candidates.push({
      skill,
      coverage: lexicalCoverage,
      keywordScore,
      vectorScore,
      scenarioPrior: prior,
      scenarioReasons: reasons,
    });
  }

  return { candidates, queryTokens };
}
