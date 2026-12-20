#!/usr/bin/env node
// 全自动合成 examples：只读 SKILL.md 正文 -> LLM 生成用户请求例句 -> 自动质检 -> 缓存并按 bodyHash 失效。
// 不设人工编写路径；支持 --limit / --ids / --force / --dry-run / --model / --concurrency。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { stripFrontmatter } from '../plugin/chunker.js';
import { callChatCompletion, extractJsonValue, resolveChatConfig } from './lib/opencode.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = {
    corpus: 'data/vector-corpus.json',
    outDir: 'data/generated/examples',
    limit: 0,
    ids: null,
    force: false,
    dryRun: false,
    model: null,
    transport: null,
    batchSize: 1,
    concurrency: 6,
    attempts: 3,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--corpus') args.corpus = value, i += 1;
    else if (key === '--out-dir') args.outDir = value, i += 1;
    else if (key === '--limit') args.limit = Number(value), i += 1;
    else if (key === '--ids') args.ids = String(value).split(',').map((id) => id.trim()).filter(Boolean), i += 1;
    else if (key === '--force') args.force = true;
    else if (key === '--dry-run') args.dryRun = true;
    else if (key === '--model') args.model = value, i += 1;
    else if (key === '--transport') args.transport = value, i += 1;
    else if (key === '--batch-size') args.batchSize = Number(value), i += 1;
    else if (key === '--concurrency') args.concurrency = Number(value), i += 1;
    else if (key === '--attempts') args.attempts = Number(value), i += 1;
  }
  return args;
}

function sha256(text) {
  return `sha256:${createHash('sha256').update(String(text)).digest('hex')}`;
}

