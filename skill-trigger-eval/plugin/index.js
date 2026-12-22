import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { Plugin } from '@opencode/plugin';

import { createHttpEmbedding } from './embedding.js';
import { buildRetriever } from './retrieval.js';
import { loadVectorRetrieverFromDir } from './vector-retriever.js';
import { loadCatalog, loadCatalogFromJson } from './catalog.js';
import { resolvePluginConfig } from './config.js';

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function readJson(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function messageFields(message) {
  if (!message || typeof message !== 'object') return { type: null, text: '' };
  const info = message.info && typeof message.info === 'object' ? message.info : {};
  const type = message.type ?? message.role ?? info.type ?? info.role ?? null;
  let text =
    typeof message.text === 'string'
      ? message.text
      : typeof info.text === 'string'
        ? info.text
        : null;
  if (text === null && Array.isArray(message.parts)) {
    text = message.parts.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('');
  }
  if (text === null && Array.isArray(message.content)) {
    text = message.content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('');
  }
  return { type, text: text ?? '' };
}

export function findLastUserText(messages = []) {
  if (!Array.isArray(messages)) return '';
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const fields = messageFields(messages[index]);
    if ((fields.type === 'user' || fields.type === 'human') && String(fields.text).trim()) {
      return String(fields.text).trim();
    }
  }
  return '';
}

function resolveRuntimeEmbeddingConfig(projectDir, retrievalConfig = {}) {
  const fileCfg = readJson(join(projectDir, '.skill-eval', 'embedding.json'), {});
  const rc = retrievalConfig.embedding && typeof retrievalConfig.embedding === 'object' ? retrievalConfig.embedding : {};
  const env = process.env;
  const baseUrl = fileCfg.baseUrl ?? env.EMBEDDING_BASE_URL ?? rc.baseUrl ?? 'https://opencode.ai/inference/go/openai/v1';
  const model = fileCfg.model ?? env.EMBEDDING_MODEL ?? rc.model ?? 'qwen3-embedding-8b';
  const rawDims = fileCfg.dimensions ?? env.EMBEDDING_DIMENSIONS ?? rc.dimensions ?? 1024;
  const dimensions = Number(rawDims);
  const apiKey = fileCfg.apiKey ?? env.EMBEDDING_API_KEY ?? rc.apiKey ?? '';
  return {
    baseUrl,
    model,
    dimensions: Number.isFinite(dimensions) && dimensions > 0 ? Math.trunc(dimensions) : 1024,
    apiKey,
  };
}

export function buildDescription(variant, summary) {
  const categories = summary.categories.map((item) => item.name).join('、');
  return String(variant.descriptionTemplate ?? '')
    .replaceAll('{skillCount}', String(summary.skillCount))
    .replaceAll('{categoryCount}', String(summary.categories.length))
    .replaceAll('{categories}', categories);
}

export function formatSearchResult(query, hits, summary) {
  if (!hits.length) {
    return [
      `技能检索：「${query}」（共 ${summary.skillCount} 个技能）没有找到匹配的技能。`,
      '可以换更宽泛或同义的词重试一次（最多一次）；仍无结果请直接用现有能力继续，不要反复检索。',
    ].join('\n');
  }
  const lines = [`技能检索：「${query}」（共 ${summary.skillCount} 个技能，命中 ${hits.length} 个）`];
  hits.forEach((hit, index) => {
    const title = String(hit.name ?? hit.id).replace(/\s+/g, ' ').trim();
    const description = String(hit.description ?? '').replace(/\s+/g, ' ').trim();
    lines.push(`${index + 1}. ${hit.id}`);
    lines.push(`   标题：${title}`);
    lines.push(`   描述：${description || '—'}`);
    lines.push(`   相关度：${hit.score.toFixed(2)}`);
  });
  lines.push('从上面 5 个候选里选择最合适的一个，用同一工具传 id="..." 加载正文；如果 5 个都不能完成当前请求，直接回复 none，不要强行选择，也不要加载不相关的正文。');
  return lines.join('\n');
}

