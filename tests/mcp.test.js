import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

import {
  formatMcpProbe,
  normalizeMcpServer,
  probeMcpServer,
  probeMcpServers,
} from '../src/supply/mcp.js';

const fakeServerPath = fileURLToPath(new URL('./fixtures/fake-mcp-server.mjs', import.meta.url));

test('normalizeMcpServer 兼容 local/remote 与旧 command 格式', () => {
  const local = normalizeMcpServer('docs', {
    type: 'local',
    command: ['npx', '-y', 'docs-mcp'],
    environment: { TOKEN: 'x' },
  });
  assert.equal(local.type, 'local');
  assert.deepEqual(local.command, ['npx', '-y', 'docs-mcp']);
  assert.equal(local.environment.TOKEN, 'x');

  const legacy = normalizeMcpServer('legacy', { command: 'node', args: ['server.js'], env: { A: '1' } });
  assert.deepEqual(legacy.command, ['node', 'server.js']);
  assert.equal(legacy.environment.A, '1');

  const remote = normalizeMcpServer('api', { type: 'remote', url: 'https://example.com/mcp' });
  assert.equal(remote.type, 'remote');
  assert.equal(remote.url, 'https://example.com/mcp');
  assert.equal(remote.enabled, true);
});

test('probeMcpServer 通过 stdio 统计工具数量与 schema token', async () => {
  const result = await probeMcpServer(
    'fake',
    { type: 'local', command: [process.execPath, fakeServerPath] },
    { timeoutMs: 3000 },
  );
  assert.equal(result.status, 'ok');
  assert.equal(result.toolCount, 2);
  assert.ok(result.schemaTokens > 0);
  assert.deepEqual(result.tools.map((tool) => tool.name).sort(), ['add', 'echo']);
  assert.ok(result.tools.every((tool) => tool.tokens > 0));
  assert.match(formatMcpProbe(result), /2 tools/);
});

test('probeMcpServer 通过 streamable HTTP 探测远程服务', async () => {
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const message = JSON.parse(body);
      if (message.id == null) {
        res.writeHead(202).end();
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.setHeader('mcp-session-id', 'test-session');
      let result = {};
      if (message.method === 'initialize') {
        result = {
          protocolVersion: '2025-06-18',
          serverInfo: { name: 'http-fake' },
          capabilities: { tools: {} },
        };
      } else if (message.method === 'tools/list') {
        result = {
          tools: [
            {
              name: 'lookup',
              description: 'Lookup docs',
              inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
            },
          ],
        };
      }
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const result = await probeMcpServer(
      'remote-fake',
      { type: 'remote', url: `http://127.0.0.1:${port}/mcp` },
      { timeoutMs: 3000 },
    );
    assert.equal(result.status, 'ok');
    assert.equal(result.toolCount, 1);
    assert.equal(result.tools[0].name, 'lookup');
    assert.ok(result.schemaTokens > 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('探测失败与禁用 server 不抛异常', async () => {
  const missing = await probeMcpServer(
    'missing',
    { type: 'local', command: [process.execPath, '/nonexistent/mcp-server.js'] },
    { timeoutMs: 2000 },
  );
  assert.equal(missing.status, 'error');
  assert.ok(missing.error);

  const disabled = await probeMcpServer('off', {
    type: 'local',
    command: ['whatever'],
    enabled: false,
  });
  assert.equal(disabled.status, 'skipped');
  assert.equal(disabled.toolCount, 0);

  const results = await probeMcpServers(
    {
      disabled: { type: 'local', command: ['x'], enabled: false },
      fake: { type: 'local', command: [process.execPath, fakeServerPath] },
    },
    { timeoutMs: 3000 },
  );
  assert.deepEqual(results.map((item) => item.status), ['skipped', 'ok']);
});
