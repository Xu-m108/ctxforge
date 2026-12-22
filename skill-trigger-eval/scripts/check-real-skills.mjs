#!/usr/bin/env node
// 校验真实技能目录：<skills-dir>/<skill-id>/{SKILL.md, examples.txt, meta.json}
// 规则：examples 6–12 行、无空行、无编号/项目符号、8–160 字、无重复、不含技能名、不含元话术。
// 用法：node scripts/check-real-skills.mjs [--dir data/real-skills] [--json]
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const META_WORDS = ['技能', 'skill 技能', '请调用', '调用工具', '按照文档', '某技能'];
// 技能 id 本身是文件格式/扩展名时，允许在例句里描述文件（docx/pdf/pptx/xlsx），
// 只把「docx 技能」这类把 id 当技能名的写法判为违规。
const FORMAT_IDS = new Set(['docx', 'pdf', 'pptx', 'xlsx', 'csv', 'doc', 'ppt', 'xls']);

function mentionsSkillName(text, id) {
  if (FORMAT_IDS.has(id)) {
    return new RegExp(`${id}\\s*(技能|skill|工具|插件)`, 'i').test(text);
  }
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9-])${escaped}(?![a-z0-9-])`, 'i').test(text);
}
const sha256 = (text) => `sha256:${createHash('sha256').update(String(text)).digest('hex')}`;

const argv = process.argv.slice(2);
const dirArg = argv.includes('--dir') ? argv[argv.indexOf('--dir') + 1] : 'data/real-skills';
const asJson = argv.includes('--json');
const skillsDir = resolve(ROOT, dirArg);

if (!existsSync(skillsDir)) {
  console.error(`目录不存在: ${skillsDir}`);
  process.exit(1);
}

const readExamples = (file) =>
  readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => line.replace(/^[-*•]\s*/, '').replace(/^\d+[.)、]\s*/, '').trim())
    .filter(Boolean);

const results = [];
const ids = readdirSync(skillsDir)
  .filter((name) => statSync(join(skillsDir, name)).isDirectory())
  .sort();

for (const id of ids) {
  const dir = join(skillsDir, id);
  const problems = [];
  const skillPath = join(dir, 'SKILL.md');
  const examplesPath = join(dir, 'examples.txt');
  const metaPath = join(dir, 'meta.json');

  if (!existsSync(skillPath)) problems.push('缺少 SKILL.md');
  if (!existsSync(examplesPath)) problems.push('缺少 examples.txt');
  if (!existsSync(metaPath)) problems.push('缺少 meta.json');

  let examples = [];
  let lines = [];
  if (existsSync(examplesPath)) {
    const raw = readFileSync(examplesPath, 'utf8');
    lines = raw.split(/\r?\n/);
    examples = readExamples(examplesPath);
    if (raw.includes('\r')) problems.push('存在 CRLF 换行');
    if (examples.length < 6 || examples.length > 12) problems.push(`examples 行数 ${examples.length} 不在 6–12`);
    if (lines.some((line) => line !== line.trim())) problems.push('存在行首/行尾空格');
    if (lines.some((line) => /^([-*•]|\d+[.)、])/.test(line))) problems.push('存在编号或项目符号');
    if (new Set(examples).size !== examples.length) problems.push('存在重复例句');
    for (const [i, text] of examples.entries()) {
      if (text.length < 8 || text.length > 160) problems.push(`第 ${i + 1} 条长度 ${text.length} 超出 8–160`);
      if (mentionsSkillName(text, id)) problems.push(`第 ${i + 1} 条含技能名`);
      for (const word of META_WORDS) {
        if (text.includes(word)) problems.push(`第 ${i + 1} 条含元话术「${word}」`);
      }
    }
  }

  if (existsSync(metaPath) && existsSync(skillPath)) {
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    const bodyHash = sha256(readFileSync(skillPath, 'utf8'));
    if (meta.id !== id) problems.push(`meta.id=${meta.id} 与目录名不一致`);
    if (meta.bodyHash && meta.bodyHash !== bodyHash) problems.push('meta.bodyHash 与 SKILL.md 不一致');
    if (meta.examples?.count !== examples.length) problems.push(`meta.examples.count=${meta.examples?.count} 与实际 ${examples.length} 不一致`);
    if (examples.length && meta.examples?.hash !== sha256(JSON.stringify(examples))) problems.push('meta.examples.hash 与实际不一致');
  }

  results.push({ id, examples: examples.length, ok: problems.length === 0, problems });
}

const failed = results.filter((r) => !r.ok);
if (asJson) {
  console.log(JSON.stringify({ total: results.length, failed: failed.length, results }, null, 2));
} else {
  for (const r of results) {
    console.log(`${r.ok ? '✓' : '✗'} ${r.id.padEnd(32)} examples=${r.examples}`);
    for (const p of r.problems) console.log(`    - ${p}`);
  }
  console.log(`\n合计 ${results.length} 个技能，通过 ${results.length - failed.length}，失败 ${failed.length}`);
}
process.exit(failed.length === 0 ? 0 : 1);
