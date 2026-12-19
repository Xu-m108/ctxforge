import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const binPath = fileURLToPath(new URL('../bin/ctxforge.js', import.meta.url));

test('CLI --version 输出 package 版本', async () => {
  const { stdout } = await execFileAsync(process.execPath, [binPath, '--version']);
  assert.match(stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test('CLI scan 与 route 端到端可用', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-cli-'));
  await mkdir(join(cwd, '.opencode/skills/alpha'), { recursive: true });
  const skillPath = join(cwd, '.opencode/skills/alpha/SKILL.md');
  await writeFile(
    skillPath,
    '---\nname: Alpha\ndescription: 处理 alpha 扫描\n---\n\n# Alpha\n\n正文\n',
  );
  await writeFile(
    join(cwd, 'ctxforge.config.json'),
    JSON.stringify({
      version: 1,
      skills: [
        {
          id: 'alpha',
          name: 'Alpha',
          description: '处理 alpha 扫描',
          path: skillPath,
          triggers: ['alpha 扫描', '扫描 alpha'],
          scenarios: { scanning: 1 },
          tokens: 100,
        },
      ],
      scenarios: {
        scanning: { keywords: ['扫描', 'alpha'], skillWeights: { alpha: 1 } },
      },
      flows: {},
      routing: { threshold: 0.2 },
    }),
  );

  const scan = await execFileAsync(
    process.execPath,
    [binPath, 'scan', '--dir', cwd, '--json'],
    { cwd },
  );
  assert.match(scan.stdout, /"id": "alpha"/);

  const route = await execFileAsync(
    process.execPath,
    [binPath, 'route', '--dir', cwd, '--json', 'alpha 扫描'],
    { cwd },
  );
  const result = JSON.parse(route.stdout);
  assert.equal(result.mode, 'skills');
  assert.deepEqual(result.selected.map((item) => item.id), ['alpha']);
});

test('CLI route --record 写入使用记录，usage 可查看', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-cli-usage-'));
  await mkdir(join(cwd, '.opencode/skills/beta'), { recursive: true });
  const skillPath = join(cwd, '.opencode/skills/beta/SKILL.md');
  await writeFile(
    skillPath,
    '---\nname: Beta\ndescription: 当用户要求处理 beta 任务时使用\n---\n\n# Beta\n\n正文\n',
  );
  await writeFile(
    join(cwd, 'ctxforge.config.json'),
    JSON.stringify({
      version: 1,
      skills: [
        {
          id: 'beta',
          name: 'Beta',
          description: '当用户要求处理 beta 任务时使用',
          path: skillPath,
          triggers: ['beta 任务', '处理 beta'],
          scenarios: { work: 1 },
          tokens: 100,
        },
      ],
      scenarios: { work: { keywords: ['beta'], skillWeights: { beta: 1 } } },
      flows: {},
      routing: { threshold: 0.2 },
    }),
  );

  await execFileAsync(process.execPath, [binPath, 'route', '--dir', cwd, '--record', 'beta 任务'], {
    cwd,
  });

  const usage = await execFileAsync(process.execPath, [binPath, 'usage', '--dir', cwd, '--json'], {
    cwd,
  });
  const summary = JSON.parse(usage.stdout);
  assert.equal(summary.routes, 1);
  assert.equal(summary.skills[0].id, 'beta');
  assert.equal(summary.skills[0].selected, 1);

  await execFileAsync(process.execPath, [binPath, 'usage', '--dir', cwd, '--reset'], { cwd });
  const afterReset = await execFileAsync(process.execPath, [binPath, 'usage', '--dir', cwd, '--json'], {
    cwd,
  });
  assert.equal(JSON.parse(afterReset.stdout).routes, 0);
});

test('CLI init 推断触发词，optimize --apply --yes 关闭无场景技能的 autoinvoke', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-cli-opt-'));
  await mkdir(join(cwd, '.opencode/skills/gamma'), { recursive: true });
  const skillPath = join(cwd, '.opencode/skills/gamma/SKILL.md');
  await writeFile(
    skillPath,
    '---\nname: Gamma\ndescription: "当用户要求生成报告、整理数据时使用。"\n---\n\n# Gamma\n\n正文\n',
  );

  await execFileAsync(process.execPath, [binPath, 'init', '--dir', cwd], { cwd });
  const config = JSON.parse(await readFile(join(cwd, 'ctxforge.config.json'), 'utf8'));
  assert.ok(config.skills[0].triggers.includes('生成报告'));
  assert.ok(config.skills[0].triggers.includes('整理数据'));

  await execFileAsync(process.execPath, [binPath, 'scan', '--dir', cwd, '--json'], { cwd });
  const optimize = await execFileAsync(
    process.execPath,
    [binPath, 'optimize', '--dir', cwd, '--apply', '--yes', '--json'],
    { cwd },
  );
  const output = JSON.parse(optimize.stdout);
  assert.equal(output.plan.automaticCount, 1);
  assert.equal(output.apply.failed.length, 0);
  const updated = await readFile(skillPath, 'utf8');
  assert.match(updated, /opencode\/autoinvoke: false/);
});
