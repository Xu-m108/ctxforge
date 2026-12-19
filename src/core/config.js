import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ROUTING = {
  topK: 3,
  threshold: 0.25,
  margin: 0.08,
  highConfidence: 0.6,
  relativeThreshold: 0.85,
  maxCandidates: 8,
  maxTokens: 12000,
  scenarioThreshold: 0.15,
  flowThreshold: 0.6,
  fusion: 'weighted',
  rrfK: 60,
  vectorThreshold: 0.2,
  weights: {
    scenario: 0.35,
    keyword: 0.45,
    vector: 0.1,
    usage: 0.1,
  },
  fallback: {
    enabled: true,
    candidates: 3,
    searchLimit: 5,
  },
};

export const DEFAULT_CONFIG = {
  version: 1,
  skills: [],
  scenarios: {},
  flows: {},
  routing: DEFAULT_ROUTING,
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function asNumber(value, fallback) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

function normalizeSkill(raw, index) {
  if (!isPlainObject(raw)) {
    throw new Error(`skills[${index}] 必须是对象`);
  }

  const id = String(raw.id ?? '').trim();
  if (!id) throw new Error(`skills[${index}] 缺少 id`);

  return {
    id,
    name: String(raw.name ?? id),
    description: String(raw.description ?? ''),
    triggers: asArray(raw.triggers),
    antiTriggers: asArray(raw.antiTriggers ?? raw.anti_triggers),
    scenarios: isPlainObject(raw.scenarios) ? { ...raw.scenarios } : {},
    tags: asArray(raw.tags),
    phase: raw.phase ? String(raw.phase) : undefined,
    path: raw.path ? String(raw.path) : undefined,
    tokens: Math.max(0, asNumber(raw.tokens, 0)),
    descriptionTokens: Math.max(0, asNumber(raw.descriptionTokens, 0)),
    autoinvoke: raw.autoinvoke !== false,
    body: raw.body,
  };
}

function normalizeScenario(raw, id) {
  if (!isPlainObject(raw)) {
    throw new Error(`scenarios.${id} 必须是对象`);
  }

  return {
    id,
    name: String(raw.name ?? id),
    description: String(raw.description ?? ''),
    keywords: asArray(raw.keywords),
    fileGlobs: asArray(raw.fileGlobs ?? raw.file_globs),
    projectSignals: isPlainObject(raw.projectSignals ?? raw.project_signals)
      ? { ...(raw.projectSignals ?? raw.project_signals) }
      : {},
    skillWeights: isPlainObject(raw.skillWeights ?? raw.skill_weights)
      ? { ...(raw.skillWeights ?? raw.skill_weights) }
      : {},
    phase: raw.phase ? String(raw.phase) : undefined,
    budget: raw.budget === undefined ? undefined : asNumber(raw.budget, undefined),
  };
}

function normalizeFlow(raw, id) {
  if (!isPlainObject(raw)) {
    throw new Error(`flows.${id} 必须是对象`);
  }

  const steps = asArray(raw.steps).map((step, index) => {
    if (!isPlainObject(step) || !step.skill) {
      throw new Error(`flows.${id}.steps[${index}] 缺少 skill`);
    }
    return {
      skill: String(step.skill),
      phase: step.phase ? String(step.phase) : undefined,
      required: step.required !== false,
      optional: step.optional === true,
      when: step.when ? String(step.when) : undefined,
    };
  });

  return {
    id,
    name: String(raw.name ?? id),
    description: String(raw.description ?? ''),
    triggers: asArray(raw.triggers),
    steps,
  };
}

export function normalizeConfig(raw = {}) {
  if (!isPlainObject(raw)) throw new Error('配置必须是对象');

  const skills = asArray(raw.skills).map(normalizeSkill);
  const scenarios = {};
  for (const [id, scenario] of Object.entries(raw.scenarios ?? {})) {
    scenarios[id] = normalizeScenario(scenario, id);
  }

  const flows = {};
  for (const [id, flow] of Object.entries(raw.flows ?? {})) {
    flows[id] = normalizeFlow(flow, id);
  }

  const routing = {
    ...DEFAULT_ROUTING,
    ...(isPlainObject(raw.routing) ? raw.routing : {}),
    weights: {
      ...DEFAULT_ROUTING.weights,
      ...(isPlainObject(raw.routing?.weights) ? raw.routing.weights : {}),
    },
    fallback: {
      ...DEFAULT_ROUTING.fallback,
      ...(isPlainObject(raw.routing?.fallback) ? raw.routing.fallback : {}),
    },
  };

  return {
    version: asNumber(raw.version, 1),
    skills,
    scenarios,
    flows,
    routing,
  };
}

export function validateConfig(config) {
  const errors = [];
  const warnings = [];
  const skillIds = new Set();

  for (const skill of config.skills) {
    if (skillIds.has(skill.id)) errors.push(`技能 ID 重复: ${skill.id}`);
    skillIds.add(skill.id);
    if (skill.triggers.length === 0) warnings.push(`技能 ${skill.id} 没有配置 triggers，召回会退化到名称/描述`);
    if (Object.keys(skill.scenarios).length === 0) warnings.push(`技能 ${skill.id} 没有绑定任何场景`);
    if (skill.tokens === 0) warnings.push(`技能 ${skill.id} 没有 token 估算，预算控制可能不准`);
    if (skill.descriptionTokens > 120) warnings.push(`技能 ${skill.id} 的描述较长（约 ${skill.descriptionTokens} tokens），建议改成触发条件`);
  }

  for (const [flowId, flow] of Object.entries(config.flows)) {
    for (const step of flow.steps) {
      if (!skillIds.has(step.skill)) {
        errors.push(`流程 ${flowId} 引用了不存在的技能: ${step.skill}`);
      }
    }
  }

  for (const [scenarioId, scenario] of Object.entries(config.scenarios)) {
    for (const skillId of Object.keys(scenario.skillWeights)) {
      if (!skillIds.has(skillId)) {
        warnings.push(`场景 ${scenarioId} 的 skillWeights 引用了不存在的技能: ${skillId}`);
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function stripJsonComments(source) {
  let output = '';
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];

    if (inLineComment) {
      if (char === '\n') {
        inLineComment = false;
        output += char;
      }
      continue;
    }

    if (inBlockComment) {
      if (char === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }

    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }

    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }

    if (char === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }

    if (char === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }

    output += char;
  }

  return output;
}

export function parseConfigText(source) {
  const withoutComments = stripJsonComments(source)
    .replace(/,\s*([}\]])/g, '$1')
    .trim();
  return JSON.parse(withoutComments);
}

export async function loadConfig(filePath) {
  const absolutePath = filePath instanceof URL ? fileURLToPath(filePath) : resolve(filePath);
  const source = await readFile(absolutePath, 'utf8');
  const config = normalizeConfig(parseConfigText(source));
  const validation = validateConfig(config);
  if (!validation.valid) {
    const error = new Error(`配置校验失败:\n- ${validation.errors.join('\n- ')}`);
    error.validation = validation;
    throw error;
  }
  config.configPath = absolutePath;
  config.warnings = validation.warnings;
  return config;
}
