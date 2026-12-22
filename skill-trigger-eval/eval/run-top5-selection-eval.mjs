#!/usr/bin/env node
// 固定 top-5 候选，用 DeepSeek V4.1 Flash 从 5 个摘要中选 1 个（或 none）。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHttpEmbedding } from '../plugin/embedding.js';
import { computeComponents, loadIndexFromDir, rankBySource } from '../plugin/vector-retriever.js';
import { loadCatalog } from '../plugin/catalog.js';
import { callChatCompletion, extractJsonValue } from '../scripts/lib/opencode.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = { queries: 'data/vector-eval/queries.jsonl', index: 'data/index', out: 'results/top5-selection', batchSize: 10, concurrency: 3, limit: 0, skillsDir: null, minScore: 0.35, model: 'commandcode/deepseek/deepseek-v4.1-flash' };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const key = argv[i]; const value = argv[i + 1];
  if (key === '--queries') args.queries = value, i += 1;
  else if (key === '--index') args.index = value, i += 1;
  else if (key === '--out') args.out = value, i += 1;
  else if (key === '--batch-size') args.batchSize = Number(value), i += 1;
  else if (key === '--concurrency') args.concurrency = Number(value), i += 1;
  else if (key === '--model') args.model = value, i += 1;
  else if (key === '--limit') args.limit = Number(value), i += 1;
  else if (key === '--skills-dir') args.skillsDir = value, i += 1;
  else if (key === '--min-score') args.minScore = value === 'null' ? null : Number(value), i += 1;
}
const round = (v, d = 4) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const readLines = (file) => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));

function promptFor(batch) {
  const tasks = batch.map((item, index) => `<task index="${index + 1}">\n<query>${item.query}</query>\n<candidates>\n${item.candidates.map((c, ci) => `${ci + 1}. id: ${c.id}\n   title: ${c.title}\n   description: ${c.description}\n   score: ${c.score.toFixed(3)}`).join('\n')}\n</candidates>\n</task>`).join('\n\n');
  return [{ role: 'system', content: '你是技能选择器。只能根据候选的标题和描述判断，不要编造候选之外的 id。只输出 JSON 对象，不要 Markdown。' }, { role: 'user', content: `下面是 ${batch.length} 个用户请求，每个请求附带固定 top-5 技能候选。请为每个请求选择一个最合适的技能 id；如果 5 个都不合适，选 "none"。只返回 JSON 对象，键为 "1".."${batch.length}"，值为 id 或 "none"。不要输出其他内容。\n\n${tasks}` }];
}

