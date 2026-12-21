import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readExamplesTxt } from '../scripts/lib/skill-examples.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('examples.txt ignores blanks and comments', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctxforge-examples-'));
  try {
    const file = join(dir, 'examples.txt');
    writeFileSync(file, '\n# comment\nfirst example\n\n2. second example\n- third example\n');
    assert.deepEqual(readExamplesTxt(file), ['first example', 'second example', 'third example']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('skills-dir dry run reads SKILL.md and examples.txt only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctxforge-skills-'));
  try {
    for (const [name, examples] of [['skill-a', 'a one\na two\n'], ['skill-b', 'b one\n']]) {
      const skillDir = join(dir, name);
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, 'SKILL.md'), `# ${name}\n\nBody for ${name}.\n`);
      writeFileSync(join(skillDir, 'examples.txt'), examples);
      writeFileSync(join(skillDir, 'meta.json'), JSON.stringify({ name: 'ignored', description: 'ignored' }));
    }
    const stdout = execFileSync(
      process.execPath,
      ['scripts/build-vector-index.mjs', '--dry-run', '--examples-only', '--skills-dir', dir],
      { cwd: ROOT, encoding: 'utf8' },
    );
    const match = stdout.match(/\{\s*"dryRun"[\s\S]*$/);
    assert.ok(match, stdout.slice(-300));
    const result = JSON.parse(match[0]);
    assert.equal(result.source, 'skills-dir');
    assert.equal(result.skills, 2);
    assert.equal(result.body, 0);
    assert.equal(result.examples, 3);
    assert.equal(result.entries, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
