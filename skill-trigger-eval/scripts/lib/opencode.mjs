// 离线脚本共用的 OpenCode CLI / 凭证 / Embedding 与 Chat 配置解析。
// 注意：凭证只保存在进程内存或临时运行目录的受限文件里，不写入仓库、不打印。
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const OPENCODE_DEFAULT_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';

function isExecutable(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function resolveOpencodeCli() {
  if (process.env.OPENCODE_CLI && isExecutable(process.env.OPENCODE_CLI)) return process.env.OPENCODE_CLI;
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if (!dir) continue;
    const candidate = join(dir, 'opencode');
    if (isExecutable(candidate)) return candidate;
  }
  const cliRoot = join(homedir(), 'Library', 'Application Support', 'rune-opencode.stable', 'cli');
  if (existsSync(cliRoot)) {
    const versions = readdirSync(cliRoot).sort().reverse();
    for (const version of versions) {
      const candidate = join(cliRoot, version, 'opencode-cli');
      if (isExecutable(candidate)) return candidate;
    }
  }
  throw new Error(`找不到 OpenCode CLI；请通过 OPENCODE_CLI 环境变量指定，或确认 ${cliRoot} 下存在 opencode-cli`);
}

let cachedOpencodeToken = null;

export function getOpencodeAccessToken({ force = false } = {}) {
  if (!force && cachedOpencodeToken) return cachedOpencodeToken;
  const cli = resolveOpencodeCli();
  const raw = execFileSync(cli, ['auth', 'export'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const parsed = JSON.parse(raw);
  const list = Array.isArray(parsed) ? parsed : Object.values(parsed ?? {});
  const cred = list.find((item) => item && item.active !== false && item.integrationID === 'opencode') ?? list[0];
  const token = cred?.value?.access;
  if (!token) {
    throw new Error('找不到 OpenCode 访问凭证；请先登录 OpenCode，或通过 EMBEDDING_API_KEY / LLM_API_KEY 提供 API Key');
  }
  cachedOpencodeToken = token;
  return token;
}

export function resolveEmbeddingConfig(overrides = {}) {
  const env = process.env;
  const baseUrl = env.EMBEDDING_BASE_URL || overrides.baseUrl || OPENCODE_DEFAULT_BASE_URL;
  const model = env.EMBEDDING_MODEL || overrides.model || 'qwen3-embedding-8b';
  const dimensions = Number(env.EMBEDDING_DIMENSIONS || overrides.dimensions || 1024);
  const batchSize = Number(env.EMBEDDING_BATCH_SIZE || overrides.batchSize || 32);
  const timeoutMs = Number(env.EMBEDDING_TIMEOUT_MS || overrides.timeoutMs || 60000);
  let apiKey = env.EMBEDDING_API_KEY || overrides.apiKey || '';
  if (!apiKey) {
    if (env.OPENCODE_ACCESS_TOKEN) apiKey = env.OPENCODE_ACCESS_TOKEN;
    else if (baseUrl.includes('opencode.ai')) apiKey = getOpencodeAccessToken();
  }
  return {
    baseUrl,
    model,
    dimensions: Number.isFinite(dimensions) && dimensions > 0 ? Math.trunc(dimensions) : 1024,
    apiKey,
    batchSize: Number.isFinite(batchSize) && batchSize > 0 ? Math.trunc(batchSize) : 32,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.trunc(timeoutMs) : 60000,
  };
}

export function resolveChatConfig(overrides = {}) {
  const env = process.env;
  const baseUrl = env.LLM_BASE_URL || overrides.baseUrl || OPENCODE_DEFAULT_BASE_URL;
  const transport = String(env.LLM_TRANSPORT || overrides.transport || 'http').toLowerCase() === 'cli' ? 'cli' : 'http';
  const defaultModel = transport === 'cli' ? 'opencode/deepseek-v4.1-flash-free' : 'deepseek-v4.1-flash-fast';
  const model = env.LLM_MODEL || overrides.model || defaultModel;
  let apiKey = env.LLM_API_KEY || overrides.apiKey || '';
  if (!apiKey && transport === 'http') {
    if (env.OPENCODE_ACCESS_TOKEN) apiKey = env.OPENCODE_ACCESS_TOKEN;
    else if (baseUrl.includes('opencode.ai')) apiKey = getOpencodeAccessToken();
  }
  return { baseUrl, model, apiKey, transport };
}

// 通过 `opencode run --format json` 调用 OpenCode 已有模型通道（CLI transport）。
// 用于直连推理 API 限流/未开通时的自动补齐；不读取或输出任何凭证。
export function callChatCompletionViaCli({
  messages,
  model,
  cliPath = null,
  timeoutMs = 180000,
  maxRetries = 2,
  retryBaseDelayMs = 1500,
  cwd = null,
} = {}) {
  if (!model) throw new Error('CLI chat transport 需要 model（provider/model）');
  const cli = cliPath || resolveOpencodeCli();
  const prompt = (Array.isArray(messages) ? messages : [])
    .map((message) => {
      let content = message?.content ?? '';
      if (Array.isArray(content)) {
        content = content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('');
      }
      return String(content);
    })
    .filter((text) => text.trim())
    .join('\n\n');
  if (!prompt) throw new Error('CLI chat transport 需要非空 messages');
  const workDir = cwd ?? mkdtempSync(join(tmpdir(), 'oc-llm-'));
  const ownWorkDir = cwd === null;
  const env = { ...process.env };
  delete env.OPENCODE_SESSION_ID;
  return new Promise((resolvePromise, rejectPromise) => {
    let attempt = 0;
    let lastError = null;
    const runOnce = () => {
      attempt += 1;
      const child = spawn(cli, ['run', '--archived', '--format', 'json', '-m', model, prompt], {
        cwd: workDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // 忽略
        }
      }, timeoutMs);
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8');
      });
      const finish = (error) => {
        clearTimeout(timer);
        if (!error) return;
        lastError = error;
        if (attempt >= Math.max(1, maxRetries)) {
          if (ownWorkDir) rmSync(workDir, { recursive: true, force: true });
          rejectPromise(lastError);
          return;
        }
        setTimeout(runOnce, retryBaseDelayMs * attempt);
      };
      child.on('error', (error) => finish(new Error(`CLI chat 启动失败: ${error?.message ?? error}`)));
      child.on('close', (code) => {
        if (timedOut) {
          finish(new Error(`CLI chat 超时（${timeoutMs}ms，model=${model}）`));
          return;
        }
        if (code !== 0) {
          const clean = stderr.replace(/\u001b\[[0-9;]*m/g, '').trim();
          finish(new Error(`CLI chat 失败 exit=${code} model=${model}: ${clean.slice(-300)}`));
          return;
        }
        const texts = [];
        const usage = { prompt_tokens: 0, completion_tokens: 0 };
        for (const line of stdout.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('{')) continue;
          try {
            const event = JSON.parse(trimmed);
            if (event.type === 'text' && typeof event.part?.text === 'string') texts.push(event.part.text);
            if (event.type === 'step_finish') {
              const tokens = event.part?.tokens ?? {};
              usage.prompt_tokens += Number(tokens.input ?? 0);
              usage.completion_tokens += Number(tokens.output ?? 0);
            }
          } catch {
            // 忽略非 JSON 行
          }
        }
        const text = texts.join('\n').trim();
        if (!text) {
          finish(new Error(`CLI chat 响应缺少文本 content（model=${model}）`));
          return;
        }
        clearTimeout(timer);
        if (ownWorkDir) rmSync(workDir, { recursive: true, force: true });
        resolvePromise({ text, usage, model, transport: 'cli', finishReason: 'stop' });
      });
    };
    runOnce();
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function callChatCompletion({
  messages,
  model,
  baseUrl,
  apiKey,
  temperature = 0.4,
  maxTokens = 1200,
  timeoutMs = 60000,
  maxRetries = 3,
  retryBaseDelayMs = 800,
  responseFormat = null,
  sessionId = 'skill-trigger-eval',
  fetchImpl = globalThis.fetch,
  transport = null,
  cliPath = null,
} = {}) {
  if (transport === 'cli') {
    return callChatCompletionViaCli({ messages, model, timeoutMs, maxRetries, cliPath });
  }
  if (!baseUrl) throw new Error('callChatCompletion 需要 baseUrl');
  if (!model) throw new Error('callChatCompletion 需要 model');
  const endpoint = `${String(baseUrl).replace(/\/+$/, '')}/chat/completions`;
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'skill-trigger-eval/0.1',
    'x-opencode-session': String(sessionId),
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  let lastError = null;
  for (let attempt = 1; attempt <= Math.max(1, maxRetries); attempt += 1) {
    if (attempt > 1) await sleep(retryBaseDelayMs * (attempt - 1) ** 2);
    try {
      const body = { model, messages, max_tokens: maxTokens };
      if (Number.isFinite(temperature)) body.temperature = temperature;
      if (responseFormat) body.response_format = responseFormat;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      let text;
      try {
        response = await fetchImpl(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
        text = await response.text();
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        const message = `chat completion 失败 HTTP ${response.status}: ${text.slice(0, 300)}`;
        if ((response.status === 408 || response.status === 409 || response.status === 425 || response.status === 429 || response.status >= 500) && attempt < maxRetries) {
          lastError = new Error(message);
          continue;
        }
        throw new Error(message);
      }
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new Error(`chat completion 响应不是 JSON: ${text.slice(0, 200)}`);
      }
      const msg = payload.choices?.[0]?.message;
      let content = msg?.content;
      if (Array.isArray(content)) {
        content = content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('');
      }
      if (typeof content !== 'string') throw new Error('chat completion 响应缺少文本 content');
      return { text: content, usage: payload.usage ?? null, model: payload.model ?? model, finishReason: payload.choices?.[0]?.finish_reason ?? null };
    } catch (error) {
      lastError = error;
      const message = String(error?.message ?? error);
      const retryable = error?.name === 'AbortError' || /fetch failed|network|ECONN|ETIMEDOUT|socket/i.test(message) || /HTTP (408|409|425|429|5\d\d)/.test(message);
      if (attempt >= maxRetries || !retryable) throw error;
    }
  }
  throw lastError ?? new Error('chat completion 失败');
}

export function extractJsonValue(text, expectedType = 'any') {
  const raw = String(text ?? '').trim();
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const candidates = [cleaned];
  const firstBracket = cleaned.search(/[[{]/);
  const lastBracket = Math.max(cleaned.lastIndexOf(']'), cleaned.lastIndexOf('}'));
  if (firstBracket !== -1 && lastBracket > firstBracket) candidates.push(cleaned.slice(firstBracket, lastBracket + 1));
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (expectedType === 'array' && !Array.isArray(value)) continue;
      if (expectedType === 'object' && (value === null || typeof value !== 'object' || Array.isArray(value))) continue;
      return value;
    } catch {
      // 尝试下一个候选
    }
  }
  throw new Error(`无法从模型输出中解析 JSON（期望 ${expectedType}）: ${raw.slice(0, 200)}`);
}