async function main() {
  let queries = readLines(resolve(ROOT, args.queries));
  if (args.limit > 0) queries = queries.slice(0, args.limit);
  const { meta, vectors } = loadIndexFromDir(resolve(ROOT, args.index));
  const catalog = args.skillsDir
    ? loadCatalog({ skillsDir: resolve(ROOT, args.skillsDir) })
    : readJson(resolve(ROOT, 'data/skills.catalog.json'));
  const byId = new Map((Array.isArray(catalog) ? catalog : catalog.skills ?? []).map((s) => [s.id, s]));
  const ec = { baseUrl: process.env.EMBEDDING_BASE_URL || 'http://127.0.0.1:8766/v1', model: process.env.EMBEDDING_MODEL || 'Qwen3-Embedding-0.6B', dimensions: meta.dim };
  const embedder = createHttpEmbedding({ ...ec, apiKey: '', batchSize: 64, timeoutMs: 120000 });
  const queryVectors = await embedder.embed(queries.map((q) => q.query));
  let autoNoneCount = 0;
  const items = queries.map((q, i) => {
    const comps = computeComponents(meta, vectors, queryVectors[i], { aggregation: 'max', kinds: ['example'] });
    const hits = rankBySource(comps, 'example', { topK: 5 });
    const top1Score = hits[0]?.score ?? null;
    const autoNone = args.minScore !== null && (top1Score === null || top1Score < args.minScore);
    if (autoNone) autoNoneCount += 1;
    return { ...q, top1Score, autoNone, candidates: autoNone ? [] : hits.map((h) => ({ id: h.id, score: h.score, title: byId.get(h.id)?.name ?? h.id, description: String(byId.get(h.id)?.description ?? '').replace(/\s+/g, ' ').slice(0, 240) })) };
  });
  const selections = new Map();
  for (const item of items) if (item.autoNone) selections.set(item.id, { selected: 'none', error: null });
  const batches = [];
  const needModel = items.filter((item) => !item.autoNone);
  for (let i = 0; i < needModel.length; i += args.batchSize) batches.push(needModel.slice(i, i + args.batchSize));
  let cursor = 0;
  async function worker() {
    while (cursor < batches.length) {
      const batch = batches[cursor++];
      let parsed = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const response = await callChatCompletion({ transport: 'cli', model: args.model, messages: promptFor(batch), temperature: 0.1, maxTokens: 3000, timeoutMs: 180000, maxRetries: 1 });
          parsed = extractJsonValue(response.text, 'object');
          break;
        } catch (error) {
          console.error(`[top5] batch ${cursor} attempt ${attempt}: ${String(error?.message ?? error).slice(0, 160)}`);
        }
      }
      if (!parsed) {
        for (const item of batch) selections.set(item.id, { selected: null, error: 'model_failed' });
        continue;
      }
      batch.forEach((item, index) => selections.set(item.id, { selected: String(parsed[String(index + 1)] ?? '').trim(), error: null }));
      console.log(`[top5] batches ${cursor}/${batches.length}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(args.concurrency, batches.length) }, () => worker()));
  const rows = items.map((item) => {
    const selection = selections.get(item.id) ?? { selected: null, error: 'missing' };
    const expected = new Set(item.expectedSkillIds ?? []);
    const candidateIds = item.candidates.map((c) => c.id);
    const top5Hit = expected.size === 0 ? false : candidateIds.some((id) => expected.has(id));
    const selected = selection.selected;
    const correct = expected.size === 0 ? selected === 'none' : expected.has(selected);
    return { id: item.id, type: item.type, split: item.split, query: item.query, expected: [...expected], top1Score: item.top1Score, autoNone: item.autoNone, candidates: item.candidates, selected, correct, top5Hit, selectionError: selection.error };
  });
  const matching = rows.filter((r) => r.type !== 'ood');
  const ood = rows.filter((r) => r.type === 'ood');
  const accuracy = (list) => list.length ? round(list.filter((r) => r.correct).length / list.length) : null;
  const summary = {
    model: args.model,
    index: { mode: meta.mode, entries: meta.entries.length, dim: meta.dim },
    total: rows.length,
    lowScoreGuard: { minScore: args.minScore, autoNoneCount },
    matching: { n: matching.length, top5HitRate: round(matching.filter((r) => r.top5Hit).length / matching.length), selectionAccuracy: accuracy(matching), conditionalSelectionAccuracy: round(matching.filter((r) => r.top5Hit && r.correct).length / Math.max(1, matching.filter((r) => r.top5Hit).length)) },
    ood: { n: ood.length, noneRate: accuracy(ood), selectedSkillCount: ood.filter((r) => r.selected !== 'none').length },
    byType: Object.fromEntries([...new Set(matching.map((r) => r.type))].map((type) => { const list = matching.filter((r) => r.type === type); return [type, { n: list.length, top5HitRate: round(list.filter((r) => r.top5Hit).length / list.length), selectionAccuracy: accuracy(list) }]; })),
  };
  mkdirSync(resolve(ROOT, args.out), { recursive: true });
  writeFileSync(resolve(ROOT, args.out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(resolve(ROOT, args.out, 'rows.json'), `${JSON.stringify(rows, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
}
main().catch((error) => { console.error(error?.stack ?? error); process.exitCode = 1; });
