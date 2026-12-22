#!/usr/bin/env node
// 为 data/real-skills 生成独立留出查询集；只读 SKILL.md 正文，不读 examples。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { stripFrontmatter } from '../plugin/chunker.js';
import { callChatCompletion, extractJsonValue, resolveChatConfig } from './lib/opencode.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha = (text) => createHash('sha256').update(String(text)).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const args = {
  skillsDir: 'data/real-skills',
  out: 'data/real-skills-eval/queries.jsonl',
  meta: 'data/real-skills-eval/queries-meta.json',
  model: 'commandcode/deepseek/deepseek-v4.1-flash',
  batchSize: 4,
  concurrency: 3,
  force: false,
};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const k = argv[i]; const v = argv[i + 1];
  if (k === '--skills-dir') args.skillsDir = v, i += 1;
  else if (k === '--out') args.out = v, i += 1;
  else if (k === '--meta') args.meta = v, i += 1;
  else if (k === '--model') args.model = v, i += 1;
  else if (k === '--batch-size') args.batchSize = Number(v), i += 1;
  else if (k === '--concurrency') args.concurrency = Number(v), i += 1;
  else if (k === '--force') args.force = true;
}

function readJson(file, fallback = null) { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; } }
function ngrams(text, n = 3) { const v = String(text).toLowerCase().replace(/\s+/g, ''); const s = new Set(); for (let i = 0; i <= v.length - n; i += 1) s.add(v.slice(i, i + n)); return s; }
function jaccard(a, b) { let inter = 0; for (const x of a) if (b.has(x)) inter += 1; return inter / Math.max(1, a.size + b.size - inter); }
function clean(text) { return String(text ?? '').trim().replace(/^["'“”]+|["'“”]+$/g, '').trim(); }
function valid(text, { body, examples, expectedId }) {
  const value = clean(text); const len = [...value].length; const reasons = [];
  if (len < 8 || len > 300) reasons.push(`length:${len}`);
  if (/技能|请调用|按照文档|某技能/i.test(value)) reasons.push('meta_phrase');
  if (jaccard(ngrams(value), ngrams(body)) > 0.75) reasons.push('copied_from_body');
  if (examples.some((e) => jaccard(ngrams(value), ngrams(e)) > 0.6)) reasons.push('too_similar_to_example');
  return { ok: reasons.length === 0, value, reasons };
}

function promptFor(batch) {
  const blocks = batch.map((s, i) => `<doc index="${i + 1}">\n${s.body}\n</doc>`).join('\n\n');
  return [{ role: 'system', content: '你是技能检索评测的查询生成助手。只输出 JSON 对象，不要解释或 Markdown。' }, { role: 'user', content: `下面是 ${batch.length} 段互相独立的技能正文（不含技能名称）。请为每一段正文各写 3 条真实用户会直接说出口的请求：\n1. 一条中文改写（paraphrase，中文，20–80 字）；\n2. 一条中文具体细节（specific，中文，20–90 字，必须带正文里的具体对象、字段、版本、数量或边界）；\n3. 一条英文或中英混合请求（en 或 mixed，按第 3 条要求：奇数任务用纯英文，偶数任务用中英混合；15–80 个英文单词或 20–90 字）。\n所有查询都必须需要参考该段正文里的流程/知识才能完成；不要出现“技能、工具、文档、正文、页面”等元词；不要直接复制正文原句；不要编造正文没有的主题。\n只输出 JSON 对象：键为 "1".."${batch.length}"，每个值为 {"paraphrase":"...","specific":"...","other":"...","otherLang":"en|mixed"}；不要其他内容。\n\n${blocks}` }];
}

function oodPrompt() {
  return [{ role: 'system', content: '你是评测数据生成助手。只输出 JSON 字符串数组，不要解释或 Markdown。' }, { role: 'user', content: '请生成 24 条真实用户会向通用 AI 助手提出的问题，用于检索评测的 OOD（无匹配）集合。要求：1. 与公司内部流程、规范、发布、部署、运维、合规、测试、数据平台、内部系统、文档模板、产品需求完全无关；2. 覆盖日常闲聊、通用编程、通识问答、学习/生活/兴趣爱好；3. 每条 8–60 字，彼此不重复；4. 不要出现“技能、工具、内部、流程、规范、发布”等词；5. 只输出 JSON 字符串数组（24 个字符串）。' }];
}

async function main() {
  const skillsDir = resolve(ROOT, args.skillsDir);
  const skills = readdirSync(skillsDir).sort().filter((id) => statSync(join(skillsDir, id)).isDirectory() && existsSync(join(skillsDir, id, 'SKILL.md'))).map((id) => {
    const dir = join(skillsDir, id); const body = stripFrontmatter(readFileSync(join(dir, 'SKILL.md'), 'utf8')).trim();
    const examples = existsSync(join(dir, 'examples.txt')) ? readFileSync(join(dir, 'examples.txt'), 'utf8').split(/\r?\n/).map((x) => x.trim()).filter(Boolean) : [];
    const meta = readJson(join(dir, 'meta.json'), {});
    return { id, body, examples, category: meta.categoryName ?? meta.category ?? 'real-skills' };
  });
  const hashed = [...skills].sort((a, b) => sha(a.id).localeCompare(sha(b.id)));
  const devIds = new Set(hashed.slice(0, Math.floor(hashed.length / 2)).map((s) => s.id));
  const chat = resolveChatConfig({ model: args.model, transport: 'cli' });
  const batches = []; for (let i = 0; i < skills.length; i += args.batchSize) batches.push(skills.slice(i, i + args.batchSize));
  const generated = new Map(); let cursor = 0;
  async function worker() {
    while (cursor < batches.length) {
      const batch = batches[cursor++]; let parsed = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try { const r = await callChatCompletion({ transport: chat.transport, model: chat.model, messages: promptFor(batch), temperature: 0.5 + attempt * 0.05, maxTokens: 5000, timeoutMs: 180000, maxRetries: 1 }); parsed = extractJsonValue(r.text, 'object'); break; }
        catch (e) { console.error(`[real-queries] batch ${cursor} attempt ${attempt}: ${String(e?.message ?? e).slice(0, 160)}`); await sleep(500 * attempt); }
      }
      if (!parsed) continue;
      batch.forEach((skill, idx) => { const p = parsed[String(idx + 1)] ?? {}; generated.set(skill.id, { p, idx: skills.indexOf(skill) }); });
      console.log(`[real-queries] ${cursor}/${batches.length}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(args.concurrency, batches.length) }, () => worker()));
  const failures = []; const matching = []; let seq = 0;
  for (const skill of skills) {
    const item = generated.get(skill.id); if (!item) { failures.push({ skillId: skill.id, reason: 'missing_output' }); continue; }
    const specs = [
      { type: 'paraphrase', lang: 'zh', text: item.p.paraphrase },
      { type: 'specific', lang: 'zh', text: item.p.specific },
      { type: item.p.otherLang === 'en' ? 'english' : 'cross-lingual', lang: item.p.otherLang === 'en' ? 'en' : 'mixed', text: item.p.other },
    ];
    for (const spec of specs) { const c = valid(spec.text, { body: skill.body, examples: skill.examples, expectedId: skill.id }); if (!c.ok) { failures.push({ skillId: skill.id, type: spec.type, reasons: c.reasons, text: clean(spec.text).slice(0, 80) }); continue; } seq += 1; matching.push({ id: `R${String(seq).padStart(3,'0')}`, query: c.value, expectedSkillIds: [skill.id], type: spec.type, lang: spec.lang, split: devIds.has(skill.id) ? 'dev' : 'test' }); }
  }
  let ood = []; let oodParsed = null;
  for (let attempt = 1; attempt <= 3 && !oodParsed; attempt += 1) { try { const r = await callChatCompletion({ transport: 'cli', model: args.model, messages: oodPrompt(), temperature: 0.7, maxTokens: 2500, timeoutMs: 180000, maxRetries: 1 }); oodParsed = extractJsonValue(r.text, 'array'); } catch (e) { console.error(`[real-queries] ood attempt ${attempt}: ${String(e?.message ?? e).slice(0, 160)}`); } }
  const used = new Set(matching.map((q) => q.query)); for (const text of (Array.isArray(oodParsed) ? oodParsed : [])) { const v = clean(text); if ([...v].length < 6 || [...v].length > 100 || used.has(v) || /技能|工具|内部|流程|规范|发布|skills?/i.test(v)) continue; used.add(v); ood.push(v); }
  const oodHashes = ood.map((text, i) => ({ text, id: `O${String(i+1).padStart(3,'0')}`, h: sha(text) })).sort((a,b)=>a.h.localeCompare(b.h));
  const oodDev = new Set(oodHashes.slice(0, Math.floor(oodHashes.length / 2)).map((x) => x.id));
  const final = [...matching, ...ood.map((query, i) => ({ id: `O${String(i+1).padStart(3,'0')}`, query, expectedSkillIds: [], type: 'ood', lang: /[\u4e00-\u9fff]/.test(query) ? 'zh' : 'en', split: oodDev.has(`O${String(i+1).padStart(3,'0')}`) ? 'dev' : 'test' }))];
  const outPath = resolve(ROOT, args.out), metaPath = resolve(ROOT, args.meta); mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${final.map((q) => JSON.stringify(q)).join('\n')}\n`);
  const meta = { generatedAt: new Date().toISOString(), corpus: args.skillsDir, model: args.model, counts: { total: final.length, matching: matching.length, ood: ood.length, dev: final.filter(q=>q.split==='dev').length, test: final.filter(q=>q.split==='test').length, byType: Object.fromEntries([...new Set(final.map(q=>q.type))].map(t=>[t,final.filter(q=>q.type===t).length])) }, failures };
  writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  console.log(JSON.stringify(meta.counts, null, 2)); console.log(`failures=${failures.length} out=${outPath}`);
}
main().catch((e) => { console.error(e?.stack ?? e); process.exitCode = 1; });
