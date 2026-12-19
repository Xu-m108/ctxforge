import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { auditContext } from '../src/supply/audit.js';
import {
  applySlimPlan,
  buildSlimPlan,
  formatSlimPlan,
  setAutoinvokeFalse,
} from '../src/supply/optimize.js';

test('setAutoinvokeFalse 保留已有 frontmatter 并追加 metadata', () => {
  const source = '---\nname: Demo\ndescription: demo\n---\n\n# Demo\n正文\n';
  const updated = setAutoinvokeFalse(source);
  assert.equal(updated.changed, true);
  assert.match(updated.content, /metadata:\n  opencode\/autoinvoke: false/);
  assert.match(updated.content, /# Demo\n正文/);

  const again = setAutoinvokeFalse(updated.content);
  assert.equal(again.changed, false);

  const withMetadata = '---\nname: Demo\nmetadata:\n  other: 1\n---\n\nbody\n';
  const nested = setAutoinvokeFalse(withMetadata);
  assert.match(nested.content, /metadata:\n  opencode\/autoinvoke: false\n  other: 1/);

  const withTrue = '---\nname: Demo\nmetadata:\n  opencode/autoinvoke: true\n---\n\nbody\n';
  assert.match(setAutoinvokeFalse(withTrue).content, /opencode\/autoinvoke: false/);

  const noFrontmatter = '# Demo\n\nbody\n';
  assert.match(setAutoinvokeFalse(noFrontmatter).content, /^---\nmetadata:\n  opencode\/autoinvoke: false\n---/);
});

test('buildSlimPlan 为无场景技能生成自动隐藏动作，并保留人工建议', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-optimize-'));
  await mkdir(join(cwd, '.opencode/skills/demo'), { recursive: true });
  await writeFile(
    join(cwd, '.opencode/skills/demo/SKILL.md'),
    '---\nname: Demo\ndescription: 当用户要求演示功能时使用。\n---\n\n# Demo\n\n正文\n',
  );
  await writeFile(join(cwd, 'AGENTS.md'), '规则。'.repeat(3000));

  const report = await auditContext({ cwd });
  const plan = buildSlimPlan(report);

  const hide = plan.actions.find((action) => action.kind === 'hide-skill' && action.skill === 'demo');
  assert.ok(hide);
  assert.equal(hide.automatic, true);
  assert.ok(hide.estimatedSavings > 0);

  const trim = plan.actions.find((action) => action.kind === 'trim-instruction');
  assert.ok(trim);
  assert.equal(trim.automatic, false);
  assert.ok(plan.manualCount >= 1);

  assert.match(formatSlimPlan(plan), /\[auto\]/);

  const result = await applySlimPlan(plan, { cwd });
  assert.ok(result.applied.some((item) => item.id === 'hide-skill:demo'));
  assert.ok(result.manual.length >= 1);
  assert.equal(result.failed.length, 0);

  const updated = await readFile(join(cwd, '.opencode/skills/demo/SKILL.md'), 'utf8');
  assert.match(updated, /opencode\/autoinvoke: false/);
  assert.match(updated, /# Demo/);
});

test('有使用记录时从未匹配的技能也会进入瘦身计划', () => {
  const plan = buildSlimPlan({
    skills: [
      {
        id: 'old',
        path: '/tmp/old/SKILL.md',
        autoinvoke: true,
        scenarios: ['testing'],
        descriptionTokens: 50,
        usage: { matched: 0, selected: 0 },
      },
      {
        id: 'used',
        path: '/tmp/used/SKILL.md',
        autoinvoke: true,
        scenarios: ['testing'],
        descriptionTokens: 50,
        usage: { matched: 3, selected: 2 },
      },
    ],
    instructions: [],
    conflicts: [],
    usage: { routes: 5 },
    mcp: { probed: false, servers: [] },
  });

  assert.deepEqual(
    plan.actions.map((action) => action.id),
    ['hide-skill:old'],
  );
});
