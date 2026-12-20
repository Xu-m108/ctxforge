#!/usr/bin/env node
// 向量检索对比评测：同一 embedding 模型、同一查询集下比较
// desc-control / body-whole / body-chunks / examples-ai / dual-ai（α 在 dev 上选，test 只报告）。
// 输出 results/vector-retrieval/summary.json、query-results.jsonl、eval.log 与 recommended 配置。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chunkBody, stripFrontmatter } from '../plugin/chunker.js';
import { createHttpEmbedding, dotProduct } from '../plugin/embedding.js';
import {
  ALLOWED_KINDS,
  combineComponents,
  computeComponents,
  loadIndexFromDir,
  rankBySource,
} from '../plugin/vector-retriever.js';
import { resolveEmbeddingConfig } from '../scripts/lib/opencode.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VARIANTS = ['desc-control', 'body-whole', 'body-chunks', 'examples-ai', 'dual-ai'];

function parseArgs(argv) {
  const args = {
    corpus: 'data/vector-corpus.json',
    queries: 'data/vector-eval/queries.jsonl',
    index: 'data/index',
    out: 'results/vector-retrieval',
    alphaGrid: '0.4,0.5,0.6,0.7,0.8',
    latencySamples: 20,
    skipControls: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--corpus') args.corpus = value, i += 1;
    else if (key === '--queries') args.queries = value, i += 1;
    else if (key === '--index') args.index = value, i += 1;
    else if (key === '--out') args.out = value, i += 1;
    else if (key === '--alpha-grid') args.alphaGrid = value, i += 1;
    else if (key === '--latency-samples') args.latencySamples = Number(value), i += 1;
    else if (key === '--skip-controls') args.skipControls = true;
  }
  return args;
}

function round(value, digits = 4) {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}
function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}
function readJsonLines(file) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

function aggregateRows(rows) {
  const total = rows.length;
  let r1 = 0;
  let r3 = 0;
  let r5 = 0;
  let mrr = 0;
  for (const row of rows) {
    if (Number.isFinite(row.rank)) {
      if (row.rank <= 1) r1 += 1;
      if (row.rank <= 3) r3 += 1;
      if (row.rank <= 5) r5 += 1;
      mrr += 1 / row.rank;
    }
  }
  return {
    total,
    recallAt1: total > 0 ? round(r1 / total, 4) : null,
    recallAt3: total > 0 ? round(r3 / total, 4) : null,
    recallAt5: total > 0 ? round(r5 / total, 4) : null,
    mrr: total > 0 ? round(mrr / total, 4) : null,
  };
}

function groupMetrics(rows, keyFn) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return Object.fromEntries([...groups.entries()].map(([key, groupRows]) => [key, aggregateRows(groupRows)]));
}

function oodStats(rows, floor = null) {
  const ood = rows.filter((row) => row.type === 'ood');
  const scores = ood.map((row) => row.top1Score).filter((value) => typeof value === 'number' && Number.isFinite(value));
  return {
    count: ood.length,
    top1Min: scores.length ? round(Math.min(...scores), 4) : null,
    top1Median: round(median(scores), 4),
    top1P95: round(percentile(scores, 0.95), 4),
    top1Max: scores.length ? round(Math.max(...scores), 4) : null,
    floor: floor === null ? null : round(floor, 4),
    falseMatchRate: floor === null ? null : round(ood.filter((row) => row.top1Score >= floor).length / Math.max(1, ood.length), 4),
  };
}

function summarizeVariant(rows, floor = null) {
  const matching = rows.filter((row) => row.type !== 'ood');
  const dev = matching.filter((row) => row.split === 'dev');
  const test = matching.filter((row) => row.split === 'test');
  return {
    all: aggregateRows(matching),
    dev: aggregateRows(dev),
    test: aggregateRows(test),
    testByType: groupMetrics(test, (row) => row.type),
    testByLang: groupMetrics(test, (row) => row.lang),
    testByCategory: groupMetrics(test, (row) => row.category),
    ood: oodStats(rows, floor),
  };
}

function rowsFromRanked(queries, rankedByIndex, variant) {
  const rows = [];
  for (let i = 0; i < queries.length; i += 1) {
    const query = queries[i];
    const ranked = rankedByIndex[i] ?? [];
    const expected = new Set(query.expectedSkillIds ?? []);
    let rank = null;
    if (expected.size > 0) {
      for (let j = 0; j < ranked.length; j += 1) {
        if (expected.has(ranked[j].id)) {
          rank = j + 1;
          break;
        }
      }
    }
    const top1 = ranked[0] ?? null;
    rows.push({
      variant,
      id: query.id,
      query: query.query,
      type: query.type,
      lang: query.lang,
      category: query.category,
      split: query.split,
      expectedSkillIds: query.expectedSkillIds ?? [],
      rank,
      top1Id: top1?.id ?? null,
      top1Score: top1 ? round(top1.score, 6) : null,
      top1IsExpected: top1 ? expected.has(top1.id) : false,
    });
  }
  return rows;
}

