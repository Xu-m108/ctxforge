import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expandGlob, hasGlobMagic, matchesGlob } from '../src/core/glob.js';

test('matchesGlob 支持 *、**、? 与 dot 路径', () => {
  assert.equal(matchesGlob('tests/api/a.test.js', 'tests/**/*.test.js'), true);
  assert.equal(matchesGlob('a.test.js', '**/*.test.js'), true);
  assert.equal(matchesGlob('docs/a.md', 'docs/*.md'), true);
  assert.equal(matchesGlob('docs/sub/a.md', 'docs/*.md'), false);
  assert.equal(matchesGlob('src/a.jsx', 'src/a.?sx'), true);
  assert.equal(matchesGlob('./docs/a.md', 'docs/*.md'), true);
});

test('hasGlobMagic 识别通配符', () => {
  assert.equal(hasGlobMagic('docs/*.md'), true);
  assert.equal(hasGlobMagic('AGENTS.md'), false);
});

test('expandGlob 按相对路径展开并支持 **', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-glob-'));
  await mkdir(join(cwd, 'docs/nested'), { recursive: true });
  await writeFile(join(cwd, 'docs/a.md'), 'a');
  await writeFile(join(cwd, 'docs/nested/b.md'), 'b');
  await writeFile(join(cwd, 'docs/c.txt'), 'c');

  const flat = await expandGlob('docs/*.md', cwd);
  assert.deepEqual(flat, [join(cwd, 'docs/a.md')]);

  const deep = await expandGlob('docs/**/*.md', cwd);
  assert.deepEqual(deep.sort(), [join(cwd, 'docs/a.md'), join(cwd, 'docs/nested/b.md')].sort());

  const single = await expandGlob('docs/a.md', cwd);
  assert.deepEqual(single, [join(cwd, 'docs/a.md')]);
});

test('expandGlob 支持绝对路径 glob', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-glob-abs-'));
  await mkdir(join(cwd, 'notes'), { recursive: true });
  await writeFile(join(cwd, 'notes/one.md'), 'one');
  await writeFile(join(cwd, 'notes/two.md'), 'two');

  const pattern = join(cwd, 'notes', '*.md');
  const files = await expandGlob(pattern, '/tmp');
  assert.deepEqual(files.sort(), [join(cwd, 'notes/one.md'), join(cwd, 'notes/two.md')].sort());
});
