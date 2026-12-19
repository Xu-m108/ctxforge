import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { parseConfigText } from '../core/config.js';
import {
  DEFAULT_SKILL_ROOTS,
  discoverSkills,
  expandHome,
  readProjectSignals,
  scanSkills,
} from '../core/discover.js';
import { expandGlob, hasGlobMagic } from '../core/glob.js';

async function isFile(filePath) {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function readJsonc(filePath) {
  try {
    return parseConfigText(await readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function configCandidates(directory) {
  return [
    join(directory, 'opencode.json'),
    join(directory, 'opencode.jsonc'),
    join(directory, '.opencode', 'opencode.json'),
    join(directory, '.opencode', 'opencode.jsonc'),
  ];
}

export async function findOpencodeConfigs(cwd = process.cwd()) {
  const directories = [];
  let current = resolve(cwd);

  while (true) {
    directories.unshift(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  const files = [];

  const globalCandidates = [
    join(homedir(), '.config', 'opencode', 'opencode.json'),
    join(homedir(), '.config', 'opencode', 'opencode.jsonc'),
  ];
  for (const filePath of globalCandidates) {
    if (await isFile(filePath)) {
      const config = await readJsonc(filePath);
      if (config) files.push({ path: filePath, config });
    }
  }

  for (const directory of directories) {
    for (const filePath of configCandidates(directory)) {
      if (await isFile(filePath)) {
        const config = await readJsonc(filePath);
        if (config) files.push({ path: filePath, config });
      }
    }
  }

  return files;
}

function extractMcpServers(config) {
  if (!config?.mcp || typeof config.mcp !== 'object') return {};

  if (config.mcp.servers && typeof config.mcp.servers === 'object') {
    return config.mcp.servers;
  }

  return Object.fromEntries(
    Object.entries(config.mcp).filter(
      ([name, value]) => name !== 'servers' && value && typeof value === 'object',
    ),
  );
}

async function expandInstructionEntry(entry, cwd) {
  if (typeof entry !== 'string' || /^https?:\/\//.test(entry)) return [];
  const expanded = expandHome(entry);
  if (hasGlobMagic(expanded)) return expandGlob(expanded, cwd);
  return [resolve(cwd, expanded)];
}

export async function loadOpencodeContext(cwd = process.cwd()) {
  const configFiles = await findOpencodeConfigs(cwd);
  const skillRoots = [];
  const instructions = [];
  const instructionEntries = [];
  const mcpServers = {};

  for (const { path, config } of configFiles) {
    for (const entry of config.skills ?? []) {
      if (typeof entry !== 'string' || /^https?:\/\//.test(entry)) continue;
      skillRoots.push(resolve(cwd, expandHome(entry)));
    }

    for (const entry of config.instructions ?? []) {
      if (typeof entry !== 'string' || /^https?:\/\//.test(entry)) continue;
      const expanded = await expandInstructionEntry(entry, cwd);
      instructionEntries.push({ entry, resolved: expanded, configPath: path });
      instructions.push(...expanded);
    }

    Object.assign(mcpServers, extractMcpServers(config));
  }

  return {
    configFiles,
    skillRoots: [...new Set([...DEFAULT_SKILL_ROOTS, ...skillRoots])],
    instructions: [...new Set(instructions)],
    instructionEntries,
    mcpServers,
    projectSignals: await readProjectSignals(cwd),
  };
}

export async function scanOpencodeSkills(cwd = process.cwd()) {
  const context = await loadOpencodeContext(cwd);
  const scanned = await scanSkills({ cwd, roots: context.skillRoots });
  return { ...scanned, context };
}

export async function discoverOpencodeSkills(cwd = process.cwd()) {
  const context = await loadOpencodeContext(cwd);
  return discoverSkills({ cwd, roots: context.skillRoots });
}
