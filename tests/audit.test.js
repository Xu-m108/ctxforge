import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { auditContext, formatAudit } from '../src/supply/audit.js';

test('审计统计技能正文、指令和 MCP，并给出建议', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-audit-'));
  await mkdir(join(cwd, '.opencode/skills/big'), { recursive: true });
  await writeFile(
    join(cwd, '.opencode/skills/big/SKILL.md'),
    `---\nname: Big\ndescription: 大技能\n---\n\n${'规则内容。'.repeat(3000)}`,
  );
  await writeFile(join(cwd, 'AGENTS.md'), `# Rules\n\n${'规则。'.repeat(3000)}`);
  await writeFile(
    join(cwd, 'opencode.json'),
    JSON.stringify({
      mcp: {
        servers: {
          one: { type: 'local', command: ['x'] },
          two: { type: 'local', command: ['y'] },
          three: { type: 'remote', url: 'https://example.com' },
          four: { type: 'remote', url: 'https://example.org' },
        },
      },
    }),
  );

  const report = await auditContext({ cwd });
  assert.equal(report.totals.skillCount, 1);
  assert.equal(report.totals.mcpServers, 4);
  assert.ok(report.totals.skillBodies > 4000);
  assert.ok(report.totals.instructions > 2000);
  assert.ok(report.recommendations.some((item) => item.skill === 'big'));
  assert.ok(report.recommendations.some((item) => item.message.includes('MCP')));
  assert.ok(report.recommendations.some((item) => item.message.includes('指令文件')));

  const text = formatAudit(report);
  assert.match(text, /Context Audit/);
  assert.match(text, /big/);
});

test('审计包含同名冲突、使用记录与 MCP 真实工具探测', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-audit2-'));
  await mkdir(join(cwd, '.opencode/skills/alpha'), { recursive: true });
  await mkdir(join(cwd, '.claude/skills/alpha'), { recursive: true });
  await writeFile(
    join(cwd, '.opencode/skills/alpha/SKILL.md'),
    '---\nname: Alpha\ndescription: 处理 alpha\n---\n\nbody\n',
  );
  await writeFile(
    join(cwd, '.claude/skills/alpha/SKILL.md'),
    '---\nname: Alpha2\ndescription: 处理 alpha\n---\n\nbody\n',
  );
  await mkdir(join(cwd, '.ctxforge'), { recursive: true });
  await writeFile(
    join(cwd, '.ctxforge/usage.json'),
    JSON.stringify({
      version: 1,
      routes: 2,
      fallbacks: 1,
      skills: {
        alpha: { matched: 1, selected: 1, lastSelectedAt: '2026-01-01T00:00:00.000Z' },
      },
    }),
  );

  const fakeServerPath = new URL('./fixtures/fake-mcp-server.mjs', import.meta.url).pathname;
  await writeFile(
    join(cwd, 'opencode.json'),
    JSON.stringify({
      instructions: ['guides/*.md'],
      mcp: {
        servers: {
          fake: { type: 'local', command: [process.execPath, fakeServerPath] },
        },
      },
    }),
  );
  await mkdir(join(cwd, 'guides'), { recursive: true });
  await writeFile(join(cwd, 'guides/one.md'), '规则');

  const report = await auditContext({ cwd, probeMcp: true, mcpTimeoutMs: 3000 });
  assert.equal(report.conflicts.length, 1);
  assert.equal(report.conflicts[0].id, 'alpha');
  assert.equal(report.totals.mcpTools, 2);
  assert.ok(report.totals.mcpToolTokens > 0);
  assert.ok(report.totals.startupEstimate >= report.totals.mcpToolTokens);
  assert.equal(report.mcp.probed, true);
  assert.equal(report.mcp.servers[0].status, 'ok');
  assert.equal(report.skills[0].usage.selected, 1);
  assert.ok(report.instructions.some((file) => file.path.endsWith('guides/one.md')));
  assert.ok(report.recommendations.some((item) => item.message.includes('同名技能冲突')));

  const text = formatAudit(report);
  assert.match(text, /MCP 工具 schema/);
  assert.match(text, /使用记录/);
  assert.match(text, /同名技能冲突/);
});
