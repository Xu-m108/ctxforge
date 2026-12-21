// 正式插件配置：项目配置 + OpenCode 插件 options + 环境变量。
// 评测模式仍通过 .skill-eval/variant.json 兼容，不影响现有 40 条回归。
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { DEFAULT_DESCRIPTION_TEMPLATE } from './defaults.js';

const CONFIG_FILES = ['ctxforge.plugin.json', '.ctxforge/plugin.json'];

function readJson(file) {
  try {
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readProjectConfig(projectDir) {
  let config = {};
  for (const name of CONFIG_FILES) {
    const value = readJson(join(projectDir, name));
    if (value && typeof value === 'object') config = { ...config, ...value };
  }
  return config;
}

function pickEmbedding(projectDir, fileConfig, options, env) {
  const file = fileConfig.embedding && typeof fileConfig.embedding === 'object' ? fileConfig.embedding : {};
  const opt = options.embedding && typeof options.embedding === 'object' ? options.embedding : {};
  return {
    baseUrl: env.EMBEDDING_BASE_URL || opt.baseUrl || file.baseUrl || 'http://127.0.0.1:8766/v1',
    model: env.EMBEDDING_MODEL || opt.model || file.model || 'Qwen3-Embedding-0.6B',
    dimensions: Number(env.EMBEDDING_DIMENSIONS || opt.dimensions || file.dimensions || 1024),
    apiKey: env.EMBEDDING_API_KEY || opt.apiKey || file.apiKey || '',
    timeoutMs: Number(env.EMBEDDING_TIMEOUT_MS || opt.timeoutMs || file.timeoutMs || 15000),
  };
}

export function resolvePluginConfig(projectDir, options = {}) {
  const legacyVariant = readJson(join(projectDir, '.skill-eval', 'variant.json'));
  if (legacyVariant && typeof legacyVariant === 'object') {
    return {
      legacy: true,
      toolName: String(legacyVariant.toolName ?? 'skills'),
      searchLimit: Number.isFinite(legacyVariant.searchLimit) ? Math.trunc(legacyVariant.searchLimit) : 5,
      systemPolicy: typeof legacyVariant.systemPolicy === 'string' ? legacyVariant.systemPolicy : null,
      descriptionTemplate: String(legacyVariant.descriptionTemplate ?? DEFAULT_DESCRIPTION_TEMPLATE),
      retrieval: legacyVariant.retrieval ?? {},
      catalogPath: join(projectDir, '.skill-eval', 'catalog.json'),
      indexDir: join(projectDir, '.skill-eval', 'index'),
      logDir: join(projectDir, '.skill-eval'),
      embeddingFile: join(projectDir, '.skill-eval', 'embedding.json'),
    };
  }

  const fileConfig = readProjectConfig(projectDir);
  const env = process.env;
  const retrieval = {
    ...(fileConfig.retrieval && typeof fileConfig.retrieval === 'object' ? fileConfig.retrieval : {}),
    ...(options.retrieval && typeof options.retrieval === 'object' ? options.retrieval : {}),
  };
  const embedding = pickEmbedding(projectDir, fileConfig, options, env);
  return {
    legacy: false,
    toolName: String(options.toolName ?? fileConfig.toolName ?? 'skills'),
    searchLimit: 5,
    systemPolicy: typeof options.systemPolicy === 'string' ? options.systemPolicy : fileConfig.systemPolicy ?? null,
    descriptionTemplate: String(options.descriptionTemplate ?? fileConfig.descriptionTemplate ?? DEFAULT_DESCRIPTION_TEMPLATE),
    retrieval: {
      backend: 'vector',
      kinds: ['example'],
      alpha: 1,
      topK: 5,
      minScore: options.minScore ?? fileConfig.minScore ?? 0.6278,
      aggregation: 'max',
    },
    skillsDir: resolve(projectDir, options.skillsDir ?? fileConfig.skillsDir ?? retrieval.skillsDir ?? 'skills'),
    catalogPath: (options.catalogPath ?? fileConfig.catalogPath)
      ? resolve(projectDir, options.catalogPath ?? fileConfig.catalogPath)
      : null,
    indexDir: resolve(projectDir, options.indexDir ?? fileConfig.indexDir ?? retrieval.indexDir ?? '.ctxforge/index'),
    logDir: resolve(projectDir, options.logDir ?? fileConfig.logDir ?? '.ctxforge'),
    embedding,
  };
}
