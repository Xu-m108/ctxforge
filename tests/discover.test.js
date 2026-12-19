import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { discoverSkills, hydrateSkills, scanSkills } from '../src/core/discover.js';

test('发现目录技能、分组技能和根级平铺技能', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-discover-'));

  await mkdir(join(cwd, '.opencode/skills/alpha'), { recursive: true });
  await writeFile(
    join(cwd, '.opencode/skills/alpha/SKILL.md'),
    '---\nname: Alpha\ndescription: 处理 alpha 任务\n---\n\n# Alpha\n\n正文内容\n',
  );

  await mkdir(join(cwd, '.opencode/skills/team/beta'), { recursive: true });
  await writeFile(
    join(cwd, '.opencode/skills/team/beta/SKILL.md'),
    '---\nname: Beta\ndescription: 处理 beta 任务\n---\n\n# Beta\n\n正文内容\n',
  );

  await writeFile(
    join(cwd, '.opencode/skills/gamma.md'),
    '---\nname: Gamma\ndescription: 处理 gamma 任务\n---\n\n# Gamma\n',
  );

  const skills = await discoverSkills({
    cwd,
    roots: ['.opencode/skills'],
    includeGlobal: false,
  });

  assert.deepEqual(
    skills.map((skill) => skill.id),
    ['alpha', 'beta', 'gamma'],
  );
  assert.ok(skills.every((skill) => skill.tokens > 0));
  assert.equal(skills[0].name, 'Alpha');
});

test('hydrateSkills 按 path 补齐 token', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-hydrate-'));
  await mkdir(join(cwd, 'skills/demo'), { recursive: true });
  const filePath = join(cwd, 'skills/demo/SKILL.md');
  await writeFile(filePath, '---\nname: Demo\n---\n\n这里是一些正文内容。\n');

  const [skill] = await hydrateSkills([{ id: 'demo', path: 'skills/demo/SKILL.md' }], { cwd });
  assert.equal(skill.name, 'Demo');
  assert.ok(skill.tokens > 0);
  assert.match(skill.body, /正文/);
});

test('scanSkills 报告同名技能覆盖冲突', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-conflict-'));
  await mkdir(join(cwd, 'project-skills/dup'), { recursive: true });
  await mkdir(join(cwd, 'global-skills/dup'), { recursive: true });
  const projectFile = join(cwd, 'project-skills/dup/SKILL.md');
  const globalFile = join(cwd, 'global-skills/dup/SKILL.md');
  await writeFile(projectFile, '---\nname: Project Dup\ndescription: project\n---\n\nproject body\n');
  await writeFile(globalFile, '---\nname: Global Dup\ndescription: global\n---\n\nglobal body\n');

  const scanned = await scanSkills({
    cwd,
    roots: ['project-skills', 'global-skills'],
    includeGlobal: false,
  });

  assert.equal(scanned.skills.length, 1);
  assert.equal(scanned.skills[0].name, 'Project Dup');
  assert.equal(scanned.conflicts.length, 1);
  assert.deepEqual(scanned.conflicts[0], {
    id: 'dup',
    kept: projectFile,
    shadowed: globalFile,
  });
});