export function formatSkillBlock(skill) {
  const files = Array.isArray(skill.files) ? skill.files : [];
  return [
    `<skill id="${skill.id}" name="${skill.name ?? skill.id}">`,
    String(skill.body ?? skill.description ?? '').trim(),
    '</skill>',
    `来源：本环境技能库（${skill.categoryName ?? skill.category ?? '未分类'}）`,
    files.length > 0 ? `附属文件（最多 10 个）：${files.slice(0, 10).join('、')}` : '附属文件：无',
    '需要时按技能正文的指示读取附属文件。',
  ].join('\n');
}

export default Plugin.define({
  id: 'ctxforge-skill-retrieval',
  async setup(ctx, options = {}) {
    const projectDir = ctx.location?.directory ?? process.cwd();
    const pluginOptions = options && typeof options === 'object' ? { ...(ctx.options ?? {}), ...options } : ctx.options ?? {};
    const config = resolvePluginConfig(projectDir, pluginOptions);
    const logDir = config.logDir;
    const catalog = config.catalogPath
      ? loadCatalogFromJson(config.catalogPath)
      : loadCatalog({ skillsDir: config.skillsDir });
    const catalogRetriever = buildRetriever(catalog);
    const summary = catalogRetriever.summary();
    const description = buildDescription(config, summary);
    const toolName = String(config.toolName ?? 'skills');
    const searchLimit = Number.isFinite(config.searchLimit) ? Math.trunc(config.searchLimit) : 5;
    const VECTOR_TOP_K = 5;
    const systemPolicy = typeof config.systemPolicy === 'string' && config.systemPolicy.trim() ? config.systemPolicy.trim() : null;
    const retrievalConfig = config.retrieval && typeof config.retrieval === 'object' ? config.retrieval : {};
    const backend = retrievalConfig.backend === 'vector' ? 'vector' : 'baseline';
    const configuredKinds = Array.isArray(retrievalConfig.kinds) ? retrievalConfig.kinds : ['example'];
    const vectorKinds = configuredKinds.filter((kind) => kind === 'example' || kind === 'body');
    if (vectorKinds.length === 0) throw new Error('retrieval.kinds 只能包含 example 或 body');
    let vectorRetriever = null;
    let vectorDisplayById = null;
    if (backend === 'vector') {
      const embeddingCfg = config.legacy
        ? resolveRuntimeEmbeddingConfig(projectDir, retrievalConfig)
        : { ...config.embedding, apiKey: config.embedding.apiKey ?? '' };
      const embedder = createHttpEmbedding({
        baseUrl: embeddingCfg.baseUrl,
        model: embeddingCfg.model,
        apiKey: embeddingCfg.apiKey,
        dimensions: embeddingCfg.dimensions,
        timeoutMs: Number.isFinite(Number(retrievalConfig.timeoutMs)) ? Number(retrievalConfig.timeoutMs) : Number.isFinite(Number(embeddingCfg.timeoutMs)) ? Number(embeddingCfg.timeoutMs) : 15000,
        batchSize: 1,
        maxRetries: 2,
      });
      const indexDir = config.legacy
        ? resolvePath(projectDir, retrievalConfig.indexDir ?? '.skill-eval/index')
        : config.indexDir;
      vectorRetriever = loadVectorRetrieverFromDir({
        indexDir,
        embedder,
        alpha: Number.isFinite(Number(retrievalConfig.alpha)) ? Number(retrievalConfig.alpha) : vectorKinds.includes('body') ? 0.6 : 1,
        topK: VECTOR_TOP_K,
        minScore: retrievalConfig.minScore ?? null,
        aggregation: retrievalConfig.aggregation === 'top2mean' ? 'top2mean' : 'max',
        kinds: vectorKinds,
      });
      if (Number(vectorRetriever.meta.dim) !== embeddingCfg.dimensions) {
        throw new Error(`embedding 维度配置 ${embeddingCfg.dimensions} 与向量索引维度 ${vectorRetriever.meta.dim} 不一致`);
      }
      vectorDisplayById = new Map(catalog.map((skill) => [skill.id, skill]));
      if (Number.isFinite(Number(retrievalConfig.alpha))) vectorRetriever.defaultAlpha = Number(retrievalConfig.alpha);
      vectorRetriever.defaultTopK = VECTOR_TOP_K;
    }

    mkdirSync(logDir, { recursive: true });
    const toolLog = join(logDir, 'tool-calls.jsonl');
    const contextLog = join(logDir, 'context.jsonl');
    const lastUserBySession = new Map();
    const loadedBySession = new Map();
    const contextLogged = new Set();

    const appendToolLog = (record) => {
      try {
        appendFileSync(toolLog, `${JSON.stringify(record)}\n`);
      } catch {
        // 日志失败不影响工具执行
      }
    };
    const appendContextLog = (record) => {
      try {
        appendFileSync(contextLog, `${JSON.stringify(record)}\n`);
      } catch {
        // 忽略
      }
    };

    const registration = await ctx.tool.transform((editor) => {
      editor.add({
        name: toolName,
        description,
        options: { codemode: false },
        input: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description:
                '可选。用一句自然语言描述当前任务意图和对象（如“发布 npm 包到内部 registry”），用于语义检索。与 id 互斥。',
            },
            id: {
              type: 'string',
              description:
                '可选。要加载正文的技能 ID，必须来自上一次检索返回的候选，或用户在消息里显式指定的 @id。与 query 互斥。',
            },
          },
          additionalProperties: false,
        },
        execute: async (rawInput, context = {}) => {
          const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
          const sessionID = context.sessionID ?? 'unknown';
          const base = {
            at: Date.now(),
            sessionID,
            agent: context.agent ?? null,
            messageID: context.messageID ?? null,
            toolCallID: context.id ?? null,
          };

          const queryText = typeof input.query === 'string' ? input.query.trim() : '';
          const idText = typeof input.id === 'string' ? input.id.trim() : '';
          const unknownKeys = Object.keys(input).filter((key) => key !== 'query' && key !== 'id');

          if (queryText && idText) {
            const content = '参数说明：query 和 id 只能传一个。检索请只传 query（或不传参数），加载正文请只传 id。';
            appendToolLog({ ...base, mode: 'invalid', input, unknownKeys, error: 'both_query_and_id' });
            return { content };
          }

          if (idText) {
            const skill = catalogRetriever.get(idText);
            if (!skill) {
              const content = `未找到 id 为 "${idText}" 的技能。请先用无参或 query 调用检索候选，再传返回的 id；不要猜测不存在的技能。`;
              appendToolLog({ ...base, backend, mode: 'load', input, unknownKeys, found: false, skillId: idText });
              return { content };
            }
            if (!loadedBySession.has(sessionID)) loadedBySession.set(sessionID, new Set());
            loadedBySession.get(sessionID).add(skill.id);
            appendToolLog({
              ...base,
              backend,
              mode: 'load',
              input,
              unknownKeys,
              found: true,
              skillId: skill.id,
              tokens: Math.ceil(String(skill.body ?? '').length / 2),
            });
            return { content: formatSkillBlock(skill) };
          }

          const mode = queryText ? 'search_query' : 'search_default';
          const derivedQuery = queryText || lastUserBySession.get(sessionID) || '';
          if (!derivedQuery) {
            const content = '无法从当前对话中获取检索意图。请传入 query 描述你的任务意图后再检索。';
            appendToolLog({ ...base, backend, mode, input, unknownKeys, query: '', error: 'empty_query', resultIds: [], resultCount: 0 });
            return { content };
          }

          let hits = [];
          let vectorResult = null;
          if (backend === 'vector') {
            try {
              vectorResult = await vectorRetriever.search(derivedQuery, { topK: VECTOR_TOP_K });
              hits = (vectorResult.hits ?? []).map((hit) => {
                const display = vectorDisplayById?.get(hit.id);
                return {
                  ...hit,
                  name: display?.name ?? hit.id,
                  description: display?.description ?? '',
                };
              });
            } catch (error) {
              appendToolLog({
                ...base,
                backend,
                mode,
                input,
                unknownKeys,
                query: derivedQuery,
                error: 'embedding_failed',
                errorMessage: String(error?.message ?? error).slice(0, 240),
                resultIds: [],
                resultCount: 0,
                kinds: vectorKinds,
              });
              return {
                content: '技能检索服务暂时不可用（embedding 调用失败或超时），请基于现有能力继续，不要反复重试检索。',
              };
            }
          } else {
            hits = catalogRetriever.search(derivedQuery, { limit: searchLimit });
          }

          const topHit = hits[0] ?? null;
          const roundComponent = (value) => (typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(4)) : null);
          appendToolLog({
            ...base,
            backend,
            mode,
            input,
            unknownKeys,
            query: derivedQuery,
            resultIds: hits.map((hit) => hit.id),
            resultCount: hits.length,
            ...(backend === 'vector' ? { kinds: vectorKinds } : {}),
            topScore: topHit ? Number(topHit.score.toFixed(3)) : null,
            topComponents: topHit?.components
              ? { example: roundComponent(topHit.components.example), body: roundComponent(topHit.components.body) }
              : null,
            matchedExample: topHit?.matchedExample ?? null,
            matchedBody: topHit?.matchedBody ?? null,
            belowFloor: vectorResult?.belowFloor ?? null,
            embeddingMs: vectorResult?.timing?.embeddingMs ?? null,
            similarityMs: vectorResult?.timing?.similarityMs ?? null,
          });
          return { content: formatSearchResult(derivedQuery, hits, summary) };
        },
      });
    });

    await ctx.session.hook('context', async (event = {}) => {
      try {
        const sessionID = event.sessionID ?? 'unknown';
        const messages = Array.isArray(event.messages) ? event.messages : [];
        const lastUserText = findLastUserText(messages);
        if (lastUserText) lastUserBySession.set(sessionID, lastUserText);

        if (systemPolicy && Array.isArray(event.system)) {
          const exists = event.system.some((part) => {
            const text = typeof part === 'string' ? part : part?.text;
            return text === systemPolicy;
          });
          if (!exists) event.system.push({ type: 'text', text: systemPolicy });
        }

        if (!contextLogged.has(sessionID)) {
          contextLogged.add(sessionID);
          const toolNames = Object.keys(event.tools ?? {});
          const systemText = (Array.isArray(event.system) ? event.system : [])
            .map((part) => (typeof part === 'string' ? part : part?.text ?? ''))
            .join('\n');
          const availableSkillIds = [...systemText.matchAll(/<skill>\s*<id>\s*([^<\s]+)\s*<\/id>/g)].map((match) => match[1]);
          appendContextLog({
            at: Date.now(),
            sessionID,
            hasSkillsTool: toolNames.includes(toolName),
            hasNativeSkillTool: toolNames.includes('skill'),
            systemPolicyInjected: Boolean(systemPolicy) && systemText.includes(systemPolicy),
            availableSkillsEntries: availableSkillIds.length,
            availableSkillIds,
            toolCount: toolNames.length,
            toolDescriptionLength: String(event.tools?.[toolName]?.description ?? '').length,
            lastUserText: lastUserText.slice(0, 60),
          });
        }
      } catch {
        // hook 失败不影响请求
      }
    });

    return async () => {
      try {
        await registration.dispose();
      } catch {
        // 忽略卸载错误
      }
    };
  },
});
