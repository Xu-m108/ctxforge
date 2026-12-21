#!/usr/bin/env node
// 构建向量索引：data/vector-corpus.json -> data/index/{vectors.f32, meta.json, embed-cache.json}
// 硬约束：只使用正文分块（body）与 AI 生成的 examples（example）两类输入；不读取 name/description/triggers/tags/category。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chunkBody } from '../plugin/chunker.js';
import { createHttpEmbedding } from '../plugin/embedding.js';
import { ALLOWED_KINDS } from '../plugin/vector-retriever.js';
import { resolveEmbeddingConfig } from './lib/opencode.mjs';
import { loadSkillsFromDirectory } from './lib/skill-examples.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = {
    corpus: 'data/vector-corpus.json',
    skillsDir: null,
    out: 'data/index',
    model: null,
    dimensions: null,
    batchSize: null,
    maxTokens: 400,
    overlap: 0.15,
    minTokens: 20,
    maxChunks: 12,
    alpha: null,
    topK: 5,
    minScore: null,
    aggregation: 'max',
    embedConcurrency: 4,
    examplesOnly: false,
    force: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--corpus') args.corpus = value, i += 1;
    else if (key === '--skills-dir') args.skillsDir = value, i += 1;
    else if (key === '--out') args.out = value, i += 1;
    else if (key === '--model') args.model = value, i += 1;
    else if (key === '--dimensions') args.dimensions = Number(value), i += 1;
    else if (key === '--batch-size') args.batchSize = Number(value), i += 1;
    else if (key === '--max-tokens') args.maxTokens = Number(value), i += 1;
    else if (key === '--overlap') args.overlap = Number(value), i += 1;
    else if (key === '--min-tokens') args.minTokens = Number(value), i += 1;
    else if (key === '--max-chunks') args.maxChunks = Number(value), i += 1;
    else if (key === '--alpha') args.alpha = Number(value), i += 1;
    else if (key === '--examples-only') args.examplesOnly = true;
    else if (key === '--top-k') args.topK = Number(value), i += 1;
    else if (key === '--min-score') args.minScore = value === 'null' ? null : Number(value), i += 1;
    else if (key === '--aggregation') args.aggregation = value, i += 1;
    else if (key === '--embed-concurrency') args.embedConcurrency = Number(value), i += 1;
    else if (key === '--force') args.force = true;
    else if (key === '--dry-run') args.dryRun = true;
  }
  return args;
}

function sha256(text) {
  return `sha256:${createHash('sha256').update(String(text)).digest('hex')}`;
}

function encodeVector(vec) {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength).toString('base64');
}

function decodeVector(base64, dim) {
  const buf = Buffer.from(base64, 'base64');
  if (buf.byteLength !== dim * 4) return null;
  const out = new Float32Array(dim);
  new Uint8Array(out.buffer).set(buf);
  return out;
}

