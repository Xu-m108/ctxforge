import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('约束审计：生产检索/索引模块不读取 name/description/triggers/tags/category', () => {
  const files = [
    'plugin/chunker.js',
    'plugin/vector-retriever.js',
    'plugin/embedding.js',
    'scripts/build-vector-index.mjs',
  ];
  for (const file of files) {
    const source = readFileSync(join(ROOT, file), 'utf8').replace(/error\??\.name/g, 'errorName');
    const forbidden = /\.(name|description|triggers|tags|category)\b/;
    assert.ok(!forbidden.test(source), `${file} 不应读取被禁止的匹配字段: ${source.match(forbidden)?.[0]}`);
  }
});

test('约束审计：examples 合成只把正文传给 LLM，生成 prompt 不包含 name/description 字段读取', () => {
  const source = readFileSync(join(ROOT, 'scripts/synth-examples.mjs'), 'utf8');
  assert.ok(source.includes('buildMessages(body)'));
  assert.ok(!/messages[^\n]*skill\.(name|description)/.test(source));
  assert.ok(!/body:\s*skill\.description/.test(source));
});

test('examples 全部由 AI 自动生成且每个技能 ≥5 条（数据产物检查）', () => {
  const corpusPath = join(ROOT, 'data', 'vector-corpus.json');
  if (!existsSync(corpusPath)) return;
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'));
  assert.equal(corpus.skills.length, 1000);
  const insufficient = corpus.skills.filter((skill) => !Array.isArray(skill.examples) || skill.examples.length < 5);
  assert.equal(insufficient.length, 0, `examples 不足 5 条的技能: ${insufficient.slice(0, 5).map((skill) => skill.id).join(', ')}`);
  const notAi = corpus.skills.filter((skill) => skill.examplesSource !== 'ai');
  assert.equal(notAi.length, 0);
});

test('向量索引 manifest 只含 example/body 两类条目且与 vectors.f32 字节数一致（构建后检查）', () => {
  const metaPath = join(ROOT, 'data', 'index', 'meta.json');
  if (!existsSync(metaPath)) return;
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const kinds = new Set(meta.entries.map((entry) => entry.kind));
  for (const kind of kinds) assert.ok(kind === 'example' || kind === 'body', `非法 kind: ${kind}`);
  assert.equal(meta.normalized, true);
  for (const entry of meta.entries) {
    assert.deepEqual(Object.keys(entry).sort(), ['index', 'kind', 'skillId', 'textHash', ...(entry.heading ? ['heading'] : [])].sort());
  }
  const vectorsBytes = readFileSync(join(ROOT, 'data', 'index', 'vectors.f32')).byteLength;
  assert.equal(vectorsBytes, meta.entries.length * meta.dim * 4);
  const manifestText = JSON.stringify(meta.entries);
  assert.ok(!manifestText.includes('description'));
  assert.ok(!manifestText.includes('"name"'));
});
