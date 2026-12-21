#!/usr/bin/env node
// 为每个技能目录生成 12 条固定槽位 examples.txt。只读取 SKILL.md 正文；不读取 name/description。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { stripFrontmatter } from '../plugin/chunker.js';
import { callChatCompletion, extractJsonValue, resolveChatConfig } from './lib/opencode.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SLOTS = [
  '核心对象 + 核心动作',
  '具体字段 / 版本 / 数量 / 容量',
  '失败分支 / 错误 / 回滚',
  '权限 / 审批 / 有效期',
  '英文请求',
  '中英混合请求',
  '很短的口语问法（20 字以内）',
  '多步骤 / 交付物 / 清单',
  '排查 / 原因排序 / 诊断',
  '对比 / 取舍 / 选择',
  '时间线 / 历史 / 演进',
  '边界 / 例外 / 不适用',
];
const sha = (text) => createHash('sha256').update(String(text)).digest('hex');
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

function args() {
  const out = { skillsDir: null, model: 'commandcode/deepseek/deepseek-v4.1-flash', transport: 'cli', batchSize: 4, concurrency: 3, attempts: 2, force: false, limit: 0 };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]; const value = argv[i + 1];
    if (key === '--skills-dir') out.skillsDir = value, i += 1;
    else if (key === '--model') out.model = value, i += 1;
    else if (key === '--transport') out.transport = value, i += 1;
    else if (key === '--batch-size') out.batchSize = Number(value), i += 1;
    else if (key === '--concurrency') out.concurrency = Number(value), i += 1;
    else if (key === '--attempts') out.attempts = Number(value), i += 1;
    else if (key === '--limit') out.limit = Number(value), i += 1;
    else if (key === '--force') out.force = true;
  }
  return out;
}

function buildMessages(bodies) {
  const blocks = bodies.map((body, index) => `<doc index="${index + 1}">\n${body}\n</doc>`).join('\n\n');
  return [
    { role: 'system', content: '你是技能检索评测的数据合成助手。你只输出 JSON 对象，不输出解释或 Markdown 代码块。' },
    { role: 'user', content: `下面是 ${bodies.length} 段互相独立的技能正文。请为每段正文写 12 条真实用户会直接说出口的请求，按以下 12 个槽位各写 1 条：\n${SLOTS.map((slot, i) => `${i + 1}. ${slot}`).join('\n')}\n\n要求：\n1. 每条 1-3 句，必须带该段正文里具体的对象名、系统名、组件名、数量、角色、失败分支或约束中的至少两项；\n2. 槽位和这段正文完全不相关时，改成同一技能里最接近的具体场景，不要编造正文没有的系统或主题；\n3. 12 条之间不要重复，不要只换一两个词；\n4. 不要出现“技能、工具、文档、正文、页面、HTML”等元词，不要提技能名称；\n5. 只输出 JSON 对象，键为 "1".."${bodies.length}"，每个值为 12 个字符串的数组；不要其他内容。\n\n${blocks}` },
  ];
}

function readSkills(skillsDir) {
  const names = readdirSync(skillsDir).filter((dir) => statSync(join(skillsDir, dir)).isDirectory()).sort();
  const skills = [];
  for (const id of names) {
    const dir = join(skillsDir, id); const skillPath = join(dir, 'SKILL.md');
    if (!existsSync(skillPath)) continue;
    const body = stripFrontmatter(readFileSync(skillPath, 'utf8')).trim();
    if (!body) continue;
    const examplePath = join(dir, 'examples.txt');
    const markerPath = join(dir, '.examples-12.json');
    const marker = existsSync(markerPath) ? JSON.parse(readFileSync(markerPath, 'utf8')) : null;
    const existing = existsSync(examplePath) ? readFileSync(examplePath, 'utf8').split(/\r?\n/).filter(Boolean) : [];
    skills.push({ id, dir, body, bodyHash: sha(body), marker, existing });
  }
  return skills;
}

