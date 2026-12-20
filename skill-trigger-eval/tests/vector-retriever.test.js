import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  combineComponents,
  computeComponents,
  createVectorRetriever,
  loadIndexFromDir,
  loadVectorRetrieverFromDir,
  rankBySource,
  validateMeta,
} from '../plugin/vector-retriever.js';

function buildMiniIndex() {
  // 4 维向量；skillA/skillB 都有 example + body，skillC 只有 body（missing example）
  const vectors = new Float32Array([
    1, 0, 0, 0, // 0: skillA example
    0, 1, 0, 0, // 1: skillA body#0
    0, 0, 1, 0, // 2: skillB example
    0, 0, 0, 1, // 3: skillB body#0
    1, 0, 0, 0, // 4: skillC body#0
  ]);
  const meta = {
    version: 1,
    model: 'mini',
    dim: 4,
    normalized: true,
    alpha: 0.6,
    topK: 5,
    minScore: null,
    entries: [
      { skillId: 'skillA', kind: 'example', index: 0, textHash: 'h0' },
      { skillId: 'skillA', kind: 'body', index: 0, textHash: 'h1', heading: '适用场景' },
      { skillId: 'skillB', kind: 'example', index: 0, textHash: 'h2' },
      { skillId: 'skillB', kind: 'body', index: 0, textHash: 'h3', heading: '操作步骤' },
      { skillId: 'skillC', kind: 'body', index: 0, textHash: 'h4', heading: '适用场景' },
    ],
    skills: { skillA: { examples: 1, chunks: 1 }, skillB: { examples: 1, chunks: 1 }, skillC: { examples: 0, chunks: 1 } },
  };
  return { meta, vectors };
}

function mockEmbedder(queryVector) {
  return {
    model: 'mini',
    dim: 4,
    embedOne: async () => Float32Array.from(queryVector),
  };
}

test('computeComponents + combineComponents：α 加权融合、缺失一路按该路计分', () => {
  const { meta, vectors } = buildMiniIndex();
  const query = Float32Array.from([1, 0, 0, 0]);
  const components = computeComponents(meta, vectors, query);
  const byId = Object.fromEntries(components.map((item) => [item.id, item]));
  assert.equal(byId.skillA.example.toFixed(4), '1.0000');
  assert.equal(byId.skillA.body.toFixed(4), '0.0000');
  assert.equal(byId.skillA.missing, null);
  assert.equal(byId.skillA.matchedBody.heading, '适用场景');
  assert.equal(byId.skillC.example, null);
  assert.equal(byId.skillC.missing, 'example');

  const hits = combineComponents(components, { alpha: 0.6, topK: 5 });
  assert.deepEqual(hits.map((hit) => hit.id), ['skillC', 'skillA', 'skillB']);
  assert.equal(hits[0].score, 1); // skillC 只有 body，直接按 body
  assert.equal(hits[0].missing, 'example');
  assert.equal(hits[1].score.toFixed(2), '0.60');
  assert.equal(hits[2].score, 0);
});

test('rankBySource 只按对应分量排序；kinds 过滤只计算指定类型', () => {
  const { meta, vectors } = buildMiniIndex();
  const query = Float32Array.from([0, 1, 0, 0]);
  const components = computeComponents(meta, vectors, query);
  const bodyRanking = rankBySource(components, 'body');
  assert.equal(bodyRanking[0].id, 'skillA');
  assert.equal(bodyRanking.length, 3);
  const exampleOnly = computeComponents(meta, vectors, query, { kinds: ['example'] });
  const ids = exampleOnly.map((item) => item.id).sort();
  assert.deepEqual(ids, ['skillA', 'skillB']);
  assert.ok(exampleOnly.every((item) => item.body === null));
});

test('validateMeta 拒绝非 example/body 的索引类型（硬约束守卫）', () => {
  const bad = {
    dim: 4,
    normalized: true,
    entries: [{ skillId: 's', kind: 'description', index: 0 }],
  };
  assert.throws(() => validateMeta(bad), /只允许 example\/body/);
  const badWhole = { dim: 4, normalized: true, entries: [{ skillId: 's', kind: 'body-whole', index: 0 }] };
  assert.throws(() => validateMeta(badWhole), /只允许 example\/body/);
});

test('loadIndexFromDir 读取 f32/manifest，search 返回 hits/topScore/floor 与耗时', async () => {
  const { meta, vectors } = buildMiniIndex();
  const dir = mkdtempSync(join(tmpdir(), 'vector-index-test-'));
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta));
  writeFileSync(join(dir, 'vectors.f32'), Buffer.from(vectors.buffer, vectors.byteOffset, vectors.byteLength));
  const loaded = loadIndexFromDir(dir);
  assert.equal(loaded.meta.entries.length, 5);
  // 查询 [0,1,0,0]：skillA 只有正文分量=1 → 0.4；top1=0.4 < floor 0.9 → 被拦截
  const retriever = createVectorRetriever({ meta: loaded.meta, vectors: loaded.vectors, embedder: mockEmbedder([0, 1, 0, 0]), alpha: 0.6, topK: 3, minScore: 0.9 });
  const search = await retriever.search('任意 query');
  assert.equal(search.hits.length, 0);
  assert.equal(search.belowFloor, true);
  assert.ok(Math.abs(search.topScore - 0.4) < 1e-6);
  assert.ok(search.timing.similarityMs >= 0);
  // 查询 [0,0,1,0]：skillB example 分量=1 → 0.6 ≥ floor 0.5，不被拦截
  const fromDir = loadVectorRetrieverFromDir({ indexDir: dir, embedder: mockEmbedder([0, 0, 1, 0]), alpha: 0.6, topK: 2, minScore: 0.5 });
  const inside = await fromDir.search('任意 query');
  assert.equal(inside.belowFloor, false);
  assert.equal(inside.hits[0].id, 'skillB');

  // 字节数不一致应报错
  writeFileSync(join(dir, 'vectors.f32'), Buffer.alloc(3));
  assert.throws(() => loadIndexFromDir(dir), /字节数与 manifest 不一致/);
});
