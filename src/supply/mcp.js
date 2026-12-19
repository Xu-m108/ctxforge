import { spawn } from 'node:child_process';

import { estimateTokens } from '../core/tokens.js';

export const MCP_PROTOCOL_VERSION = '2025-06-18';
const CLIENT_INFO = { name: 'ctxforge', version: '0.1.0' };
const DEFAULT_TIMEOUT = 5000;

export function normalizeMcpServer(name, raw = {}) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const explicitType = typeof value.type === 'string' ? value.type.toLowerCase() : null;
  const type = explicitType ?? (value.url ? 'remote' : 'local');

  let command = [];
  if (Array.isArray(value.command)) {
    command = value.command.map(String);
  } else if (typeof value.command === 'string' && value.command.trim()) {
    command = [value.command, ...(Array.isArray(value.args) ? value.args.map(String) : [])];
  }

  const environment = {
    ...(value.environment && typeof value.environment === 'object' ? value.environment : {}),
    ...(value.env && typeof value.env === 'object' ? value.env : {}),
  };

  return {
    name,
    type,
    enabled: value.enabled !== false,
    url: typeof value.url === 'string' ? value.url : undefined,
    headers: value.headers && typeof value.headers === 'object' ? value.headers : {},
    command,
    environment,
  };
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function createStdioTransport(command, environment) {
  const [cmd, ...args] = command;
  const child = spawn(cmd, args, {
    env: { ...process.env, ...environment },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let buffer = '';
  let stderr = '';
  let exited = false;
  let exitInfo = '';
  let nextId = 1;
  const pending = new Map();

  function failAll(error) {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  }

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newlineIndex;
    while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (!line) continue;

      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }

      if (message && message.id != null && pending.has(message.id)) {
        const entry = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) {
          entry.reject(new Error(message.error.message ?? JSON.stringify(message.error)));
        } else {
          entry.resolve(message.result);
        }
      }
    }
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    if (stderr.length < 500) stderr += chunk;
  });

  child.on('error', (error) => {
    exited = true;
    failAll(error);
  });

  child.on('exit', (code, signal) => {
    exited = true;
    exitInfo = `code=${code}, signal=${signal}`;
    const detail = stderr.trim() ? `: ${stderr.trim().slice(0, 200)}` : '';
    failAll(new Error(`MCP 进程已退出 (${exitInfo})${detail}`));
  });

  return {
    request(method, params) {
      if (exited) return Promise.reject(new Error(`MCP 进程已退出 (${exitInfo})`));
      const id = nextId;
      nextId += 1;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        const payload = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
        child.stdin.write(payload, (error) => {
          if (error) {
            pending.delete(id);
            reject(error);
          }
        });
      });
    },
    notify(method, params) {
      if (exited) return;
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
      } catch {
        // 通知失败不影响主流程
      }
    },
    close() {
      pending.clear();
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 300);
      timer.unref?.();
    },
  };
}

function parseSseResponse(text, expectedId) {
  const messages = [];
  let dataLines = [];

  function flush() {
    if (dataLines.length === 0) return;
    const raw = dataLines.join('\n').trim();
    dataLines = [];
    if (!raw) return;
    try {
      messages.push(JSON.parse(raw));
    } catch {
      // 忽略无法解析的事件
    }
  }

  for (const line of text.split(/\r?\n/)) {
    if (line === '') {
      flush();
      continue;
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''));
    }
  }
  flush();

  return (
    messages.find((message) => message && message.id === expectedId) ??
    messages.find((message) => message && (message.result !== undefined || message.error)) ??
    messages[0] ??
    null
  );
}

