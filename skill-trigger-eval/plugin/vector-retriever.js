// 向量检索器：加载 vectors.f32 + meta.json，对 query 求 embedding 后按技能聚合两类余弦相似度：
//   example（AI 自动生成的 examples）与 body（正文分块），再按 α 加权融合。
// 硬约束：索引条目只允许 kind = "example" | "body"；本模块不读取 name/description/triggers/tags/category。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ALLOWED_KINDS = ['example', 'body'];
export const QUERY_MAX_CHARS = 512;

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

export function validateMeta(meta) {
  if (!meta || typeof meta !== 'object') throw new Error('向量索引 manifest 缺失或不是对象');
  if (!Number.isFinite(Number(meta.dim)) || Number(meta.dim) <= 0) throw new Error('向量索引 manifest 缺少合法 dim');
  if (meta.normalized !== true) throw new Error('向量索引 manifest 必须标记 normalized: true');
  if (!Array.isArray(meta.entries)) throw new Error('向量索引 manifest 缺少 entries 数组');
  for (let i = 0; i < meta.entries.length; i += 1) {
    const entry = meta.entries[i];
    if (!entry || typeof entry !== 'object') throw new Error(`索引条目 #${i} 不是对象`);
    if (!ALLOWED_KINDS.includes(entry.kind)) {
      throw new Error(`索引条目 #${i} 的 kind=${JSON.stringify(entry.kind)} 非法；只允许 ${ALLOWED_KINDS.join('/')}`);
    }
    if (typeof entry.skillId !== 'string' || !entry.skillId) throw new Error(`索引条目 #${i} 缺少 skillId`);
    if (!Number.isInteger(entry.index) || entry.index < 0) throw new Error(`索引条目 #${i} 缺少非负整数 index`);
  }
  return meta;
}

export function loadIndexFromDir(indexDir) {
  const metaPath = join(indexDir, 'meta.json');
  const vectorsPath = join(indexDir, 'vectors.f32');
  if (!existsSync(metaPath)) throw new Error(`找不到向量索引 manifest: ${metaPath}`);
  if (!existsSync(vectorsPath)) throw new Error(`找不到向量索引数据: ${vectorsPath}`);
  const meta = validateMeta(JSON.parse(readFileSync(metaPath, 'utf8')));
  const raw = readFileSync(vectorsPath);
  const expectedBytes = meta.entries.length * meta.dim * 4;
  if (raw.byteLength !== expectedBytes) {
    throw new Error(`向量索引字节数与 manifest 不一致：期望 ${expectedBytes}，实际 ${raw.byteLength}`);
  }
  const aligned = new Uint8Array(raw);
  const vectors = new Float32Array(aligned.buffer, 0, meta.entries.length * meta.dim);
  return { meta, vectors };
}

function emptySlot() {
  return { v1: -Infinity, v2: -Infinity, count: 0, bestIndex: null, bestHeading: null };
}

function addSlotScore(slot, score, entry) {
  if (score > slot.v1) {
    slot.v2 = slot.v1;
    slot.v1 = score;
    slot.bestIndex = entry.index;
    slot.bestHeading = entry.heading ?? null;
  } else if (score > slot.v2) {
    slot.v2 = score;
  }
  slot.count += 1;
}

function aggregateSlot(slot, aggregation) {
  if (!slot || slot.count === 0) return null;
  if (aggregation === 'top2mean' && slot.count >= 2) return (slot.v1 + slot.v2) / 2;
  return slot.v1;
}

// 计算每个技能对 query 向量的 examples / body 两路分量（互不依赖 α，便于评测时扫描 α）。
export function computeComponents(meta, vectors, queryVector, options = {}) {
  const aggregation = options.aggregation === 'top2mean' ? 'top2mean' : 'max';
  const kinds = Array.isArray(options.kinds) ? options.kinds : ALLOWED_KINDS;
  for (const kind of kinds) {
    if (!ALLOWED_KINDS.includes(kind)) throw new Error(`不支持的索引类型: ${kind}`);
  }
  const kindSet = new Set(kinds);
  const dim = Number(meta.dim);
  if (queryVector.length !== dim) {
    throw new Error(`query 向量维度 ${queryVector.length} 与索引维度 ${dim} 不一致`);
  }
  const entries = meta.entries;
  const states = new Map();
  const ensureState = (skillId) => {
    let state = states.get(skillId);
    if (!state) {
      state = { id: skillId, example: emptySlot(), body: emptySlot(), hasExample: false, hasBody: false };
      states.set(skillId, state);
    }
    return state;
  };
  if (meta.skills && typeof meta.skills === 'object' && !Array.isArray(meta.skills)) {
    for (const skillId of Object.keys(meta.skills)) ensureState(skillId);
  }

  const q = queryVector;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!kindSet.has(entry.kind)) continue;
    const state = ensureState(entry.skillId);
    if (entry.kind === 'example') state.hasExample = true;
    else state.hasBody = true;
    const base = i * dim;
    let score = 0;
    for (let d = 0; d < dim; d += 1) score += q[d] * vectors[base + d];
    addSlotScore(entry.kind === 'example' ? state.example : state.body, score, entry);
  }

  const components = [];
  for (const state of states.values()) {
    const example = state.hasExample ? aggregateSlot(state.example, aggregation) : null;
    const body = state.hasBody ? aggregateSlot(state.body, aggregation) : null;
    if (example === null && body === null) continue;
    const missing = example === null ? 'example' : body === null ? 'body' : null;
    components.push({
      id: state.id,
      example,
      body,
      missing,
      matchedExample:
        example === null
          ? null
          : { index: state.example.bestIndex, score: state.example.v1 },
      matchedBody:
        body === null
          ? null
          : { index: state.body.bestIndex, heading: state.body.bestHeading, score: state.body.v1 },
    });
  }
  return components;
}

