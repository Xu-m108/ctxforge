import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const MAX_HISTORY = 100;

export function defaultUsage() {
  return {
    version: 1,
    updatedAt: null,
    routes: 0,
    fallbacks: 0,
    skills: {},
    history: [],
  };
}

export function usageFilePath(cwd = process.cwd()) {
  return join(resolve(cwd), '.ctxforge', 'usage.json');
}

function emptySkillUsage() {
  return {
    matched: 0,
    selected: 0,
    lastMatchedAt: null,
    lastSelectedAt: null,
  };
}

export function normalizeUsage(raw) {
  const base = defaultUsage();
  if (!raw || typeof raw !== 'object') return base;

  base.updatedAt = raw.updatedAt ?? null;
  base.routes = Number.isFinite(Number(raw.routes)) ? Number(raw.routes) : 0;
  base.fallbacks = Number.isFinite(Number(raw.fallbacks)) ? Number(raw.fallbacks) : 0;

  if (raw.skills && typeof raw.skills === 'object') {
    for (const [id, value] of Object.entries(raw.skills)) {
      if (!value || typeof value !== 'object') continue;
      base.skills[id] = {
        matched: Number(value.matched) || 0,
        selected: Number(value.selected) || 0,
        lastMatchedAt: value.lastMatchedAt ?? null,
        lastSelectedAt: value.lastSelectedAt ?? null,
      };
    }
  }

  if (Array.isArray(raw.history)) {
    base.history = raw.history.slice(-MAX_HISTORY);
  }

  return base;
}

export async function loadUsage(options = {}) {
  const filePath = typeof options === 'string' ? usageFilePath(options) : options.path ?? usageFilePath(options.cwd);
  try {
    return normalizeUsage(JSON.parse(await readFile(filePath, 'utf8')));
  } catch {
    return defaultUsage();
  }
}

export async function saveUsage(usage, options = {}) {
  const filePath = typeof options === 'string' ? usageFilePath(options) : options.path ?? usageFilePath(options.cwd);
  await mkdir(dirname(filePath), { recursive: true });
  const normalized = normalizeUsage(usage);
  await writeFile(filePath, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  return filePath;
}

/**
 * 记录一次路由结果。返回新对象，不修改入参。
 */
export function recordRouteUsage(usage, result, { at = new Date().toISOString() } = {}) {
  const next = normalizeUsage(structuredClone(usage ?? {}));
  next.routes += 1;
  if (result?.mode === 'fallback' || result?.fallback) next.fallbacks += 1;
  next.updatedAt = at;

  const selectedIds = (result?.selected ?? []).map((item) => item.id);
  const matchedIds = new Set([
    ...selectedIds,
    ...(result?.candidates ?? []).map((item) => item.id),
  ]);

  for (const id of matchedIds) {
    if (!next.skills[id]) next.skills[id] = emptySkillUsage();
    next.skills[id].matched += 1;
    next.skills[id].lastMatchedAt = at;
  }

  for (const id of selectedIds) {
    if (!next.skills[id]) next.skills[id] = emptySkillUsage();
    next.skills[id].selected += 1;
    next.skills[id].lastSelectedAt = at;
  }

  next.history.push({
    at,
    request: String(result?.request ?? '').slice(0, 160),
    mode: result?.mode ?? 'unknown',
    selected: selectedIds,
    fallback: result?.fallback?.reason ?? null,
  });
  next.history = next.history.slice(-MAX_HISTORY);

  return next;
}

/**
 * 供融合排序使用的使用热度 map：skillId -> 正数。
 */
export function skillUsageScores(usage) {
  const normalized = normalizeUsage(usage);
  const scores = {};
  for (const [id, value] of Object.entries(normalized.skills)) {
    const score = value.selected + 0.2 * value.matched;
    if (score > 0) scores[id] = score;
  }
  return scores;
}

export function summarizeUsage(usage, { skills = [] } = {}) {
  const normalized = normalizeUsage(usage);
  const rows = Object.entries(normalized.skills)
    .map(([id, value]) => ({
      id,
      matched: value.matched,
      selected: value.selected,
      lastMatchedAt: value.lastMatchedAt,
      lastSelectedAt: value.lastSelectedAt,
    }))
    .sort((a, b) => b.selected - a.selected || b.matched - a.matched || a.id.localeCompare(b.id));

  return {
    routes: normalized.routes,
    fallbacks: normalized.fallbacks,
    totalSelections: rows.reduce((sum, row) => sum + row.selected, 0),
    updatedAt: normalized.updatedAt,
    skills: rows,
    unusedSkills: skills.filter((id) => !normalized.skills[id] || normalized.skills[id].selected === 0),
  };
}
