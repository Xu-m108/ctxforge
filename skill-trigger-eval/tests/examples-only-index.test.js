import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('examples-only dry run only builds example entries', () => {
  const stdout = execFileSync(
    process.execPath,
    ['scripts/build-vector-index.mjs', '--dry-run', '--examples-only'],
    { cwd: ROOT, encoding: 'utf8' },
  );
  const match = stdout.match(/\{\s*"dryRun"[\s\S]*$/);
  assert.ok(match, `dry-run output missing JSON: ${stdout.slice(-300)}`);
  const result = JSON.parse(match[0]);
  assert.equal(result.mode, 'examples-only');
  assert.equal(result.body, 0);
  assert.ok(result.examples > 0);
  assert.equal(result.entries, result.examples);
});

test('built examples-only index has no body entries', () => {
  const metaPath = join(ROOT, 'data', 'index', 'meta.json');
  if (!existsSync(metaPath)) return;
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  if (meta.mode !== 'examples-only') return;
  assert.equal(meta.counts.bodyChunks, 0);
  assert.equal(meta.counts.vectors, meta.entries.length);
  assert.ok(meta.entries.every((entry) => entry.kind === 'example'));
  const bytes = readFileSync(join(ROOT, 'data', 'index', 'vectors.f32')).byteLength;
  assert.equal(bytes, meta.entries.length * meta.dim * 4);
});