export function combineComponents(components, options = {}) {
  const alpha = Number.isFinite(Number(options.alpha)) ? Number(options.alpha) : 0.6;
  const topK = Number.isFinite(Number(options.topK)) ? Math.max(1, Math.trunc(Number(options.topK))) : null;
  const hits = [];
  for (const item of components) {
    const ex = item.example;
    const body = item.body;
    if (ex === null && body === null) continue;
    let score;
    let weights;
    if (ex !== null && body !== null) {
      score = alpha * ex + (1 - alpha) * body;
      weights = { example: alpha, body: 1 - alpha };
    } else if (ex !== null) {
      score = ex;
      weights = { example: 1, body: 0 };
    } else {
      score = body;
      weights = { example: 0, body: 1 };
    }
    hits.push({
      id: item.id,
      score,
      components: { example: ex, body },
      weights,
      missing: item.missing,
      matchedExample: item.matchedExample,
      matchedBody: item.matchedBody,
    });
  }
  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return topK ? hits.slice(0, topK) : hits;
}

export function rankBySource(components, source, { topK = null } = {}) {
  const key = source === 'example' ? 'example' : source === 'body' ? 'body' : null;
  if (!key) throw new Error('source 只能是 example 或 body');
  const hits = components
    .filter((item) => item[key] !== null && item[key] !== undefined)
    .map((item) => ({ id: item.id, score: item[key], components: { example: item.example, body: item.body } }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return topK ? hits.slice(0, topK) : hits;
}

export function createVectorRetriever({
  meta,
  vectors,
  embedder,
  alpha = null,
  topK = null,
  minScore = null,
  aggregation = 'max',
  kinds = ALLOWED_KINDS,
  queryMaxChars = QUERY_MAX_CHARS,
} = {}) {
  validateMeta(meta);
  if (!embedder || typeof embedder.embedOne !== 'function') throw new Error('createVectorRetriever 需要 embedder.embedOne');
  const defaultAlpha = Number.isFinite(Number(alpha)) ? Number(alpha) : Number.isFinite(Number(meta.alpha)) ? Number(meta.alpha) : 0.6;
  const defaultTopK = Number.isFinite(Number(topK)) ? Math.trunc(Number(topK)) : Number.isFinite(Number(meta.topK)) ? Math.trunc(Number(meta.topK)) : 5;
  const configuredFloor = minScore !== null && minScore !== undefined && minScore !== '' && Number.isFinite(Number(minScore)) ? Number(minScore) : null;
  for (const kind of kinds) {
    if (!ALLOWED_KINDS.includes(kind)) throw new Error(`不支持的索引类型: ${kind}`);
  }

  async function search(query, options = {}) {
    const text = String(query ?? '').trim().slice(0, queryMaxChars);
    const timing = { embeddingMs: 0, similarityMs: 0 };
    if (!text) {
      return { hits: [], belowFloor: false, topScore: null, timing, model: meta.model ?? embedder.model ?? null, dim: meta.dim };
    }
    const embedStart = nowMs();
    const queryVector = await embedder.embedOne(text);
    timing.embeddingMs = Math.round((nowMs() - embedStart) * 100) / 100;
    if (!(queryVector instanceof Float32Array)) {
      if (!Array.isArray(queryVector) && !ArrayBuffer.isView(queryVector)) throw new Error('embedding 返回了非法向量');
    }
    if (queryVector.length !== meta.dim) {
      throw new Error(`query 向量维度 ${queryVector.length} 与索引维度 ${meta.dim} 不一致（模型或 dimensions 配置不一致）`);
    }
    const simStart = nowMs();
    const components = computeComponents(meta, vectors, queryVector, {
      aggregation: options.aggregation ?? aggregation,
      kinds: options.kinds ?? kinds,
    });
    const hits = combineComponents(components, {
      alpha: options.alpha ?? defaultAlpha,
      topK: options.topK ?? defaultTopK,
    });
    timing.similarityMs = Math.round((nowMs() - simStart) * 100) / 100;
    const topScore = hits.length > 0 ? hits[0].score : null;
    const floor = options.minScore !== undefined ? options.minScore : configuredFloor;
    const effectiveFloor = floor === null || floor === undefined || floor === '' ? null : Number(floor);
    const belowFloor = effectiveFloor !== null && Number.isFinite(effectiveFloor) && (topScore === null || topScore < effectiveFloor);
    return {
      hits: belowFloor ? [] : hits,
      belowFloor,
      topScore,
      timing,
      model: meta.model ?? embedder.model ?? null,
      dim: meta.dim,
      floor: effectiveFloor,
    };
  }

  return {
    meta,
    embedder,
    search,
    defaultAlpha,
    defaultTopK,
    minScore: configuredFloor,
  };
}

export function loadVectorRetrieverFromDir({ indexDir, embedder, ...options } = {}) {
  const { meta, vectors } = loadIndexFromDir(indexDir);
  return createVectorRetriever({ meta, vectors, embedder, ...options });
}
