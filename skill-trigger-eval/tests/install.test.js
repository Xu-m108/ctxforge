import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { listSkills, readIndex, validateIndex, hideNativeSkills, parseArgs } from '../../scripts/install.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const INSTALLER = join(ROOT, 'scripts', 'install.mjs');

function tempProject() {
  const dir = mkdtempSync(join(tmpdir(), 'ctxforge-install-'));
  mkdirSync(join(dir, 'skills', 'alpha'), { recursive: true });
  mkdirSync(join(dir, 'skills', 'beta'), { recursive: true });
  writeFileSync(join(dir, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: A\n---\n\n# Alpha\n\nbody\n');
  writeFileSync(join(dir, 'skills', 'beta', 'SKILL.md'), '---\nname: beta\ndescription: B\nmetadata:\n  author: x\n---\n\n# Beta\n');
  return dir;
}

function fakeIndex(dir, { entries = 2, dim = 1024, mode = 'examples-only' } = {}) {
  mkdirSync(dir, { recursive: true });
  const meta = { dim, dimensions: dim, mode, entries: Array.from({ length: entries }, (_, i) => ({ skillId: `s${i}`, kind: 'example', index: i })) };
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta));
  writeFileSync(join(dir, 'vectors.f32'), Buffer.alloc(entries * dim * 4));
}

function runInstaller(args) {
  return spawnSync(process.execPath, [INSTALLER, ...args], { encoding: 'utf8' });
}

test('listSkills 只返回含 SKILL.md 的目录', () => {
  const dir = tempProject();
  mkdirSync(join(dir, 'skills', 'empty'));
  assert.deepEqual(listSkills(join(dir, 'skills')), ['alpha', 'beta']);
  assert.throws(() => listSkills(join(dir, 'nope')), /技能目录不存在/);
});

test('validateIndex 能发现维度、条目与文件大小问题', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctxforge-index-'));
  fakeIndex(dir, { entries: 2, dim: 8 });
  const ok = readIndex(dir);
  assert.deepEqual(validateIndex(ok, 8), []);
  assert.match(validateIndex(ok, 16).join('；'), /维度/);

  writeFileSync(join(dir, 'vectors.f32'), Buffer.alloc(3));
  const broken = readIndex(dir);
  assert.match(validateIndex(broken, 8).join('；'), /大小/);
});

test('hideNativeSkills 保留正文并补齐 metadata', () => {
  const dir = tempProject();
  const skills = join(dir, 'skills');
  writeFileSync(join(skills, 'alpha', 'meta.json'), JSON.stringify({ id: 'alpha', bodyHash: 'sha256:old' }));

  const dry = hideNativeSkills(skills, { dryRun: true });
  assert.deepEqual(dry.changed, ['alpha', 'beta']);
  assert.ok(!readFileSync(join(skills, 'alpha', 'SKILL.md'), 'utf8').includes('autoinvoke'));

  const real = hideNativeSkills(skills);
  assert.deepEqual(real.changed.sort(), ['alpha', 'beta']);
  const alpha = readFileSync(join(skills, 'alpha', 'SKILL.md'), 'utf8');
  const beta = readFileSync(join(skills, 'beta', 'SKILL.md'), 'utf8');
  assert.match(alpha, /metadata:\n {2}opencode\/autoinvoke: false/);
  assert.match(beta, /metadata:\n {2}opencode\/autoinvoke: false\n {2}author: x/);
  assert.ok(alpha.endsWith('# Alpha\n\nbody\n'));
  assert.ok(beta.endsWith('# Beta\n'));

  const meta = JSON.parse(readFileSync(join(skills, 'alpha', 'meta.json'), 'utf8'));
  assert.equal(meta.bodyHash, `sha256:${createHash('sha256').update(alpha).digest('hex')}`);

  const again = hideNativeSkills(skills);
  assert.deepEqual(again.changed, []);
  assert.deepEqual(again.skipped.sort(), ['alpha: already', 'beta: already']);
});

test('安装器写入配置、链接插件，并通过 --check', () => {
  const dir = tempProject();
  const indexDir = join(dir, '.ctxforge', 'index');
  fakeIndex(indexDir);

  const result = runInstaller([
    '--project', dir,
    '--skills-dir', join(dir, 'skills'),
    '--index-dir', indexDir,
    '--embedding-dims', '1024',
    '--mode', 'link',
  ]);
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const pluginPath = join(dir, '.opencode', 'plugins', 'ctxforge');
  assert.ok(existsSync(pluginPath));
  assert.ok(existsSync(join(pluginPath, 'index.js')));

  const config = JSON.parse(readFileSync(join(dir, 'ctxforge.plugin.json'), 'utf8'));
  assert.equal(config.minScore, 0.35);
  assert.equal(config.embedding.dimensions, 1024);
  assert.match(config.skillsDir, /skills$/);

  const check = runInstaller([
    '--project', dir,
    '--skills-dir', join(dir, 'skills'),
    '--index-dir', indexDir,
    '--check',
  ]);
  assert.equal(check.status, 0, check.stderr || check.stdout);
  assert.match(check.stdout, /均有效/);
});

test('索引缺失且未指定来源时安装失败', () => {
  const dir = tempProject();
  const result = runInstaller([
    '--project', dir,
    '--skills-dir', join(dir, 'skills'),
    '--index-dir', join(dir, 'missing-index'),
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /索引不存在/);
});

test('--check 在缺少插件或配置时返回失败', () => {
  const dir = tempProject();
  const indexDir = join(dir, '.ctxforge', 'index');
  fakeIndex(indexDir);
  const result = runInstaller([
    '--project', dir,
    '--skills-dir', join(dir, 'skills'),
    '--index-dir', indexDir,
    '--check',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /插件未安装/);
  assert.match(result.stderr, /配置不存在/);
});

test('parseArgs 支持关键参数', () => {
  const args = parseArgs(['--project', '/tmp/p', '--skills-dir', '/tmp/s', '--build-index', '--hide-native', '--min-score', '0.4']);
  assert.equal(args.project, '/tmp/p');
  assert.equal(args.skillsDir, '/tmp/s');
  assert.equal(args.buildIndex, true);
  assert.equal(args.hideNative, true);
  assert.equal(args.minScore, 0.4);
});