async function rpcHttp({ url, headers, sessionId, id, method, params, notification, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    const body = notification
      ? { jsonrpc: '2.0', method, params }
      : { jsonrpc: '2.0', id, method, params };

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
        'mcp-protocol-version': MCP_PROTOCOL_VERSION,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const nextSessionId = response.headers.get('mcp-session-id') ?? sessionId;
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
    }

    if (notification) {
      await response.text().catch(() => '');
      return { result: null, sessionId: nextSessionId };
    }

    const contentType = response.headers.get('content-type') ?? '';
    const text = await response.text();
    let message;
    if (contentType.includes('text/event-stream')) {
      message = parseSseResponse(text, id);
    } else {
      try {
        message = JSON.parse(text);
      } catch {
        throw new Error('MCP 响应不是合法 JSON');
      }
    }

    if (!message) throw new Error('MCP 响应为空');
    if (message.error) {
      throw new Error(message.error.message ?? JSON.stringify(message.error));
    }
    return { result: message.result, sessionId: nextSessionId };
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error(`${method} 超时`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function listAllTools(request, timeoutMs) {
  const tools = [];
  let cursor;

  for (let page = 0; page < 10; page += 1) {
    const result = await withTimeout(
      request('tools/list', cursor ? { cursor } : {}),
      timeoutMs,
      'tools/list 超时',
    );
    if (Array.isArray(result?.tools)) tools.push(...result.tools);
    cursor = result?.nextCursor;
    if (!cursor) break;
  }

  return tools;
}

async function probeStdio(server, timeoutMs) {
  if (server.command.length === 0) throw new Error('缺少 command 配置');
  const transport = createStdioTransport(server.command, server.environment);

  try {
    const init = await withTimeout(
      transport.request('initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      }),
      timeoutMs,
      'initialize 超时',
    );
    transport.notify('notifications/initialized', {});
    const tools = await listAllTools(transport.request, timeoutMs);
    return { serverInfo: init?.serverInfo ?? null, tools };
  } finally {
    transport.close();
  }
}

async function probeHttp(server, timeoutMs) {
  if (!server.url) throw new Error('缺少 url 配置');
  let nextId = 1;
  let sessionId;

  const call = async (method, params) => {
    const id = nextId;
    nextId += 1;
    const response = await rpcHttp({
      url: server.url,
      headers: server.headers,
      sessionId,
      id,
      method,
      params,
      timeoutMs,
    });
    sessionId = response.sessionId;
    return response.result;
  };

  const init = await call('initialize', {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: CLIENT_INFO,
  });
  await rpcHttp({
    url: server.url,
    headers: server.headers,
    sessionId,
    method: 'notifications/initialized',
    params: {},
    notification: true,
    timeoutMs,
  });

  const tools = await listAllTools(call, timeoutMs);
  return { serverInfo: init?.serverInfo ?? null, tools };
}

export async function probeMcpServer(name, rawConfig, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT;
  const server = normalizeMcpServer(name, rawConfig);
  const startedAt = Date.now();

  if (!server.enabled && !options.includeDisabled) {
    return {
      name,
      type: server.type,
      status: 'skipped',
      enabled: false,
      toolCount: 0,
      schemaTokens: 0,
      tools: [],
      serverInfo: null,
      error: null,
      durationMs: 0,
    };
  }

  try {
    const { serverInfo, tools } =
      server.type === 'remote'
        ? await probeHttp(server, timeoutMs)
        : await probeStdio(server, timeoutMs);

    const toolRows = tools
      .filter((tool) => tool && typeof tool === 'object')
      .map((tool) => ({
        name: String(tool.name ?? 'unnamed'),
        tokens: estimateTokens(JSON.stringify(tool)),
      }));

    return {
      name,
      type: server.type,
      status: 'ok',
      enabled: server.enabled,
      toolCount: toolRows.length,
      schemaTokens: toolRows.reduce((sum, tool) => sum + tool.tokens, 0),
      tools: toolRows,
      serverInfo: serverInfo ?? null,
      error: null,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      name,
      type: server.type,
      status: 'error',
      enabled: server.enabled,
      toolCount: 0,
      schemaTokens: 0,
      tools: [],
      serverInfo: null,
      error: error?.message ?? String(error),
      durationMs: Date.now() - startedAt,
    };
  }
}

export async function probeMcpServers(servers = {}, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT;
  const entries = Object.entries(servers ?? {});
  return Promise.all(
    entries.map(([name, config]) =>
      probeMcpServer(name, config, { ...options, timeoutMs }),
    ),
  );
}

export function formatMcpProbe(result) {
  if (result.status === 'ok') {
    return `${result.name} (${result.type}): ${result.toolCount} tools, ~${result.schemaTokens} tokens (${result.durationMs}ms)`;
  }
  if (result.status === 'skipped') {
    return `${result.name} (${result.type}): 已禁用 (enabled:false)`;
  }
  return `${result.name} (${result.type}): 连接失败 - ${result.error}`;
}
