import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  discoverOpencodeSkills,
  findOpencodeConfigs,
  loadOpencodeContext,
} from '../src/supply/opencode.js';

test('读取 opencode.jsonc 的 MCP、instructions 与 skills', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-opencode-'));
  await mkdir(join(cwd, '.opencode/skills/demo'), { recursive: true });
  await writeFile(
    join(cwd, '.opencode/skills/demo/SKILL.md'),
    '---\nname: Demo\ndescription: demo\n---\n\nbody\n',
  );
  await writeFile(
    join(cwd, 'opencode.jsonc'),
    `{
      // project config
      "instructions": ["RULES.md"],
      "mcp": {
        "servers": {
          "docs": { "type": "remote", "url": "https://example.com/mcp" }
        }
      }
    }`,
  );

  const files = await findOpencodeConfigs(cwd);
  assert.ok(files.some((file) => file.path === join(cwd, 'opencode.jsonc')));

  const context = await loadOpencodeContext(cwd);
  assert.ok(context.mcpServers.docs);
  assert.ok(context.instructions.includes(join(cwd, 'RULES.md')));

  const skills = await discoverOpencodeSkills(cwd);
  assert.ok(skills.some((skill) => skill.id === 'demo'));
});

test('instructions 支持 glob 展开', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-opencode-glob-'));
  await mkdir(join(cwd, 'docs/nested'), { recursive: true });
  await writeFile(join(cwd, 'docs/a.md'), '# a');
  await writeFile(join(cwd, 'docs/nested/b.md'), '# b');
  await writeFile(join(cwd, 'docs/c.txt'), 'c');
  await writeFile(
    join(cwd, 'opencode.json'),
    JSON.stringify({ instructions: ['docs/**/*.md', 'MISSING.md'] }),
  );

  const context = await loadOpencodeContext(cwd);
  assert.ok(context.instructions.includes(join(cwd, 'docs/a.md')));
  assert.ok(context.instructions.includes(join(cwd, 'docs/nested/b.md')));
  assert.ok(context.instructions.includes(join(cwd, 'MISSING.md')));
  assert.equal(context.instructions.some((file) => file.endsWith('c.txt')), false);
});