function cleanExamples(value) {
  const list = Array.isArray(value) ? value : [];
  return list.map((item) => String(item ?? '').trim().replace(/^[-*•]\s*/, '').replace(/^\d+[.)、]\s*/, '').replace(/^["'“”]+|["'“”]+$/g, '').trim()).filter(Boolean).slice(0, 12);
}

async function main() {
  const opts = args();
  if (!opts.skillsDir) throw new Error('需要 --skills-dir');
  const skillsDir = resolve(ROOT, opts.skillsDir);
  const chat = resolveChatConfig({ model: opts.model, transport: opts.transport });
  const all = readSkills(skillsDir);
  let targets = all.filter((skill) => opts.force || !(skill.marker?.bodyHash === skill.bodyHash && skill.marker?.count === 12 && skill.existing.length === 12));
  if (opts.limit > 0) targets = targets.slice(0, opts.limit);
  console.log(`[synth-txt] skills=${all.length} targets=${targets.length} model=${opts.model} batch=${opts.batchSize} concurrency=${opts.concurrency}`);
  const failures = [];
  let done = 0;
  const batches = [];
  for (let i = 0; i < targets.length; i += opts.batchSize) batches.push(targets.slice(i, i + opts.batchSize));
  let cursor = 0;
  async function worker() {
    while (cursor < batches.length) {
      const batch = batches[cursor++];
      let parsed = null; let lastError = null;
      for (let attempt = 1; attempt <= opts.attempts; attempt += 1) {
        try {
          const response = await callChatCompletion({
            transport: chat.transport,
            baseUrl: chat.baseUrl,
            apiKey: chat.apiKey,
            model: chat.model,
            sessionId: `synth-examples-txt:${batch.map((skill) => skill.id).join('+')}`.slice(0, 120),
            messages: buildMessages(batch.map((skill) => skill.body)),
            temperature: 0.45 + attempt * 0.05,
            maxTokens: 12000,
            timeoutMs: 240000,
            maxRetries: 1,
          });
          parsed = extractJsonValue(response.text, 'object');
          break;
        } catch (error) {
          lastError = error;
          console.error(`[synth-txt] batch 失败 attempt=${attempt}: ${String(error?.message ?? error).slice(0, 180)}`);
          await sleep(800 * attempt);
        }
      }
      if (!parsed) {
        for (const skill of batch) failures.push({ id: skill.id, reason: String(lastError?.message ?? lastError).slice(0, 180) });
        continue;
      }
      batch.forEach((skill, index) => {
        const examples = cleanExamples(parsed[String(index + 1)]);
        if (examples.length !== 12) {
          failures.push({ id: skill.id, reason: `expected 12 got ${examples.length}` });
          return;
        }
        writeFileSync(join(skill.dir, 'examples.txt'), `${examples.join('\n')}\n`);
        writeFileSync(join(skill.dir, '.examples-12.json'), `${JSON.stringify({ bodyHash: skill.bodyHash, count: 12, model: opts.model, generatedAt: new Date().toISOString() }, null, 2)}\n`);
        done += 1;
      });
      console.log(`[synth-txt] batches ${cursor}/${batches.length} done=${done} failed=${failures.length}`);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency, batches.length)) }, () => worker()));
  mkdirSync(join(ROOT, 'data', 'generated'), { recursive: true });
  writeFileSync(join(ROOT, 'data', 'generated', 'examples-txt-report.json'), `${JSON.stringify({ model: opts.model, skills: all.length, targets: targets.length, done, failures }, null, 2)}\n`);
  console.log(`[synth-txt] done=${done}/${targets.length} failures=${failures.length}`);
  if (failures.length > 0) console.log(`[synth-txt] 可重跑同一命令补齐；失败列表见 data/generated/examples-txt-report.json`);
}

main().catch((error) => { console.error(error?.stack ?? error); process.exitCode = 1; });
