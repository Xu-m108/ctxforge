// 零依赖混合检索：BM25（关键词）+ 离线哈希向量（字符/词特征余弦）+ 线性融合。
// 说明：哈希向量只捕捉词形/子词重叠，不是真正的语义 embedding；接口保持独立，
// 生产环境可替换为 HTTP embedding 服务（见 README）。

const CJK_RE = /[\u4e00-\u9fff]+/g;
const LATIN_RE = /[a-z0-9]+/g;
const VECTOR_DIM = 512;
const K1 = 1.2;
const B = 0.75;
const BM25_WEIGHT = 0.6;
const VECTOR_WEIGHT = 0.4;

export function tokenize(text) {
  const input = String(text ?? '').toLowerCase();
  const tokens = [];

  for (const match of input.matchAll(LATIN_RE)) {
    const word = match[0];
    if (word.length >= 2) tokens.push(word);
  }

  for (const match of input.matchAll(CJK_RE)) {
    const seq = match[0];
    if (seq.length === 1) {
      tokens.push(seq);
      continue;
    }
    for (let i = 0; i < seq.length - 1; i += 1) tokens.push(seq.slice(i, i + 2));
  }

  return tokens;
}

function fnv1a(str, seed = 0x811c9dc5) {
  let hash = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function features(tokens) {
  const counts = new Map();
  const add = (feature) => counts.set(feature, (counts.get(feature) ?? 0) + 1);
  for (const token of tokens) {
    add(token);
    if (/^[a-z0-9]+$/.test(token) && token.length >= 4) {
      const padded = `^${token}$`;
      for (let i = 0; i < padded.length - 2; i += 1) add(`3:${padded.slice(i, i + 3)}`);
    }
  }
  return counts;
}

function vectorize(tokens) {
  const vec = new Float64Array(VECTOR_DIM);
  for (const [feature, tf] of features(tokens)) {
    const h = fnv1a(feature);
    const bucket = h % VECTOR_DIM;
    const sign = (fnv1a(feature, 0x9e3779b1) & 1) === 0 ? 1 : -1;
    vec[bucket] += sign * (1 + Math.log(tf));
  }
  let norm = 0;
  for (let i = 0; i < VECTOR_DIM; i += 1) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < VECTOR_DIM; i += 1) vec[i] /= norm;
  return vec;
}

function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
  return sum;
}

function weightedTokens(skill) {
  const counts = new Map();
  const add = (text, weight) => {
    for (const token of tokenize(text)) counts.set(token, (counts.get(token) ?? 0) + weight);
  };
  add(skill.name ?? '', 3);
  add(skill.id ?? '', 1);
  add(skill.categoryName ?? '', 2);
  for (const trigger of skill.triggers ?? []) add(trigger, 2);
  add(skill.description ?? '', 1);
  return counts;
}

export function buildRetriever(skills = []) {
  const list = Array.isArray(skills) ? skills : [];
  const byId = new Map(list.map((skill) => [skill.id, skill]));

  const docs = list.map((skill) => {
    const tf = weightedTokens(skill);
    const tokenList = tokenize(
      [
        skill.name ?? '',
        skill.id ?? '',
        skill.categoryName ?? '',
        ...(skill.triggers ?? []),
        skill.description ?? '',
      ].join(' '),
    );
    return {
      skill,
      tf,
      length: tokenList.length,
      vector: vectorize(tokenList),
      norm: 0,
    };
  });

  const avgdl = docs.reduce((sum, doc) => sum + doc.length, 0) / (docs.length || 1) || 1;

  const df = new Map();
  for (const doc of docs) {
    for (const term of doc.tf.keys()) df.set(term, (df.get(term) ?? 0) + 1);
  }
  const idf = new Map();
  for (const [term, count] of df) {
    idf.set(term, Math.log(1 + (docs.length - count + 0.5) / (count + 0.5)));
  }

  function bm25Scores(queryTokens) {
    const unique = [...new Set(queryTokens)].filter((token) => idf.has(token));
    const scores = new Float64Array(docs.length);
    if (unique.length === 0) return scores;
    for (let i = 0; i < docs.length; i += 1) {
      const doc = docs[i];
      let score = 0;
      for (const term of unique) {
        const tf = doc.tf.get(term) ?? 0;
        if (tf === 0) continue;
        const denominator = tf + K1 * (1 - B + (B * doc.length) / avgdl);
        score += (idf.get(term) ?? 0) * ((tf * (K1 + 1)) / denominator);
      }
      scores[i] = score;
    }
    return scores;
  }

  function search(query, options = {}) {
    const limit = Math.max(1, Math.min(20, Number.isFinite(options.limit) ? Math.trunc(options.limit) : 5));
    const text = String(query ?? '').trim();
    if (!text) return [];
    const queryTokens = tokenize(text);
    if (queryTokens.length === 0) return [];

    const bm25 = bm25Scores(queryTokens);
    const qv = vectorize(queryTokens);
    const cosines = new Float64Array(docs.length);
    for (let i = 0; i < docs.length; i += 1) cosines[i] = Math.max(0, dot(qv, docs[i].vector));

    let maxBm25 = 0;
    let maxCos = 0;
    for (let i = 0; i < docs.length; i += 1) {
      if (bm25[i] > maxBm25) maxBm25 = bm25[i];
      if (cosines[i] > maxCos) maxCos = cosines[i];
    }
    if (maxBm25 === 0 && maxCos <= 0) return [];

    const scored = [];
    for (let i = 0; i < docs.length; i += 1) {
      const bm25Norm = maxBm25 > 0 ? bm25[i] / maxBm25 : 0;
      const vectorNorm = maxCos > 0 ? cosines[i] / maxCos : 0;
      const score = BM25_WEIGHT * bm25Norm + VECTOR_WEIGHT * vectorNorm;
      if (score <= 0.001) continue;
      scored.push({
        id: docs[i].skill.id,
        name: docs[i].skill.name,
        description: docs[i].skill.description,
        categoryName: docs[i].skill.categoryName,
        score,
        sources: { bm25: bm25Norm, vector: vectorNorm },
      });
    }
    scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return scored.slice(0, limit);
  }

  function get(id) {
    return byId.get(id) ?? null;
  }

  function summary() {
    const categoryCounts = new Map();
    for (const skill of list) {
      const key = skill.categoryName ?? skill.category ?? '其他';
      categoryCounts.set(key, (categoryCounts.get(key) ?? 0) + 1);
    }
    return {
      skillCount: list.length,
      categories: [...categoryCounts.entries()].map(([name, count]) => ({ name, count })),
    };
  }

  return { search, get, summary, size: list.length };
}
