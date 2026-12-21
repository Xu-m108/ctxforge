#!/usr/bin/env node
// 用 examples-only 索引校准 OOD floor：dev OOD 选阈值，test OOD 只报告。
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHttpEmbedding } from '../plugin/embedding.js';
import { computeComponents, loadIndexFromDir, rankBySource } from '../plugin/vector-retriever.js';
import { resolveEmbeddingConfig } from '../scripts/lib/opencode.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const round = (value, digits = 4) => (value == null ? null : Math.round(value * 10 ** digits) / 10 ** digits);

function readQueries(file) {
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function main() {
  const queriesPath = resolve(ROOT, process.argv[2] ?? 'data/vector-eval/queries.jsonl');
  const indexDir = resolve(ROOT, process.argv[3] ?? 'data/index');
  const outPath = resolve(ROOT, process.argv[4] ?? 'data/vector-eval/floor-examples-only.json');
  const queries = readQueries(queriesPath);
  const ood = queries.filter((query) => query.type === 'ood');
  const matching = queries.filter((query) => query.type !== 'ood');
  if (ood.length === 0) throw new Error('没有 OOD 查询');
  const dev = ood.filter((query) => query.split === 'dev');
  const test = ood.filter((query) => query.split === 'test');
  if (dev.length === 0 || test.length === 0) throw new Error(`OOD split 不完整：dev=${dev.length}, test=${test.length}`);

  const { meta, vectors } = loadIndexFromDir(indexDir);
  const ec = resolveEmbeddingConfig({ dimensions: meta.dim });
  if (ec.model !== meta.model) throw new Error(`embedding 模型不一致：索引 ${meta.model}，当前 ${ec.model}`);
  const embedder = createHttpEmbedding({
    baseUrl: ec.baseUrl,
    model: ec.model,
    apiKey: ec.apiKey,
    dimensions: meta.dim,
    timeoutMs: ec.timeoutMs,
    batchSize: ec.batchSize,
    maxRetries: 3,
  });
  const queryVectors = await embedder.embed(queries.map((query) => query.query));
  const rows = queries.map((query, index) => {
    const components = computeComponents(meta, vectors, queryVectors[index], { aggregation: 'max', kinds: ['example'] });
    const hits = rankBySource(components, 'example');
    const expected = new Set(query.expectedSkillIds ?? []);
    return {
      id: query.id,
      type: query.type,
      split: query.split,
      query: query.query,
      top1: hits[0]?.id ?? null,
      score: hits[0]?.score ?? null,
      rank: expected.size ? hits.findIndex((hit) => expected.has(hit.id)) + 1 || null : null,
    };
  });

  const devScores = rows.filter((row) => row.type === 'ood' && row.split === 'dev').map((row) => row.score).sort((a, b) => b - a);
  const testScores = rows.filter((row) => row.type === 'ood' && row.split === 'test').map((row) => row.score).sort((a, b) => b - a);
  const allowed = Math.floor(devScores.length * 0.05);
  const base = devScores[allowed] ?? devScores.at(-1);
  const floor = Math.ceil((base + 0.005) * 10000) / 10000;
  const testFalse = testScores.filter((score) => score >= floor).length;
  const matched = rows.filter((row) => row.type !== 'ood');
  const matchedBelow = matched.filter((row) => row.score < floor).length;
  const result = {
    calibratedAt: new Date().toISOString(),
    index: { model: meta.model, dim: meta.dim, mode: meta.mode ?? null, entries: meta.entries.length },
    ood: { total: ood.length, dev: dev.length, test: test.length },
    floor,
    dev: { allowedFalseMatches: allowed, highestScores: devScores.map((score) => round(score)) },
    test: { falseMatches: testFalse, falseMatchRate: round(testFalse / testScores.length), scores: testScores.map((score) => round(score)) },
    matching: { total: matched.length, belowFloor: matchedBelow, belowFloorRate: round(matchedBelow / matched.length) },
    rows,
  };
  writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ ...result, rows: undefined }, null, 2));
}

main().catch((error) => {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});
