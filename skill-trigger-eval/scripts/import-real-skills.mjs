#!/usr/bin/env node
// 把已安装的真实技能导入为评测用技能目录：<out>/<skill-id>/{SKILL.md, examples.txt, meta.json}
// 只复制 SKILL.md（评测只读取正文与 examples）；examples.txt 已存在时保留，不被覆盖。
// 用法：
//   npx skills ls -g --json > /tmp/skills-ls.json
//   node scripts/import-real-skills.mjs --manifest /tmp/skills-ls.json --out data/real-skills
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = { manifest: null, out: 'data/real-skills', only: null };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--manifest') args.manifest = value, i += 1;
    else if (key === '--out') args.out = value, i += 1;
    else if (key === '--only') args.only = String(value).split(',').map((s) => s.trim()).filter(Boolean), i += 1;
  }
  if (!args.manifest) throw new Error('缺少 --manifest（skills CLI 的 ls --json 输出）');
  return args;
}

const sha256 = (text) => `sha256:${createHash('sha256').update(String(text)).digest('hex')}`;

function readFrontmatter(md) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  const out = {};
  if (!match) return out;
  for (const line of match[1].split(/\r?\n/)) {
    const m = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

function readExamplesTxt(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => line.replace(/^[-*•]\s*/, '').replace(/^\d+[.)、]\s*/, '').trim())
    .filter(Boolean);
}

const args = parseArgs(process.argv.slice(2));
const manifest = JSON.parse(readFileSync(args.manifest, 'utf8'));
const outDir = resolve(ROOT, args.out);
mkdirSync(outDir, { recursive: true });

const imported = [];
for (const entry of manifest) {
  if (args.only && !args.only.includes(entry.name)) continue;
  const src = entry.path;
  const skillMd = join(src, 'SKILL.md');
  if (!existsSync(skillMd)) {
    console.warn(`[skip] 缺少 SKILL.md: ${entry.name}`);
    continue;
  }
  const body = readFileSync(skillMd, 'utf8');
  const fm = readFrontmatter(body);
  const dir = join(outDir, entry.name);
  mkdirSync(dir, { recursive: true });
  copyFileSync(skillMd, join(dir, 'SKILL.md'));

  const examplesPath = join(dir, 'examples.txt');
  const examples = readExamplesTxt(examplesPath);
  const meta = {
    id: entry.name,
    name: fm.name ?? entry.name,
    description: fm.description ?? null,
    source: {
      repo: entry.source ?? null,
      url: entry.sourceUrl ?? null,
      type: entry.sourceType ?? null,
      scope: entry.scope ?? null,
    },
    upstreamPath: src,
    importedAt: new Date().toISOString(),
    bodyHash: sha256(body),
    examples: {
      count: examples.length,
      source: examples.length ? 'ai' : 'pending',
      hash: examples.length ? sha256(JSON.stringify(examples)) : null,
    },
  };
  writeFileSync(join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  imported.push(`${entry.name}${examples.length ? '' : ' (examples 待生成)'}`);
}

console.log(`已导入 ${imported.length} 个技能 → ${outDir}`);
for (const line of imported) console.log(`  - ${line}`);
