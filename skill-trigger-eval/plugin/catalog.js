// 从真实技能目录加载展示用目录：id、标题、描述、正文。
// 标题/描述只用于候选展示和模型选择，不进入 examples 向量或打分。
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { stripFrontmatter } from './chunker.js';

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function parseFrontmatter(text) {
  const match = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return {};
  const out = {};
  let current = null;
  for (const line of match[1].split(/\r?\n/)) {
    const pair = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (pair) {
      current = pair[1];
      out[current] = pair[2].replace(/^['"]|['"]$/g, '').trim();
    } else if (current && /^\s+/.test(line)) {
      out[current] = `${out[current] ?? ''} ${line.trim()}`.trim();
    }
  }
  return out;
}

function listFiles(dir) {
  return readdirSync(dir)
    .filter((name) => !['SKILL.md', 'examples.txt', 'meta.json', '.examples-12.json'].includes(name))
    .filter((name) => {
      try {
        return statSync(join(dir, name)).isFile();
      } catch {
        return false;
      }
    });
}

export function loadCatalogFromSkillsDir(skillsDir) {
  if (!existsSync(skillsDir)) throw new Error(`技能目录不存在: ${skillsDir}`);
  const catalog = [];
  for (const id of readdirSync(skillsDir).sort()) {
    const dir = join(skillsDir, id);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const skillPath = join(dir, 'SKILL.md');
    if (!existsSync(skillPath)) continue;
    const raw = readFileSync(skillPath, 'utf8');
    const meta = readJson(join(dir, 'meta.json')) ?? {};
    const front = parseFrontmatter(raw);
    const name = String(meta.name ?? front.name ?? id).trim() || id;
    const description = String(meta.description ?? front.description ?? '').trim();
    catalog.push({
      id,
      name,
      description,
      categoryName: String(meta.categoryName ?? meta.category ?? front.category ?? '未分类'),
      body: stripFrontmatter(raw).trim(),
      files: listFiles(dir),
    });
  }
  if (catalog.length === 0) throw new Error(`没有在 ${skillsDir} 下找到 SKILL.md`);
  return catalog;
}

export function loadCatalogFromJson(file) {
  const raw = readJson(file);
  if (!raw) throw new Error(`技能目录 JSON 不存在或无效: ${file}`);
  return Array.isArray(raw) ? raw : raw.skills ?? [];
}

export function loadCatalog({ skillsDir, catalogPath }) {
  if (catalogPath) return loadCatalogFromJson(catalogPath);
  return loadCatalogFromSkillsDir(skillsDir);
}
