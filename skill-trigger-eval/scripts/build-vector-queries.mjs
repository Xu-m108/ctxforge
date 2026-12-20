#!/usr/bin/env node
// 全自动生成留出查询集 data/vector-eval/queries.jsonl：
// - 60 个技能（每类目 6 个）× 2 条查询 = 120 条匹配查询（paraphrase / specific / english / cross-lingual）
// - 25 条 OOD（无匹配）查询
// 查询仅从正文生成（不传 name/description），与 examples 独立生成并做重叠过滤；支持缓存续跑。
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
    catalog: 'data/skills.catalog.json',
    out: 'data/vector-eval/queries.jsonl',
    meta: 'data/vector-eval/queries-meta.json',
    cacheDir: 'data/generated/queries',
    model: null,
    transport: null,
    concurrency: 8,
    force: false,
    skipMatching: false,
    skipOod: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--corpus') args.corpus = value, i += 1;
    else if (key === '--catalog') args.catalog = value, i += 1;
    else if (key === '--out') args.out = value, i += 1;
    else if (key === '--meta') args.meta = value, i += 1;
    else if (key === '--cache-dir') args.cacheDir = value, i += 1;
    else if (key === '--model') args.model = value, i += 1;
    else if (key === '--transport') args.transport = value, i += 1;
    else if (key === '--concurrency') args.concurrency = Number(value), i += 1;
    else if (key === '--force') args.force = true;
    else if (key === '--skip-matching') args.skipMatching = true;
    else if (key === '--skip-ood') args.skipOod = true;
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
  let inter = 0;
  for (const gram of a) if (b.has(gram)) inter += 1;
  return inter / (a.size + b.size - inter);
}
function containment(part, whole) {
  if (part.size === 0) return 0;
  let inter = 0;
  for (const gram of part) if (whole.has(gram)) inter += 1;
  return inter / part.size;
}
function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}
function readJson(file, fallback) {
  try {
    if (!existsSync(file)) return fallback;
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}
function hasCjk(text) {
  return /[\u4e00-\u9fff]/.test(text);
}
function hasLatin(text) {
  return /[A-Za-z]{2,}/.test(text);
}

const META_PHRASE = /本技能|该技能|这个技能|此技能|技能用于|本文档|该文档|正文中|\bskills?\b|技能/i;

export const SLOT_B_SPECS = [
  {
    type: 'specific',
    lang: 'zh',
    instruction: 'B：一条更具体的中文请求，必须包含正文里的某个具体对象、系统名、组件名、表名、术语、版本号或边界细节（specific，中文，12–55 字）。',
  },
  {
    type: 'english',
    lang: 'en',
    instruction: 'B：一条自然的英文用户请求，用英文询问正文所描述的具体对象或任务（english，纯英文，8–30 个英文单词，不要出现中文，必须带上正文里的具体对象/系统/任务词）。',
  },
  {
    type: 'cross-lingual',
    lang: 'mixed',
    instruction: 'B：一条中英混合的自然请求：中文句子里自然夹入英文术语/系统名/命令，或英文句子里夹中文对象名词（cross-lingual，中英混合，12–55 字）。',
  },
];

export function buildQueryPrompt(skill, slotBSpec) {
  const body = stripFrontmatter(skill.body).trim();
  return [
    {
      role: 'system',
      content: '你是技能检索评测的查询生成助手。只输出 JSON 对象，不要解释或 Markdown 代码块。',
    },
    {
      role: 'user',
      content: `下面是一段技能正文说明（不包含技能名称）：
<body>
${body}
</body>

A：一条中文口语化用户请求：换一种说法表达正文中**具体的对象/系统/任务**及其需求，不要照抄正文原句（paraphrase，中文，10–45 字）。
${slotBSpec.instruction}

通用要求：
1. 两条都必须包含正文里的具体对象、系统名、组件名、动作类型或可区分的标题词（优先从正文“适用场景”部分和文档标题信息中取材），让读者能看出用户要处理的具体对象和任务；不要只写“上线前检查依赖版本”“灰度阶段观察监控”“确认影响范围”这类在其他流程里也通用的空泛步骤。
2. 两条都是真实用户会直接说出口的提问或请求，不要写“本技能……”之类的说明句。
3. 不要出现“技能”“skill”“工具”“文档”“正文”等元词；不要提及任何技能名称；不要编造正文没有涉及的主题。
只输出 JSON 对象：{"a": "...", "b": "..."}，不要其他内容。`,
    },
  ];
}

export function qualityCheckQuery(text, { slot, body, examples, otherQueries, spec }) {
  const reasons = [];
  if (typeof text !== 'string') return { ok: false, reason: 'not_string' };
  const value = text.trim().replace(/^["'“”]+|["'“”]+$/g, '').trim();
  const length = [...value].length;
  if (length < 6 || length > 160) reasons.push(`length:${length}`);
  if (META_PHRASE.test(value)) reasons.push('meta_phrase');
  const grams = ngrams(value);
  if (containment(grams, ngrams(body)) > 0.75) reasons.push('copied_from_body');
  for (const example of examples ?? []) {
    if (normalizeText(example) === normalizeText(value) || jaccard(grams, ngrams(example)) > 0.6) {
      reasons.push('too_similar_to_example');
      break;
    }
  }
  for (const other of otherQueries ?? []) {
    if (normalizeText(other) === normalizeText(value) || jaccard(grams, ngrams(other)) > 0.85) {
      reasons.push('duplicate_query');
      break;
    }
  }
  if (spec.lang === 'zh' && !hasCjk(value)) reasons.push('expected_zh');
  if (spec.lang === 'en' && (!hasLatin(value) || hasCjk(value))) reasons.push('expected_en_only');
  if (spec.lang === 'mixed' && (!hasCjk(value) || !hasLatin(value))) reasons.push('expected_mixed');
  return { ok: reasons.length === 0, value, reasons };
}

function selectSkills(corpus, catalog) {
  const sourceById = new Map((catalog.skills ?? []).map((skill) => [skill.id, skill.source ?? 'synthetic']));
  const byCategory = new Map();
  for (const skill of corpus.skills) {
    const key = skill.categoryName ?? skill.category ?? '未分类';
    if (!byCategory.has(key)) byCategory.set(key, []);
    byCategory.get(key).push(skill);
  }
  const selected = [];
  let order = 0;
  for (const [categoryName, skills] of byCategory) {
    const curated = skills.filter((skill) => sourceById.get(skill.id) === 'curated');
    const synthetic = skills.filter((skill) => sourceById.get(skill.id) !== 'curated');
    const picked = [...curated.slice(0, 3), ...synthetic.slice(0, Math.max(0, 6 - Math.min(curated.length, 3)))].slice(0, 6);
    for (const skill of picked) {
      selected.push({
        skill,
        order: order++,
        categoryName,
        split: order % 5 < 2 ? 'dev' : 'test',
        slotBSpec: SLOT_B_SPECS[order % 3],
      });
    }
  }
  return selected;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const corpus = JSON.parse(readFileSync(resolve(ROOT, args.corpus), 'utf8'));
  const catalog = JSON.parse(readFileSync(resolve(ROOT, args.catalog), 'utf8'));
  const cacheDir = resolve(ROOT, args.cacheDir);
  const outPath = resolve(ROOT, args.out);
  const metaPath = resolve(ROOT, args.meta);
  const chat = resolveChatConfig({
    ...(args.model ? { model: args.model } : {}),
    ...(args.transport ? { transport: args.transport } : {}),
  });
  const cliTransport = chat.transport === 'cli';
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(dirname(outPath), { recursive: true });

  const selected = selectSkills(corpus, catalog);
  const failures = [];
  const stats = {
    model: chat.model,
    selectedSkills: selected.length,
    cachedSkills: 0,
    generatedSkills: 0,
    totalCalls: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    qcRejected: 0,
    totalAttempts: 0,
    models: {},
  };

  async function ensureSkillQueries(entry) {
    const { skill, slotBSpec } = entry;
    const body = stripFrontmatter(skill.body).trim();
    const cachePath = join(cacheDir, `${skill.id}.json`);
    const cached = readJson(cachePath, null);
    if (
      !args.force &&
      cached &&
      cached.bodyHash === skill.bodyHash &&
      cached.slotBType === slotBSpec.type &&
      cached.slotBLang === slotBSpec.lang &&
      Array.isArray(cached.queries) &&
      cached.queries.length === 2
    ) {
      const checks = cached.queries.map((query) =>
        qualityCheckQuery(query.text, {
          slot: query.slot,
          body,
          examples: skill.examples,
          otherQueries: [],
          spec: query.slot === 'A' ? { lang: 'zh' } : slotBSpec,
        }),
      );
      if (checks.every((check) => check.ok)) {
        stats.cachedSkills += 1;
        stats.totalAttempts += Number(cached.meta?.attempts ?? 0);
        const modelKey = cached.meta?.model ?? 'unknown';
        stats.models[modelKey] = (stats.models[modelKey] ?? 0) + 1;
        return cached.queries;
      }
    }

    const accepted = new Map();
    const rejectedReasons = [];
    let attempts = 0;
    while (accepted.size < 2) {
      attempts += 1;
      if (attempts > 3) break;
      stats.totalCalls += 1;
      try {
        const response = await callChatCompletion({
          transport: chat.transport,
          baseUrl: chat.baseUrl,
          apiKey: chat.apiKey,
          model: chat.model,
          sessionId: `vector-queries:${skill.id}`,
          messages: buildQueryPrompt(skill, slotBSpec),
          temperature: 0.55 + attempts * 0.05,
          maxTokens: 2000,
          timeoutMs: cliTransport ? 180000 : 60000,
          maxRetries: cliTransport ? 1 : 2,
        });
        if (response.usage) {
          stats.totalPromptTokens += Number(response.usage.prompt_tokens ?? 0);
          stats.totalCompletionTokens += Number(response.usage.completion_tokens ?? 0);
        }
        const parsed = extractJsonValue(response.text, 'object');
        const candidates = [
          { slot: 'A', type: 'paraphrase', lang: 'zh', text: parsed.a, spec: { lang: 'zh' } },
          { slot: 'B', type: slotBSpec.type, lang: slotBSpec.lang, text: parsed.b, spec: slotBSpec },
        ];
        const current = [...accepted.values()].map((item) => item.text);
        for (const candidate of candidates) {
          if (accepted.has(candidate.slot)) continue;
          const check = qualityCheckQuery(candidate.text, {
            slot: candidate.slot,
            body,
            examples: skill.examples,
            otherQueries: current,
            spec: candidate.spec,
          });
          rejectedReasons.push(...check.reasons);
          if (check.ok) {
            accepted.set(candidate.slot, { ...candidate, text: check.value });
            current.push(check.value);
          }
        }
      } catch (error) {
        rejectedReasons.push(`api_error:${String(error?.message ?? error).slice(0, 120)}`);
        await sleep(400 * attempts);
      }
      if (accepted.size >= 2) break;
    }
    const queries = ['A', 'B'].map((slot) => accepted.get(slot)).filter(Boolean);
    const record = {
      skillId: skill.id,
      categoryName: entry.categoryName,
      split: entry.split,
      bodyHash: skill.bodyHash,
      slotBType: slotBSpec.type,
      slotBLang: slotBSpec.lang,
      queries,
      meta: {
        model: chat.model,
        generatedAt: new Date().toISOString(),
        attempts,
        rejectedSample: rejectedReasons.slice(0, 12),
        complete: queries.length === 2,
      },
    };
    writeFileSync(cachePath, `${JSON.stringify(record, null, 2)}\n`);
    stats.generatedSkills += 1;
    stats.totalAttempts += attempts;
    stats.models[chat.model] = (stats.models[chat.model] ?? 0) + 1;
    stats.qcRejected += rejectedReasons.length;
    if (queries.length < 2) failures.push({ skillId: skill.id, got: queries.length, rejected: rejectedReasons.slice(0, 6) });
    return queries;
  }

  // 并发执行匹配查询的技能级生成
  const matchingRecords = new Array(selected.length).fill(null);
  if (!args.skipMatching) {
    let cursor = 0;
    let done = 0;
    async function worker() {
      while (cursor < selected.length) {
        const index = cursor++;
        const entry = selected[index];
        try {
          matchingRecords[index] = { entry, queries: await ensureSkillQueries(entry) };
        } catch (error) {
          failures.push({ skillId: entry.skill.id, reason: String(error?.message ?? error).slice(0, 200) });
          matchingRecords[index] = { entry, queries: [] };
        }
        done += 1;
        if (done % 10 === 0 || done === selected.length) {
          console.log(`[queries] ${done}/${selected.length} cached=${stats.cachedSkills} generated=${stats.generatedSkills} calls=${stats.totalCalls}`);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(args.concurrency, selected.length)) }, () => worker()));
  }

  // OOD 查询生成（缓存为单个文件）
  let oodQueries = [];
  const oodCachePath = join(cacheDir, '_ood.json');
  const cachedOod = readJson(oodCachePath, null);
  if (!args.skipOod) {
    if (!args.force && cachedOod && Array.isArray(cachedOod.queries) && cachedOod.queries.length >= 25) {
      oodQueries = cachedOod.queries.slice(0, 25);
      stats.cachedSkills += 1;
      stats.totalAttempts += Number(cachedOod.attempts ?? 1);
      const oodModel = cachedOod.model ?? 'unknown';
      stats.models[oodModel] = (stats.models[oodModel] ?? 0) + 1;
    } else {
      const accepted = [];
      let attempts = 0;
      while (accepted.length < 25 && attempts < 3) {
        attempts += 1;
        stats.totalCalls += 1;
        try {
          const response = await callChatCompletion({
            transport: chat.transport,
            baseUrl: chat.baseUrl,
            apiKey: chat.apiKey,
            model: chat.model,
            sessionId: 'vector-queries:ood',
            messages: [
              { role: 'system', content: '你是评测数据生成助手。只输出 JSON 字符串数组，不要解释或 Markdown 代码块。' },
              {
                role: 'user',
                content: `请生成 25 条真实用户会向通用 AI 助手提出的请求。要求：
1. 这些请求必须与公司内部流程、规范、发布、部署、运维、合规、测试、数据平台、内部系统、文档模板、产品需求完全无关；
2. 覆盖日常闲聊、通用编程题、通识问答、学习/生活/兴趣爱好等不同主题，彼此不重复；
3. 每条 8–40 个字，自然口语；不要出现“技能”“skill”“工具”“内部”“流程”“规范”“发布”等词；
4. 只输出 JSON 字符串数组（25 个字符串）。`,
              },
            ],
            temperature: 0.7,
            maxTokens: 2000,
            timeoutMs: cliTransport ? 180000 : 60000,
            maxRetries: cliTransport ? 1 : 2,
          });
          if (response.usage) {
            stats.totalPromptTokens += Number(response.usage.prompt_tokens ?? 0);
            stats.totalCompletionTokens += Number(response.usage.completion_tokens ?? 0);
          }
          const parsed = extractJsonValue(response.text, 'array');
          const existingGrams = accepted.map((item) => ngrams(item));
          for (const item of parsed) {
            if (typeof item !== 'string') continue;
            const value = item.trim();
            const length = [...value].length;
            if (length < 6 || length > 100) continue;
            if (/内部|流程|规范|技能|\bskills?\b/i.test(value)) continue;
            const grams = ngrams(value);
            if (existingGrams.some((existing) => jaccard(existing, grams) > 0.8)) continue;
            accepted.push(value);
            existingGrams.push(grams);
            if (accepted.length >= 25) break;
          }
        } catch (error) {
          failures.push({ skillId: '_ood', reason: String(error?.message ?? error).slice(0, 200) });
          await sleep(400 * attempts);
        }
      }
      oodQueries = accepted.slice(0, 25);
      stats.totalAttempts += attempts;
      stats.models[chat.model] = (stats.models[chat.model] ?? 0) + 1;
      writeFileSync(oodCachePath, `${JSON.stringify({ generatedAt: new Date().toISOString(), model: chat.model, queries: oodQueries }, null, 2)}\n`);
    }
  } else if (cachedOod?.queries) {
    oodQueries = cachedOod.queries.slice(0, 25);
  }

  // 组装最终查询集
  const finalQueries = [];
  const usedNormalized = new Set();
  let sequence = 0;
  for (const record of matchingRecords) {
    if (!record) continue;
    for (const query of record.queries ?? []) {
      const normalized = normalizeText(query.text);
      if (usedNormalized.has(normalized)) continue;
      usedNormalized.add(normalized);
      sequence += 1;
      finalQueries.push({
        id: `Q${String(sequence).padStart(3, '0')}`,
        query: query.text,
        expectedSkillIds: [record.entry.skill.id],
        type: query.type,
        category: record.entry.categoryName,
        lang: query.lang,
        split: record.entry.split,
      });
    }
  }
  let oodSequence = 0;
  for (const text of oodQueries) {
    const normalized = normalizeText(text);
    if (usedNormalized.has(normalized)) continue;
    usedNormalized.add(normalized);
    oodSequence += 1;
    finalQueries.push({
      id: `O${String(oodSequence).padStart(3, '0')}`,
      query: text,
      expectedSkillIds: [],
      type: 'ood',
      category: 'ood',
      lang: hasCjk(text) ? 'zh' : 'en',
      split: 'test',
    });
  }

  writeFileSync(outPath, `${finalQueries.map((item) => JSON.stringify(item)).join('\n')}\n`);
  const matching = finalQueries.filter((item) => item.type !== 'ood');
  const ood = finalQueries.filter((item) => item.type === 'ood');
  const meta = {
    generatedAt: new Date().toISOString(),
    corpus: args.corpus,
    model: chat.model,
    baseUrl: chat.baseUrl,
    counts: {
      total: finalQueries.length,
      matching: matching.length,
      ood: ood.length,
      dev: finalQueries.filter((item) => item.split === 'dev').length,
      test: finalQueries.filter((item) => item.split === 'test').length,
      byType: Object.fromEntries(
        [...new Set(finalQueries.map((item) => item.type))].map((type) => [type, finalQueries.filter((item) => item.type === type).length]),
      ),
    },
    selectedSkills: selected.map((entry) => ({
      id: entry.skill.id,
      categoryName: entry.categoryName,
      split: entry.split,
      slotBType: entry.slotBSpec.type,
      slotBLang: entry.slotBSpec.lang,
    })),
    stats,
    failures,
  };
  writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  console.log(`[queries] 已生成 ${finalQueries.length} 条查询（匹配 ${matching.length} / OOD ${ood.length}）→ ${outPath}`);
  console.log(`[queries] counts: ${JSON.stringify(meta.counts)}`);
  if (failures.length > 0) {
    console.log(`[queries] 有 ${failures.length} 个技能/请求未完整生成，可重跑补齐; 详情见 ${metaPath}`);
  }
}

const isMainModule = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMainModule) {
  main().catch((error) => {
    console.error(`[queries] 失败: ${error?.stack ?? error}`);
    process.exitCode = 1;
  });
}
