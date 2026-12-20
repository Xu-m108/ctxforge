import test from 'node:test';
import assert from 'node:assert/strict';

import { createHashEmbedding, createHttpEmbedding, dotProduct, l2Normalize } from '../plugin/embedding.js';

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  };
}

test('createHashEmbedding 确定性、归一化且同文本相似度最高', async () => {
  const embedder = createHashEmbedding({ dim: 64 });
  const [a, b, c] = await embedder.embed(['发布 npm 包到内部 registry', '发布 npm 包到内部 registry', '完全不同的内容']);
  assert.equal(a.length, 64);
  assert.equal(Math.hypot(...a).toFixed(4), '1.0000');
  assert.equal(dotProduct(a, b).toFixed(4), '1.0000');
  assert.ok(dotProduct(a, c) < 0.5);
  assert.equal(l2Normalize(new Float32Array([3, 4]))[0].toFixed(1), '0.6');
});

test('createHttpEmbedding 按批请求、携带 dimensions/鉴权并归一化返回', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, headers: options.headers, body });
    const data = body.input.map((text, index) => ({ object: 'embedding', index, embedding: [1, 0, 0, 0] }));
    return jsonResponse({ data, model: body.model, usage: { prompt_tokens: 4, total_tokens: 4 } });
  };
  const embedder = createHttpEmbedding({ baseUrl: 'https://example.test/v1/', model: 'test-embed', apiKey: 'secret-key', dimensions: 4, batchSize: 2, fetchImpl });
  const progress = [];
  const vectors = await embedder.embed(['a', 'b', 'c'], { onProgress: (info) => progress.push(info.done) });
  assert.equal(vectors.length, 3);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://example.test/v1/embeddings');
  assert.equal(calls[0].headers.Authorization, 'Bearer secret-key');
  assert.deepEqual(calls[0].body, { model: 'test-embed', input: ['a', 'b'], dimensions: 4 });
  assert.deepEqual(calls[1].body.input, ['c']);
  assert.deepEqual(progress, [2, 3]);
  assert.equal(embedder.dim, 4);
  assert.deepEqual([...vectors[0]], [1, 0, 0, 0]);
});

test('createHttpEmbedding 对可重试错误重试，对维度不匹配报错', async () => {
  const responses = [
    { ok: false, status: 500, text: async () => 'server error' },
    jsonResponse({ data: [{ index: 0, embedding: [3, 4] }] }),
    jsonResponse({ data: [{ index: 0, embedding: [1, 2, 3] }] }),
  ];
  const fetchImpl = async () => responses.shift();
  const embedder = createHttpEmbedding({ baseUrl: 'https://example.test', model: 'm', dimensions: 2, batchSize: 4, maxRetries: 2, retryBaseDelayMs: 1, fetchImpl });
  const vectors = await embedder.embed(['x']);
  assert.equal(embedder.stats.retries, 1);
  assert.equal(vectors[0][0].toFixed(1), '0.6');
  assert.equal(vectors[0][1].toFixed(1), '0.8');
  await assert.rejects(() => embedder.embed(['x']), /维度不匹配/);
});

test('createHttpEmbedding 自动推断维度并拒绝数量不匹配的响应', async () => {
  const okFetch = async () => jsonResponse({ data: [{ index: 0, embedding: [0, 1] }] });
  const embedder = createHttpEmbedding({ baseUrl: 'https://example.test', model: 'm', fetchImpl: okFetch });
  const [vec] = await embedder.embed(['hello']);
  assert.equal(vec.length, 2);
  assert.equal(embedder.dim, 2);

  const badFetch = async () => jsonResponse({ data: [] });
  const badEmbedder = createHttpEmbedding({ baseUrl: 'https://example.test', model: 'm', fetchImpl: badFetch });
  await assert.rejects(() => badEmbedder.embed(['hello']), /返回数量不匹配/);
});
