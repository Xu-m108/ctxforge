// 极简 MCP stdio server，仅用于测试 ctxforge 的探测逻辑。
let buffer = '';

const TOOLS = [
  {
    name: 'echo',
    description: 'Echo back the given text',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'Text to echo' } },
      required: ['text'],
    },
  },
  {
    name: 'add',
    description: 'Add two numbers',
    inputSchema: {
      type: 'object',
      properties: {
        a: { type: 'number' },
        b: { type: 'number' },
      },
      required: ['a', 'b'],
    },
  },
];

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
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

    if (message.id == null) continue;

    let result = {};
    if (message.method === 'initialize') {
      result = {
        protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
        serverInfo: { name: 'fake-mcp', version: '1.0.0' },
        capabilities: { tools: {} },
      };
    } else if (message.method === 'tools/list') {
      result = { tools: TOOLS };
    }

    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`);
  }
});