function rankComponentsCompact(components, { source = 'dual', alpha = 0.6 } = {}) {
  const scored = [];
  for (const item of components) {
    let score;
    if (source === 'example') {
      if (item.example === null || item.example === undefined) continue;
      score = item.example;
    } else if (source === 'body') {
      if (item.body === null || item.body === undefined) continue;
      score = item.body;
    } else {
      const ex = item.example;
      const body = item.body;
      if (ex === null && body === null) continue;
      if (ex !== null && body !== null) score = alpha * ex + (1 - alpha) * body;
      else score = ex !== null ? ex : body;
    }
    scored.push({ id: item.id, score });
  }
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return scored;
}

function rankVectors(queryVector, vectors, ids) {
  const scored = new Array(ids.length);
  for (let i = 0; i < ids.length; i += 1) {
    scored[i] = { id: ids[i], score: dotProduct(queryVector, vectors[i]) };
  }
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return scored;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outDir = resolve(ROOT, args.out);
  mkdirSync(outDir, { recursive: true });
  const logLines = [];
  const log = (line) => {
    console.log(line);
    logLines.push(line);
  };

  const corpus = JSON.parse(readFileSync(resolve(ROOT, args.corpus), 'utf8'));
  const queries = readJsonLines(resolve(ROOT, args.queries));
  const indexDir = resolve(ROOT, args.index);
  const { meta, vectors } = loadIndexFromDir(indexDir);
  const ec = resolveEmbeddingConfig({ dimensions: meta.dim });
  if (ec.model !== meta.model) {
    throw new Error(`embedding 模型不一致：索引为 ${meta.model}，当前配置为 ${ec.model}；请通过 EMBEDDING_MODEL 指定索引同款模型`);
  }
  if (Number(ec.dimensions) !== Number(meta.dim)) {
    throw new Error(`embedding 维度不一致：索引为 ${meta.dim}，当前配置为 ${ec.dimensions}`);
  }
  const embedder = createHttpEmbedding({
    baseUrl: ec.baseUrl,
    model: ec.model,
    apiKey: ec.apiKey,
    dimensions: ec.dimensions,
    timeoutMs: ec.timeoutMs,
    batchSize: ec.batchSize,
    maxRetries: 3,
  });

  const startedAt = Date.now();
  const matchingQueries = queries.filter((q) => q.type !== 'ood');
  const oodQueries = queries.filter((q) => q.type === 'ood');
  log(`[retrieval-eval] queries=${queries.length} (matching=${matchingQueries.length}, ood=${oodQueries.length}) split dev/test=${matchingQueries.filter((q) => q.split === 'dev').length}/${matchingQueries.filter((q) => q.split === 'test').length}`);
  log(`[retrieval-eval] index model=${meta.model} dim=${meta.dim} entries=${meta.entries.length} (${(meta.counts.bytes / 1024 / 1024).toFixed(1)} MB) alphaDefault=${meta.alpha} floorDefault=${meta.minScore}`);

  // 1) 批量 embedding 所有查询（用于准确率评测）
  const queryTexts = queries.map((q) => String(q.query).trim().slice(0, 512));
  const embedStart = Date.now();
  const queryVectors = await embedder.embed(queryTexts, {
    onProgress: ({ done, total }) => {
      if (done === total || done % 64 === 0) console.log(`[retrieval-eval] embed queries ${done}/${total}`);
    },
  });
  log(`[retrieval-eval] query embeddings: ${queryVectors.length}（${((Date.now() - embedStart) / 1000).toFixed(1)}s）`);

  // 2) 计算生产索引两路分量并保存精简版，同时测量相似度检索耗时
  const compactByIndex = new Array(queries.length);
  const similarityTimings = [];
  for (let i = 0; i < queries.length; i += 1) {
    const t0 = nowMs();
    const full = computeComponents(meta, vectors, queryVectors[i], { aggregation: 'max', kinds: ALLOWED_KINDS });
    combineComponents(full, { alpha: 0.6, topK: 5 });
    similarityTimings.push(nowMs() - t0);
    compactByIndex[i] = full.map((item) => ({ id: item.id, example: item.example, body: item.body }));
  }
  log(`[retrieval-eval] components computed for ${queries.length} queries; similarity ms median=${round(median(similarityTimings), 2)}, p95=${round(percentile(similarityTimings, 0.95), 2)}`);

  // 3) 在 dev 上选 α
  const alphaGrid = String(args.alphaGrid)
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= 1);
  const devIndices = queries.map((q, i) => ({ q, i })).filter(({ q }) => q.type !== 'ood' && q.split === 'dev');
  const devAlphaRows = [];
  for (const alpha of alphaGrid) {
    const rows = devIndices.map(({ q, i }) => {
      const ranked = rankComponentsCompact(compactByIndex[i], { source: 'dual', alpha });
      const rankedRows = rowsFromRanked([q], [ranked], 'dual-ai');
      return rankedRows[0];
    });
    const agg = aggregateRows(rows);
    devAlphaRows.push({ alpha, ...agg });
  }
  const sortedAlpha = [...devAlphaRows].sort(
    (a, b) =>
      (b.recallAt5 ?? -1) - (a.recallAt5 ?? -1) ||
      (b.recallAt1 ?? -1) - (a.recallAt1 ?? -1) ||
      (b.mrr ?? -1) - (a.mrr ?? -1) ||
      Math.abs(a.alpha - 0.6) - Math.abs(b.alpha - 0.6),
  );
  const chosenAlpha = sortedAlpha[0]?.alpha ?? 0.6;
  log(`[retrieval-eval] alpha tuning (dev): ${JSON.stringify(devAlphaRows)} → chosen α=${chosenAlpha}`);

  // 4) 各变体在全部查询上的排名
  const rankedByVariant = Object.fromEntries(VARIANTS.map((name) => [name, new Array(queries.length)]));
  for (let i = 0; i < queries.length; i += 1) {
    const comps = compactByIndex[i];
    rankedByVariant['examples-ai'][i] = rankComponentsCompact(comps, { source: 'example' });
    rankedByVariant['body-chunks'][i] = rankComponentsCompact(comps, { source: 'body' });
    rankedByVariant['dual-ai'][i] = rankComponentsCompact(comps, { source: 'dual', alpha: chosenAlpha });
  }

  // 5) 对照组：description / body-whole（仅评测对照，不用于生产，也不进入生产索引 manifest）
  if (!args.skipControls) {
    const skillIds = corpus.skills.map((skill) => skill.id);
    const descriptionTexts = corpus.skills.map((skill) => String(skill.description ?? ''));
    const wholeBodyTexts = corpus.skills.map((skill) => stripFrontmatter(String(skill.body ?? '')).trim());
    log(`[retrieval-eval] embedding controls: descriptions=${descriptionTexts.length}, wholeBodies=${wholeBodyTexts.length}`);
    const descVectors = await embedder.embed(descriptionTexts, {
      onProgress: ({ done, total }) => {
        if (done === total || done % 256 === 0) console.log(`[retrieval-eval] embed descriptions ${done}/${total}`);
      },
    });
    const bodyVectors = await embedder.embed(wholeBodyTexts, {
      onProgress: ({ done, total }) => {
        if (done === total || done % 256 === 0) console.log(`[retrieval-eval] embed whole bodies ${done}/${total}`);
      },
    });
    for (let i = 0; i < queries.length; i += 1) {
      rankedByVariant['desc-control'][i] = rankVectors(queryVectors[i], descVectors, skillIds);
      rankedByVariant['body-whole'][i] = rankVectors(queryVectors[i], bodyVectors, skillIds);
    }
  } else {
    for (const name of ['desc-control', 'body-whole']) {
      for (let i = 0; i < queries.length; i += 1) rankedByVariant[name][i] = [];
    }
  }

  const variantRows = {};
  const variantSummaries = {};
  const allRowsForDump = [];
  for (const name of VARIANTS) {
    const enabled = !(args.skipControls && (name === 'desc-control' || name === 'body-whole'));
    const rows = rowsFromRanked(queries, rankedByVariant[name], name);
    variantRows[name] = rows;
    variantSummaries[name] = enabled ? summarizeVariant(rows) : { skipped: true };
    for (const row of rows) allRowsForDump.push(row);
  }

  // 6) OOD floor 校准（先按 dual-ai 校准；若按决策规则改用单路，则为生产单路单独校准）
  const calibrateFloor = (rows, label) => {
    const oodRows = rows.filter((row) => row.type === 'ood');
    const oodScoresDesc = oodRows
      .map((row) => row.top1Score)
      .filter((value) => typeof value === 'number' && Number.isFinite(value))
      .sort((a, b) => b - a);
    let calibrated = null;
    let allowed = 0;
    if (oodScoresDesc.length > 0) {
      allowed = Math.floor(oodScoresDesc.length * 0.05);
      if (allowed < oodScoresDesc.length) {
        const base = oodScoresDesc[allowed] ?? oodScoresDesc[oodScoresDesc.length - 1];
        calibrated = Math.ceil((base + 0.005) * 10000) / 10000;
      }
    }
    const falseMatches = calibrated === null ? 0 : oodRows.filter((row) => row.top1Score >= calibrated).length;
    const matchedRows = rows.filter((row) => row.type !== 'ood');
    const below = calibrated === null ? 0 : matchedRows.filter((row) => typeof row.top1Score === 'number' && row.top1Score < calibrated).length;
    return {
      calibratedOn: label,
      oodCount: oodRows.length,
      allowedFalseMatches: allowed,
      floor: calibrated,
      oodFalseMatches: falseMatches,
      oodFalseMatchRate: oodRows.length > 0 ? round(falseMatches / oodRows.length, 4) : null,
      matchedBelowFloorCount: below,
      matchedBelowFloorRate: matchedRows.length > 0 ? round(below / matchedRows.length, 4) : null,
      oodTop1ScoresDesc: oodScoresDesc.map((value) => round(value, 4)),
    };
  };
  const dualRows = variantRows['dual-ai'];
  const floorInfo = calibrateFloor(dualRows, 'dual-ai ood queries top1 scores');
  const { floor, allowedFalseMatches, oodFalseMatches, oodFalseMatchRate, matchedBelowFloorCount: matchedBelowFloor } = floorInfo;
  const oodDualRows = dualRows.filter((row) => row.type === 'ood');
  const matchedRowsAll = dualRows.filter((row) => row.type !== 'ood');
  if (Object.keys(variantSummaries['dual-ai']).length > 0) {
    variantSummaries['dual-ai'].ood = oodStats(dualRows, floor);
  }
  log(`[retrieval-eval] floor calibration (dual-ai): floor=${floor} allowedFalse=${allowedFalseMatches} oodFalseMatches=${oodFalseMatches}/${oodDualRows.length} (${oodFalseMatchRate}) matchedBelowFloor=${matchedBelowFloor}/${matchedRowsAll.length}`);

  // 决策规则：dual-ai 的 test recall@5 不低于所有符合硬约束的单路最佳值才采用双路；否则采用最佳单路。
  const compliantSingles = ['examples-ai', 'body-chunks'].filter((name) => variantSummaries[name] && !variantSummaries[name].skipped);
  const singleBestName = [...compliantSingles].sort(
    (a, b) =>
      (variantSummaries[b].test.recallAt5 ?? -1) - (variantSummaries[a].test.recallAt5 ?? -1) ||
      (variantSummaries[b].test.recallAt1 ?? -1) - (variantSummaries[a].test.recallAt1 ?? -1),
  )[0];
  const dualSummaryForDecision = variantSummaries['dual-ai'];
  const dualBeatsBestSingle = Boolean(
    dualSummaryForDecision &&
      !dualSummaryForDecision.skipped &&
      singleBestName &&
      dualSummaryForDecision.test.recallAt5 >= (variantSummaries[singleBestName]?.test?.recallAt5 ?? -1),
  );
  const productionVariant = dualBeatsBestSingle ? 'dual-ai' : singleBestName ?? 'dual-ai';
  const productionAlpha = productionVariant === 'dual-ai' ? chosenAlpha : productionVariant === 'examples-ai' ? 1 : 0;
  const productionFloorInfo =
    productionVariant === 'dual-ai'
      ? floorInfo
      : calibrateFloor(variantRows[productionVariant], `${productionVariant} ood queries top1 scores`);
  if (productionVariant !== 'dual-ai' && variantSummaries[productionVariant]) {
    variantSummaries[productionVariant].ood = oodStats(variantRows[productionVariant], productionFloorInfo.floor);
  }
  log(
    `[retrieval-eval] decision: dual-ai=${dualSummaryForDecision?.test?.recallAt5 ?? '—'} vs best single ${singleBestName}=${variantSummaries[singleBestName]?.test?.recallAt5 ?? '—'} → production=${productionVariant} alpha=${productionAlpha} floor=${productionFloorInfo.floor}`,
  );

  // 7) 查询 embedding 延迟抽样（单条顺序调用，测量真实 API 往返；样本均匀取自 test 匹配查询）
  const latencySample = [];
  const testIndices = queries.map((q, i) => ({ q, i })).filter(({ q }) => q.type !== 'ood' && q.split === 'test');
  const sampleCount = Math.max(1, Math.min(args.latencySamples, testIndices.length));
  for (let s = 0; s < sampleCount; s += 1) {
    const pick = testIndices[Math.floor((s * testIndices.length) / sampleCount)];
    const text = String(pick.q.query).trim().slice(0, 512);
    const t0 = nowMs();
    await embedder.embedOne(text);
    latencySample.push({ queryId: pick.q.id, ms: nowMs() - t0 });
  }
  const embeddingLatency = latencySample.map((item) => item.ms);
  log(`[retrieval-eval] query embedding latency (${latencySample.length} samples): median=${round(median(embeddingLatency), 1)}ms p95=${round(percentile(embeddingLatency, 0.95), 1)}ms`);

  // 8) 写出推荐配置、summary 与原始结果
  const recommended = {
    variant: productionVariant,
    backend: 'vector',
    alpha: productionAlpha,
    topK: 5,
    minScore: productionFloorInfo.floor,
    aggregation: 'max',
    embedding: { model: meta.model, dimensions: meta.dim, baseUrl: ec.baseUrl },
  };
  const summary = {
    generatedAt: new Date().toISOString(),
    embedding: { model: meta.model, dimensions: meta.dim, baseUrl: ec.baseUrl, normalized: true },
    index: {
      dir: args.index,
      entries: meta.entries.length,
      counts: meta.counts,
      bytes: meta.counts.bytes,
      alphaDefault: meta.alpha,
      topKDefault: meta.topK,
      floorDefault: meta.minScore,
      buildStats: meta.stats,
      sourceStats: corpus.stats,
    },
    queries: {
      total: queries.length,
      matching: matchingQueries.length,
      ood: oodQueries.length,
      dev: matchingQueries.filter((q) => q.split === 'dev').length,
      test: matchingQueries.filter((q) => q.split === 'test').length,
      byType: Object.fromEntries([...new Set(queries.map((q) => q.type))].map((type) => [type, queries.filter((q) => q.type === type).length])),
      bySplitAndType: Object.fromEntries(
        ['dev', 'test'].map((split) => [
          split,
          Object.fromEntries(
            [...new Set(queries.filter((q) => q.type !== 'ood').map((q) => q.type))].map((type) => [
              type,
              queries.filter((q) => q.split === split && q.type === type).length,
            ]),
          ),
        ]),
      ),
    },
    tuning: { alphaGrid, devRows: devAlphaRows, chosenAlpha, rule: 'maximize dev recall@5 → recall@1 → MRR → tie-break closer to 0.6' },
    variants: variantSummaries,
    floor: floorInfo,
    production: {
      variant: productionVariant,
      alpha: productionAlpha,
      topK: 5,
      minScore: productionFloorInfo.floor,
      aggregation: 'max',
      dualBeatsBestSingle,
      singleBestName,
      floorInfo: productionFloorInfo,
    },
    recommended,
    performance: {
      totalElapsedMs: Date.now() - startedAt,
      similarityMs: { median: round(median(similarityTimings), 2), p95: round(percentile(similarityTimings, 0.95), 2), max: round(Math.max(...similarityTimings), 2) },
      queryEmbeddingMs: { samples: latencySample.length, median: round(median(embeddingLatency), 1), p95: round(percentile(embeddingLatency, 0.95), 1), max: round(Math.max(...embeddingLatency), 1) },
      embeddingStats: { ...embedder.stats },
      sampleEmbeddingLatency: latencySample.map((item) => ({ queryId: item.queryId, ms: round(item.ms, 1) })),
    },
  };
  writeFileSync(join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(join(outDir, 'query-results.jsonl'), `${allRowsForDump.map((row) => JSON.stringify(row)).join('\n')}\n`);
  writeFileSync(join(outDir, 'recommended.json'), `${JSON.stringify(recommended, null, 2)}\n`);
  writeFileSync(join(outDir, 'eval.log'), `${logLines.join('\n')}\n`);

  console.log('');
  for (const name of VARIANTS) {
    const s = variantSummaries[name];
    if (!s || s.skipped) continue;
    console.log(
      `[retrieval-eval] ${name.padEnd(13)} test recall@1/3/5=${s.test.recallAt1}/${s.test.recallAt3}/${s.test.recallAt5} mrr=${s.test.mrr} | dev recall@5=${s.dev.recallAt5} | ood top1Max=${s.ood.top1Max}`,
    );
  }
  console.log(`[retrieval-eval] done; chosen α=${chosenAlpha} floor=${floor} → ${join(outDir, 'summary.json')}`);
}

main().catch((error) => {
  console.error(`[retrieval-eval] 失败: ${error?.stack ?? error}`);
  process.exitCode = 1;
});
