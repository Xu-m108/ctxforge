// Embedding provider 抽象：
// - createHttpEmbedding：OpenAI 兼容 /embeddings 接口（Node 原生 fetch，零依赖）
// - createHashEmbedding：仅用于离线单测 / 无网络 smoke 的确定性哈希向量
// 所有返回向量都已做 L2 归一化（Float32Array）。

const DEFAULT_MAX_INPUT_CHARS = 6000;

export function l2Normalize(vector) {
  let norm = 0;
  for (let i = 0; i < vector.length; i += 1) norm += vector[i] * vector[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < vector.length; i += 1) vector[i] /= norm;
  return vector;
}

export function dotProduct(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
  return sum;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status) {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function toFloat32Vector(raw, expectedDim) {
  if (!Array.isArray(raw) && !(raw instanceof Float32Array) && !ArrayBuffer.isView(raw)) {
    throw new Error('embedding 响应中的 vector 不是数组');
  }
  const vec = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) vec[i] = Number(raw[i]);
  for (let i = 0; i < vec.length; i += 1) {
    if (!Number.isFinite(vec[i])) throw new Error('embedding 响应包含非有限数值');
  }
  if (expectedDim && vec.length !== expectedDim) {
    throw new Error(`embedding 维度不匹配：期望 ${expectedDim}，实际 ${vec.length}`);
  }
  return l2Normalize(vec);
}

export function createHttpEmbedding({
  baseUrl,
  model,
  apiKey = '',
  dimensions = null,
  timeoutMs = 15000,
  batchSize = 32,
  maxRetries = 3,
  retryBaseDelayMs = 600,
  maxInputChars = DEFAULT_MAX_INPUT_CHARS,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!baseUrl) throw new Error('createHttpEmbedding 需要 baseUrl');
  if (!model) throw new Error('createHttpEmbedding 需要 model');
  if (typeof fetchImpl !== 'function') throw new Error('当前环境缺少 fetch，无法创建 HTTP embedding provider');

  const endpoint = `${String(baseUrl).replace(/\/+$/, '')}/embeddings`;
  const batchLimit = Math.max(1, Math.trunc(batchSize || 32));
  const attempts = Math.max(1, Math.trunc(maxRetries || 1));
  const requestedDim = Number.isFinite(Number(dimensions)) && Number(dimensions) > 0 ? Math.trunc(Number(dimensions)) : null;
  let dim = requestedDim;
  const stats = { requests: 0, retries: 0, texts: 0 };

  async function requestBatch(batch) {
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (attempt > 1) {
        stats.retries += 1;
        await sleep(retryBaseDelayMs * (attempt - 1) ** 2);
      }
      try {
        stats.requests += 1;
        const body = { model, input: batch };
        if (requestedDim) body.dimensions = requestedDim;
        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const response = await fetchWithTimeout(
          fetchImpl,
          endpoint,
          { method: 'POST', headers, body: JSON.stringify(body) },
          timeoutMs,
        );
        const text = await response.text();
        if (!response.ok) {
          const message = `embedding 请求失败 HTTP ${response.status}: ${text.slice(0, 300)}`;
          if (isRetryableStatus(response.status) && attempt < attempts) {
            lastError = new Error(message);
            continue;
          }
          throw new Error(message);
        }
        let payload;
        try {
          payload = JSON.parse(text);
        } catch {
          throw new Error(`embedding 响应不是合法 JSON: ${text.slice(0, 200)}`);
        }
        const data = Array.isArray(payload.data) ? [...payload.data] : null;
        if (!data) throw new Error('embedding 响应缺少 data 数组');
        data.sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0));
        if (data.length !== batch.length) {
          throw new Error(`embedding 返回数量不匹配：请求 ${batch.length}，返回 ${data.length}`);
        }
        const vectors = data.map((item) => {
          const vec = toFloat32Vector(item.embedding, dim);
          if (!dim) dim = vec.length;
          return vec;
        });
        stats.texts += vectors.length;
        return { vectors, usage: payload.usage ?? null, model: payload.model ?? model };
      } catch (error) {
        lastError = error;
        const message = String(error?.message ?? error);
        const retryableNetwork = error?.name === 'AbortError' || /fetch failed|network|ECONN|ETIMEDOUT|socket/i.test(message);
        if (attempt >= attempts || (!retryableNetwork && !/HTTP (408|409|425|429|5\d\d)/.test(message))) {
          throw error;
        }
      }
    }
    throw lastError ?? new Error('embedding 请求失败');
  }

  async function embed(texts, { onProgress } = {}) {
    const list = (Array.isArray(texts) ? texts : [texts]).map((text) => {
      const value = String(text ?? '');
      return value.length > maxInputChars ? value.slice(0, maxInputChars) : value;
    });
    if (list.length === 0) return [];
    const vectors = [];
    let lastUsage = null;
    for (let start = 0; start < list.length; start += batchLimit) {
      const batch = list.slice(start, start + batchLimit);
      const result = await requestBatch(batch);
      lastUsage = result.usage ?? lastUsage;
      vectors.push(...result.vectors);
      if (typeof onProgress === 'function') {
        onProgress({ done: Math.min(start + batch.length, list.length), total: list.length, batch: batch.length, dim });
      }
    }
    return vectors;
  }

  return {
    kind: 'http',
    baseUrl: String(baseUrl).replace(/\/+$/, ''),
    model,
    get dim() {
      return dim;
    },
    stats,
    embed,
    async embedOne(text) {
      const [vector] = await embed([text]);
      return vector;
    },
  };
}

// 仅用于单测与无网络 smoke：词形哈希向量，不是语义模型。
export function createHashEmbedding({ dim = 512 } = {}) {
  const dimension = Math.max(8, Math.trunc(dim));
  function features(text) {
    const value = String(text ?? '').toLowerCase();
    const counts = new Map();
    const add = (feature) => counts.set(feature, (counts.get(feature) ?? 0) + 1);
    for (const match of value.matchAll(/[a-z0-9]+/g)) {
      if (match[0].length >= 2) add(match[0]);
    }
    for (const match of value.matchAll(/[\u4e00-\u9fff]+/g)) {
      const seq = match[0];
      if (seq.length === 1) add(seq);
      for (let i = 0; i < seq.length - 1; i += 1) add(seq.slice(i, i + 2));
    }
    return counts;
  }
  async function embed(texts) {
    const list = Array.isArray(texts) ? texts : [texts];
    return list.map((text) => {
      const vec = new Float32Array(dimension);
      for (const [feature, tf] of features(text)) {
        let hash = 0x811c9dc5;
        for (let i = 0; i < feature.length; i += 1) {
          hash ^= feature.charCodeAt(i);
          hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        const bucket = hash % dimension;
        const sign = (hash >>> 16) & 1 ? 1 : -1;
        vec[bucket] += sign * (1 + Math.log(tf));
      }
      return l2Normalize(vec);
    });
  }
  return {
    kind: 'hash',
    model: `hash-${dimension}`,
    dim: dimension,
    stats: { requests: 0, retries: 0, texts: 0 },
    embed,
    async embedOne(text) {
      const [vector] = await embed([text]);
      return vector;
    },
  };
}