function readJson(file, fallback) {
  try {
    if (!existsSync(file)) return fallback;
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const corpusPath = resolve(ROOT, args.corpus);
  const outDir = resolve(ROOT, args.out);
  const corpus = args.skillsDir
    ? loadSkillsFromDirectory(resolve(ROOT, args.skillsDir))
    : JSON.parse(readFileSync(corpusPath, 'utf8'));
  if (!Array.isArray(corpus.skills) || corpus.skills.length === 0) throw new Error('语料为空：需要 data/vector-corpus.json 含 skills 数组');
  const ec = resolveEmbeddingConfig({
    ...(args.model ? { model: args.model } : {}),
    ...(Number.isFinite(args.dimensions) && args.dimensions > 0 ? { dimensions: args.dimensions } : {}),
    ...(Number.isFinite(args.batchSize) && args.batchSize > 0 ? { batchSize: args.batchSize } : {}),
    ...(args.dryRun ? { apiKey: 'dry-run' } : {}),
  });
  const dim = ec.dimensions;

  // 1. 只读取 id / body / examples 三类字段，构造待嵌入条目。
  // --examples-only 时不读取正文、不切块，只保留 example 条目。
  const entries = [];
  const skillCounts = {};
  const missingExamples = [];
  for (const skill of corpus.skills) {
    const skillId = String(skill.id ?? '').trim();
    const examples = Array.isArray(skill.examples)
      ? skill.examples.map((item) => String(item ?? '').trim()).filter(Boolean)
      : [];
    if (!skillId) throw new Error('语料中存在缺少 id 的技能');
    if (examples.length === 0) missingExamples.push(skillId);
    let exampleCount = 0;
    examples.forEach((text, index) => {
      entries.push({ skillId, kind: 'example', index, textHash: sha256(text), text });
      exampleCount += 1;
    });
    let chunkCount = 0;
    if (!args.examplesOnly) {
      const body = typeof skill.body === 'string' ? skill.body : '';
      const chunks = chunkBody(body, {
        maxTokens: args.maxTokens,
        overlap: args.overlap,
        minTokens: args.minTokens,
        maxChunks: args.maxChunks,
      });
      chunks.forEach((chunk, index) => {
        const text = chunk.text;
        const entry = { skillId, kind: 'body', index, textHash: sha256(text), text };
        if (chunk.heading) entry.heading = chunk.heading;
        entries.push(entry);
        chunkCount += 1;
      });
    }
    skillCounts[skillId] = { examples: exampleCount, chunks: chunkCount };
  }
  for (const entry of entries) {
    if (!ALLOWED_KINDS.includes(entry.kind)) throw new Error(`非法索引类型: ${entry.kind}`);
  }
  const exampleTotal = entries.filter((entry) => entry.kind === 'example').length;
  const bodyTotal = entries.filter((entry) => entry.kind === 'body').length;
  const uniqueByHash = new Map();
  for (const entry of entries) {
    if (!uniqueByHash.has(entry.textHash)) uniqueByHash.set(entry.textHash, entry.text);
  }
  const totalBytes = entries.length * dim * 4;
  const cachePath = join(outDir, 'embed-cache.json');
  const oldCache = args.force ? null : readJson(cachePath, null);
  const oldCacheUsable = oldCache && oldCache.model === ec.model && Number(oldCache.dim) === dim && oldCache.entries;

  console.log(`[index] mode=${args.examplesOnly ? 'examples-only' : 'examples+body'} source=${args.skillsDir ? `skills-dir:${args.skillsDir}` : args.corpus} corpus=${corpus.skills.length} skills entries=${entries.length} (examples=${exampleTotal}, body=${bodyTotal}) dim=${dim} model=${ec.model}`);
  console.log(`[index] uniqueTexts=${uniqueByHash.size} indexBytes=${totalBytes} (${(totalBytes / 1024 / 1024).toFixed(1)} MB) cache=${oldCacheUsable ? 'loaded' : 'none'}`);
  if (missingExamples.length > 0) {
    console.error(`[index] 有 ${missingExamples.length} 个技能缺少 examples（如 ${missingExamples.slice(0, 5).join(', ')}）。请先运行: node scripts/synth-examples.mjs`);
    process.exitCode = 1;
    return;
  }

  if (args.dryRun) {
    console.log(JSON.stringify({ dryRun: true, mode: args.examplesOnly ? 'examples-only' : 'examples+body', source: args.skillsDir ? 'skills-dir' : 'corpus', skills: corpus.skills.length, entries: entries.length, examples: exampleTotal, body: bodyTotal, uniqueTexts: uniqueByHash.size, dim, bytes: totalBytes }, null, 2));
    return;
  }

  mkdirSync(outDir, { recursive: true });
  const cacheEntries = {};
  const vectorsByHash = new Map();
  let cacheHits = 0;
  for (const [hash, text] of uniqueByHash) {
    if (oldCacheUsable && typeof oldCache.entries[hash] === 'string') {
      const vec = decodeVector(oldCache.entries[hash], dim);
      if (vec) {
        vectorsByHash.set(hash, vec);
        cacheEntries[hash] = oldCache.entries[hash];
        cacheHits += 1;
      }
    }
  }
  const missingHashes = [...uniqueByHash.keys()].filter((hash) => !vectorsByHash.has(hash));
  console.log(`[index] cacheHits=${cacheHits}/${uniqueByHash.size} toEmbed=${missingHashes.length}`);
  let embedded = 0;
  let requestRetries = 0;
  const startedAt = Date.now();
  if (missingHashes.length > 0) {
    const provider = createHttpEmbedding({
      baseUrl: ec.baseUrl,
      model: ec.model,
      apiKey: ec.apiKey,
      dimensions: dim,
      timeoutMs: ec.timeoutMs,
      batchSize: ec.batchSize,
      maxRetries: 3,
    });
    const chunkSize = Math.max(32, ec.batchSize * 4);
    const chunks = [];
    for (let start = 0; start < missingHashes.length; start += chunkSize) {
      chunks.push({ start, slice: missingHashes.slice(start, start + chunkSize) });
    }
    const concurrency = Math.max(1, Math.min(Number.isFinite(args.embedConcurrency) ? Math.trunc(args.embedConcurrency) : 4, chunks.length));
    let cursor = 0;
    let firstError = null;
    async function worker() {
      while (firstError === null && cursor < chunks.length) {
        const chunk = chunks[cursor++];
        let vectors;
        let lastError = null;
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          try {
            vectors = await provider.embed(chunk.slice.map((hash) => uniqueByHash.get(hash)));
            lastError = null;
            break;
          } catch (error) {
            lastError = error;
            console.error(`[index] 批次 ${chunk.start}-${chunk.start + chunk.slice.length} 失败（第 ${attempt} 次）: ${String(error?.message ?? error).slice(0, 200)}`);
            if (attempt < 3) await sleep(1000 * attempt);
          }
        }
        if (lastError) {
          firstError = lastError;
          throw lastError;
        }
        // 同步合并 + 落盘缓存，支持中断续跑
        for (let i = 0; i < chunk.slice.length; i += 1) {
          const hash = chunk.slice[i];
          const vec = vectors[i];
          if (!(vec instanceof Float32Array) || vec.length !== dim) throw new Error(`embedding 返回维度异常（期望 ${dim}）`);
          vectorsByHash.set(hash, vec);
          cacheEntries[hash] = encodeVector(vec);
        }
        embedded += chunk.slice.length;
        requestRetries = provider.stats.retries;
        writeFileSync(
          cachePath,
          `${JSON.stringify({ version: 1, model: ec.model, dim, updatedAt: new Date().toISOString(), entries: cacheEntries })}\n`,
        );
        const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
        const rate = (embedded / Math.max(0.1, (Date.now() - startedAt) / 1000)).toFixed(1);
        console.log(`[index] embedded ${embedded}/${missingHashes.length} (${rate} texts/s, ${elapsed}s, requests=${provider.stats.requests}, retries=${provider.stats.retries}, concurrency=${concurrency})`);
      }
    }
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  }

  // 2. 写 vectors.f32 与 meta.json（索引条目只包含允许字段）
  const total = entries.length;
  const flat = new Float32Array(total * dim);
  const manifestEntries = [];
  for (let i = 0; i < total; i += 1) {
    const entry = entries[i];
    const vec = vectorsByHash.get(entry.textHash);
    if (!vec) throw new Error(`缺少向量: ${entry.skillId}/${entry.kind}#${entry.index}`);
    flat.set(vec, i * dim);
    const manifestEntry = {
      skillId: entry.skillId,
      kind: entry.kind,
      index: entry.index,
      textHash: entry.textHash,
    };
    if (entry.heading) manifestEntry.heading = entry.heading;
    manifestEntries.push(manifestEntry);
  }
  const vectorsPath = join(outDir, 'vectors.f32');
  writeFileSync(vectorsPath, Buffer.from(flat.buffer, flat.byteOffset, flat.byteLength));
  const meta = {
    version: 1,
    model: ec.model,
    dimensions: dim,
    dim,
    normalized: true,
    createdAt: new Date().toISOString(),
    alpha: Number.isFinite(args.alpha) ? args.alpha : args.examplesOnly ? 1 : 0.6,
    topK: Number.isFinite(args.topK) ? Math.trunc(args.topK) : 5,
    minScore: args.minScore !== null && Number.isFinite(Number(args.minScore)) ? Number(args.minScore) : null,
    aggregation: args.aggregation === 'top2mean' ? 'top2mean' : 'max',
    mode: args.examplesOnly ? 'examples-only' : 'examples+body',
    chunking: args.examplesOnly ? null : {
      maxTokens: args.maxTokens,
      overlap: args.overlap,
      minTokens: args.minTokens,
      maxChunks: args.maxChunks,
    },
    counts: {
      skills: corpus.skills.length,
      examples: exampleTotal,
      bodyChunks: bodyTotal,
      vectors: total,
      bytes: totalBytes,
      uniqueTexts: uniqueByHash.size,
    },
    entries: manifestEntries,
    skills: skillCounts,
    stats: {
      cacheHits,
      embeddedUniqueTexts: embedded,
      embeddedRequests: embedded > 0 ? Math.ceil(embedded / ec.batchSize) : 0,
      requestRetries,
      buildMs: Date.now() - startedAt,
    },
  };
  writeFileSync(join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  console.log(
    `[index] done: vectors=${total} dim=${dim} bytes=${totalBytes} (${(totalBytes / 1024 / 1024).toFixed(1)} MB) cacheHits=${cacheHits} embedded=${embedded} elapsed=${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
  );
  console.log(`[index] manifest=${join(outDir, 'meta.json')}`);
}

main().catch((error) => {
  console.error(`[index] 失败: ${error?.stack ?? error}`);
  process.exitCode = 1;
});
