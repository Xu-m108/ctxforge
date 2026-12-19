import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import { readSkillMeta } from './frontmatter.js';
import { estimateTokens } from './tokens.js';

export const DEFAULT_SKILL_ROOTS = [
  '.opencode/skills',
  '.claude/skills',
  '.agents/skills',
  join(homedir(), '.config/opencode/skills'),
];

const MAX_DEPTH = 6;

async function isFile(filePath) {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

export function expandHome(filePath) {
  if (!filePath) return filePath;
  if (filePath === '~') return homedir();
  if (filePath.startsWith('~/')) return join(homedir(), filePath.slice(2));
  return filePath;
}

function resolveRoot(root, cwd) {
  const expanded = expandHome(root);
  return resolve(cwd, expanded);
}

async function collectSkillFiles(directory, depth, output) {
  if (depth > MAX_DEPTH) return;

  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const fullPath = join(directory, entry.name);

    if (entry.isDirectory()) {
      const skillFile = join(fullPath, 'SKILL.md');
      if (await isFile(skillFile)) {
        output.push(skillFile);
      } else {
        await collectSkillFiles(fullPath, depth + 1, output);
      }
      continue;
    }

    if (depth === 0 && entry.isFile() && entry.name.endsWith('.md')) {
      output.push(fullPath);
    }
  }
}

function idFromPath(filePath) {
  return basename(filePath) === 'SKILL.md'
    ? basename(dirname(filePath))
    : basename(filePath, '.md');
}

/**
 * 扫描技能目录，返回技能列表以及同名 ID 的覆盖冲突。
 * 先出现的来源优先，符合“项目技能覆盖全局技能”的直觉。
 */
export async function scanSkills({
  cwd = process.cwd(),
  roots = DEFAULT_SKILL_ROOTS,
  includeGlobal = true,
} = {}) {
  const resolvedRoots = roots
    .filter((root) => includeGlobal || !expandHome(root).startsWith(homedir()))
    .map((root) => resolveRoot(root, cwd));

  const files = [];
  for (const root of resolvedRoots) {
    await collectSkillFiles(root, 0, files);
  }

  const skills = [];
  const conflicts = [];
  const seen = new Map();
  const seenFiles = new Set();

  for (const filePath of files) {
    if (seenFiles.has(filePath)) continue;
    seenFiles.add(filePath);

    const id = idFromPath(filePath);
    if (seen.has(id)) {
      conflicts.push({ id, kept: seen.get(id), shadowed: filePath });
      continue;
    }
    seen.set(id, filePath);

    let source;
    try {
      source = await readFile(filePath, 'utf8');
    } catch {
      seen.delete(id);
      continue;
    }

    const meta = readSkillMeta(filePath, source, id);
    skills.push({
      ...meta,
      tokens: estimateTokens(meta.body),
      descriptionTokens: estimateTokens(meta.description),
      bytes: Buffer.byteLength(source),
    });
  }

  return {
    skills: skills.sort((a, b) => a.id.localeCompare(b.id)),
    conflicts,
  };
}

export async function discoverSkills(options = {}) {
  return (await scanSkills(options)).skills;
}

/**
 * 为配置里只写了 path 的技能补齐正文、描述和 token。
 */
export async function hydrateSkills(skills, { cwd = process.cwd() } = {}) {
  const hydrated = [];

  for (const skill of skills) {
    if (!skill.path) {
      hydrated.push(skill);
      continue;
    }

    const filePath = resolve(cwd, expandHome(skill.path));
    let source;
    try {
      source = await readFile(filePath, 'utf8');
    } catch {
      hydrated.push(skill);
      continue;
    }

    const meta = readSkillMeta(filePath, source, skill.id);
    hydrated.push({
      ...skill,
      name: skill.name || meta.name,
      description: skill.description || meta.description,
      body: skill.body || meta.body,
      autoinvoke: skill.autoinvoke ?? meta.autoinvoke,
      tokens: skill.tokens || estimateTokens(meta.body),
      descriptionTokens: skill.descriptionTokens || estimateTokens(meta.description),
      path: filePath,
    });
  }

  return hydrated;
}

export async function discoverInstructionFiles(cwd = process.cwd()) {
  const files = [];
  let directory = resolve(cwd);

  while (true) {
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const candidate = join(directory, name);
      if (await isFile(candidate)) {
        files.push(candidate);
        break;
      }
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }

  const globalFile = join(homedir(), '.config/opencode/AGENTS.md');
  if (await isFile(globalFile)) files.push(globalFile);

  return [...new Set(files)];
}

export async function readProjectSignals(cwd = process.cwd()) {
  const signals = { dependencies: [], files: [] };

  try {
    const packageJson = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'));
    signals.dependencies = Object.keys({
      ...(packageJson.dependencies ?? {}),
      ...(packageJson.devDependencies ?? {}),
    });
  } catch {
    // 没有 package.json 时保持空信号
  }

  for (const name of ['playwright.config.js', 'playwright.config.ts', 'vite.config.js', 'next.config.js']) {
    if (await isFile(join(cwd, name))) signals.files.push(name);
  }

  return signals;
}