function normalizeText(text) {
  return String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function ngrams(text, n = 3) {
  const value = String(text ?? '').toLowerCase().replace(/\s+/g, '');
  const grams = new Set();
  if (value.length < n) {
    if (value.length > 0) grams.add(value);
    return grams;
  }
  for (let i = 0; i <= value.length - n; i += 1) grams.add(value.slice(i, i + n));
  return grams;
}

function jaccard(a, b) {
  if (a.size === 0 && b.size === 0) return 1;
  let intersection = 0;
  for (const gram of a) if (b.has(gram)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

function containment(part, whole) {
  if (part.size === 0) return 0;
  let intersection = 0;
  for (const gram of part) if (whole.has(gram)) intersection += 1;
  return intersection / part.size;
}

const META_PHRASE = /本技能|该技能|这个技能|此技能|技能用于|本工具|该工具|这个工具|本文档|该文档|\bskills?\b|技能/i;

export function qualityCheck(examples, { body, name }) {
  const bodyGrams = ngrams(body);
  const nameNorm = normalizeText(name);
  const accepted = [];
  const acceptedGrams = [];
  const rejected = [];
  for (const raw of examples) {
    if (typeof raw !== 'string') {
      rejected.push({ text: String(raw).slice(0, 80), reason: 'not_string' });
      continue;
    }
    const text = raw.trim().replace(/^[-*•]\s*/, '').replace(/^\d+[.)、]\s*/, '').replace(/^["'“”]+|["'“”]+$/g, '').trim();
    const length = [...text].length;
    if (length < 10 || length > 120) {
      rejected.push({ text: text.slice(0, 80), reason: `length:${length}` });
      continue;
    }
    if (META_PHRASE.test(text)) {
      rejected.push({ text, reason: 'meta_phrase' });
      continue;
    }
    if (nameNorm.length >= 2 && normalizeText(text).includes(nameNorm)) {
      rejected.push({ text, reason: 'contains_skill_name' });
      continue;
    }
    const grams = ngrams(text);
    if (containment(grams, bodyGrams) > 0.75) {
      rejected.push({ text, reason: 'copied_from_body' });
      continue;
    }
    if (acceptedGrams.some((existing) => jaccard(existing, grams) > 0.7)) {
      rejected.push({ text, reason: 'duplicate' });
      continue;
    }
    accepted.push(text);
    acceptedGrams.push(grams);
  }
  return { accepted: accepted.slice(0, 8), rejected };
}

function buildMessages(body) {
  return [
    {
      role: 'system',
      content: '你是技能检索评测的数据合成助手。你只输出 JSON 字符串数组，不输出解释或 Markdown 代码块。',
    },
    {
      role: 'user',
      content: `下面是一段技能正文说明（不包含技能名称）：
<body>
${body}
</body>

请阅读正文，写出 6 条真实用户会用自然语言直接提出的请求，这些请求应当需要参考正文里的流程、规范或知识才能妥善完成。
要求：
1. 每条都是独立的一问句或请求句，以用户口吻表达，不要写“本技能用于……”“该文档说明……”这类说明句；
2. 覆盖正文里不同的具体对象、场景、动作和边界情况，6 条之间不要重复；每条都要尽量带上正文中具体的对象名、系统名、组件名、动作类型或术语（优先从“适用场景”和文档标题信息取材），避免只写“上线前检查”“确认范围”“观察监控”这类放在别的流程里也通用的空泛步骤；
3. 口语化、自然，每条 10–60 个字；
4. 语言多样：至少 3 条中文，至少 1 条英文，其余中英混合或中文均可；
5. 不要出现“技能”“skill”“工具”“文档”“正文”等元词，不要提到任何技能名称；
6. 不要编造正文完全没有涉及的主题或系统名。
只输出 JSON 字符串数组（6 个字符串），不要其他内容。`,
    },
  ];
}

// 批量生成 prompt：把多段正文（不含技能名称）放进同一个请求，返回 JSON 对象 { "1": [...], ... }。
// 只用于 CLI transport 且 batchSize > 1；每段正文的质检与结果仍按技能独立执行。
export function buildBatchMessages(bodies) {
  const blocks = bodies
    .map((body, index) => `<doc index="${index + 1}">\n${body}\n</doc>`)
    .join('\n\n');
  return [
    {
      role: 'system',
      content: '你是技能检索评测的数据合成助手。你只输出 JSON 对象，不输出解释或 Markdown 代码块。',
    },
    {
      role: 'user',
      content: `下面是 ${bodies.length} 段互相独立的技能正文说明（不包含技能名称）。请为每一段正文分别写出 6 条真实用户会用自然语言直接提出的请求；这些请求应需要参考对应正文里的流程、规范或知识才能妥善完成。
要求：
1. 每条都是独立的一问句或请求句，以用户口吻表达，不要写“本技能用于……”“该文档说明……”这类说明句；
2. 每条尽量带上该段正文中具体的对象名、系统名、组件名、动作类型或术语，6 条覆盖该段正文不同场景/动作/边界，6 条之间不要重复；避免只写“上线前检查”“确认范围”“观察监控”这类放在其他流程里也通用的空泛步骤；
3. 口语化、自然，每条 10–60 个字（英文 8–30 个单词）；
4. 每段至少 3 条中文、至少 1 条英文，其余中英混合或中文均可；
5. 不要出现“技能”“skill”“工具”“文档”“正文”等元词，不要提到任何技能名称；不要编造该段正文没有涉及的主题或系统名。
只输出 JSON 对象：键为 "1".."${bodies.length}"，值为对应正文的 6 个字符串数组，不要其他内容。
${blocks}`,
    },
  ];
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
  const outDir = resolve(ROOT, args.outDir);
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'));
  const chat = resolveChatConfig({
    ...(args.model ? { model: args.model } : {}),
    ...(args.transport ? { transport: args.transport } : {}),
  });
  const transport = chat.transport === 'cli' ? 'cli' : 'http';
  const batchSize = transport === 'cli' ? Math.max(1, Math.trunc(Number(args.batchSize) || 1)) : 1;

  let targets = corpus.skills;
  if (args.ids?.length) targets = targets.filter((skill) => args.ids.includes(skill.id));
  if (args.limit > 0) targets = targets.slice(0, args.limit);
  if (targets.length === 0) {
    console.error('没有匹配的技能');
    process.exitCode = 1;
    return;
  }

  if (args.dryRun) {
    const first = targets[0];
    const body = stripFrontmatter(first.body).trim();
    const messages = buildMessages(body);
    console.log(JSON.stringify({ skillId: first.id, bodyChars: body.length, messages }, null, 2).slice(0, 2000));
    return;
  }

  mkdirSync(outDir, { recursive: true });
  const byId = new Map(corpus.skills.map((skill) => [skill.id, skill]));
  const failures = [];
  const stats = {
    model: chat.model,
    transport,
    batchSize,
    targets: targets.length,
    cached: 0,
    generated: 0,
    failed: 0,
    totalCalls: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    qcRejected: 0,
    totalAttempts: 0,
    models: {},
    warnings: [],
  };

  let processed = 0;
  let lastFlush = Date.now();
  const flushCorpus = (force = false) => {
    if (!force && Date.now() - lastFlush < 5000) return;
    lastFlush = Date.now();
    writeFileSync(corpusPath, `${JSON.stringify(corpus, null, 2)}\n`);
  };
  const logProgress = (skillId, count) => {
    processed += 1;
    if (processed % 25 === 0 || processed === targets.length) {
      console.log(
        `[synth] ${processed}/${targets.length} cached=${stats.cached} generated=${stats.generated} failed=${stats.failed} calls=${stats.totalCalls} ${skillId}(${count})`,
      );
      flushCorpus(true);
    } else {
      flushCorpus(false);
    }
  };

  const absorbCandidates = (state, candidates) => {
    if (!Array.isArray(candidates)) {
      state.rejectionReasons.push('not_array');
      return;
    }
    const check = qualityCheck(candidates, { body: state.body, name: state.skill.name });
    for (const item of check.rejected) state.rejectionReasons.push(item.reason);
    for (const item of check.accepted) {
      if (state.accepted.length >= 8) break;
      const key = normalizeText(item);
      if (state.acceptedSet.has(key)) continue;
      state.acceptedSet.add(key);
      state.accepted.push(item);
    }
  };

  const finalizeState = (state) => {
    const skill = state.skill;
    const examples = state.accepted.slice(0, 8);
    const examplesHash = sha256(JSON.stringify(examples));
    const record = {
      skillId: skill.id,
      bodyHash: skill.bodyHash,
      examples,
      examplesSource: 'ai',
      examplesHash,
      meta: {
        model: chat.model,
        transport,
        generatedAt: new Date().toISOString(),
        attempts: state.attempts,
        qc: {
          accepted: examples.length,
          rejectedSample: state.rejectionReasons.slice(0, 12),
        },
        warning: examples.length < 5 ? `insufficient_examples:${examples.length}${state.lastError ? `:${String(state.lastError.message).slice(0, 120)}` : ''}` : null,
      },
    };
    writeFileSync(state.cachePath, `${JSON.stringify(record, null, 2)}\n`);
    skill.examples = examples;
    skill.examplesSource = 'ai';
    skill.examplesHash = examplesHash;
    stats.generated += 1;
    stats.totalAttempts += state.attempts;
    stats.qcRejected += state.rejectionReasons.length;
    stats.models[chat.model] = (stats.models[chat.model] ?? 0) + 1;
    if (examples.length < 5) {
      stats.warnings.push(`${skill.id}: 仅 ${examples.length} 条合格 examples`);
      failures.push({ skillId: skill.id, reason: record.meta.warning, attempts: state.attempts });
    }
    return examples.length;
  };

  // 先命中缓存（按 bodyHash 失效），未命中的技能进入批量/单条生成队列。
  const states = [];
  for (const skill of targets) {
    const body = stripFrontmatter(skill.body).trim();
    const cachePath = join(outDir, `${skill.id}.json`);
    const cached = readJson(cachePath, null);
    if (
      !args.force &&
      cached &&
      cached.bodyHash === skill.bodyHash &&
      Array.isArray(cached.examples) &&
      cached.examples.length >= 5
    ) {
      const check = qualityCheck(cached.examples, { body, name: skill.name });
      if (check.accepted.length >= 5) {
        skill.examples = check.accepted.slice(0, 8);
        skill.examplesSource = 'ai';
        skill.examplesHash = sha256(JSON.stringify(skill.examples));
        stats.cached += 1;
        stats.totalAttempts += Number(cached.meta?.attempts ?? 0);
        const modelKey = cached.meta?.model ?? 'unknown';
        stats.models[modelKey] = (stats.models[modelKey] ?? 0) + 1;
        logProgress(skill.id, skill.examples.length);
        continue;
      }
    }
    states.push({
      skill,
      body,
      cachePath,
      accepted: [],
      acceptedSet: new Set(),
      rejectionReasons: [],
      attempts: 0,
      lastError: null,
      done: false,
    });
  }

  async function requestForBatch(batch) {
    const singleMode = batchSize === 1;
    const messages = singleMode ? buildMessages(batch[0].body) : buildBatchMessages(batch.map((state) => state.body));
    for (const state of batch) state.attempts += 1;
    stats.totalCalls += 1;
    const response = await callChatCompletion({
      transport,
      baseUrl: chat.baseUrl,
      apiKey: chat.apiKey,
      model: chat.model,
      sessionId: `synth-examples:${batch.map((state) => state.skill.id).join('+')}`.slice(0, 120),
      messages,
      temperature: 0.5 + batch[0].attempts * 0.05,
      maxTokens: transport === 'cli' ? 12000 : 4000,
      timeoutMs: transport === 'cli' ? 240000 : 60000,
      maxRetries: transport === 'cli' ? 1 : 2,
    });
    if (response.usage) {
      stats.totalPromptTokens += Number(response.usage.prompt_tokens ?? 0);
      stats.totalCompletionTokens += Number(response.usage.completion_tokens ?? 0);
    }
    if (singleMode) {
      absorbCandidates(batch[0], extractJsonValue(response.text, 'array'));
      return;
    }
    const parsed = extractJsonValue(response.text, 'object');
    batch.forEach((state, index) => {
      const candidates = parsed[String(index + 1)] ?? parsed[index + 1] ?? [];
      absorbCandidates(state, candidates);
    });
  }

  const maxAttempts = Math.max(1, Math.trunc(args.attempts));
  let active = states;
  while (active.length > 0) {
    const batches = [];
    for (let i = 0; i < active.length; i += batchSize) batches.push(active.slice(i, i + batchSize));
    let cursor = 0;
    const workerCount = Math.max(1, Math.min(args.concurrency, batches.length));
    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < batches.length) {
        const batch = batches[cursor];
        cursor += 1;
        const callStart = Date.now();
        try {
          await requestForBatch(batch);
        } catch (error) {
          const message = String(error?.message ?? error);
          for (const state of batch) {
            state.lastError = error;
            state.rejectionReasons.push(`api_error:${message.slice(0, 120)}`);
          }
          console.error(`[synth] batch 调用失败（${batch.length} 个技能，attempts=${batch[0].attempts}）: ${message.slice(0, 160)}`);
          if (transport === 'http' && batch[0].attempts < maxAttempts) await sleep(350 * batch[0].attempts);
        }
        for (const state of batch) {
          if (!state.done && state.accepted.length >= 5) {
            state.done = true;
            const count = finalizeState(state);
            logProgress(state.skill.id, count);
          }
        }
        if (batchSize > 1 && batch[0].attempts === 1) {
          console.log(
            `[synth] batch(${batch.length}) 完成，用时 ${((Date.now() - callStart) / 1000).toFixed(1)}s，本轮已达标 ${batch.filter((state) => state.done).length}/${batch.length}`,
          );
        }
      }
    });
    await Promise.all(workers);
    active = active.filter((state) => !state.done && state.attempts < maxAttempts);
  }

  // 达到重试上限仍未凑够 5 条的技能：保留已通过的合格条目并记录告警（不阻塞流程）。
  for (const state of states) {
    if (state.done) continue;
    state.done = true;
    const count = finalizeState(state);
    logProgress(state.skill.id, count);
  }

  flushCorpus(true);
  stats.qcRejected = Math.round(stats.qcRejected);
  stats.counts = { withAtLeast5: corpus.skills.filter((skill) => (skill.examples?.length ?? 0) >= 5).length };
  writeFileSync(join(ROOT, 'data', 'generated', 'synth-examples-report.json'), `${JSON.stringify({ ...stats, failures }, null, 2)}\n`);
  console.log(`[synth] done: cached=${stats.cached} generated=${stats.generated} failed=${stats.failed} calls=${stats.totalCalls}`);
  console.log(`[synth] tokens prompt=${stats.totalPromptTokens} completion=${stats.totalCompletionTokens}`);
  if (failures.length > 0) {
    console.log(`[synth] 有 ${failures.length} 个技能示例不足或被降级，详见 data/generated/synth-examples-report.json；可重跑同一命令补齐`);
  }
}

const isMainModule = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMainModule) {
  main().catch((error) => {
    console.error(`[synth] 失败: ${error?.stack ?? error}`);
    process.exitCode = 1;
  });
}
