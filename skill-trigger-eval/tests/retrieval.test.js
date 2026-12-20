import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildRetriever, tokenize } from '../plugin/retrieval.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(readFileSync(join(ROOT, 'data', 'skills.catalog.json'), 'utf8'));
const cases = readFileSync(join(ROOT, 'data', 'eval-cases.jsonl'), 'utf8')
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => JSON.parse(line));

test('合成目录正好 1000 个技能、ID 唯一、覆盖 10 个类目', () => {
  assert.equal(catalog.total, 1000);
  assert.equal(catalog.skills.length, 1000);
  assert.equal(new Set(catalog.skills.map((skill) => skill.id)).size, 1000);
  const retriever = buildRetriever(catalog.skills);
  const summary = retriever.summary();
  assert.equal(summary.skillCount, 1000);
  assert.equal(summary.categories.length, 10);
});

test('分词支持中英文与内部代号', () => {
  const tokens = tokenize('发布 npm 包到内部 registry');
  assert.ok(tokens.includes('npm'));
  assert.ok(tokens.includes('registry'));
  assert.ok(tokens.includes('发布'));
  const codeTokens = tokenize('nebula-gateway E_CONN_POOL 429');
  assert.ok(codeTokens.includes('nebula'));
  assert.ok(codeTokens.includes('gateway'));
  assert.ok(codeTokens.includes('429'));
});

test('混合检索能把应调用提示的期望技能排进 top-5 且相关查询置顶', () => {
  const retriever = buildRetriever(catalog.skills);
  const positives = cases.filter((item) => item.expect === 'call');
  for (const item of positives) {
    const hits = retriever.search(item.prompt, { limit: 5 });
    const ids = hits.map((hit) => hit.id);
    for (const expected of item.expectedSkillIds ?? []) {
      assert.ok(ids.includes(expected), `${item.id} 期望技能 ${expected} 未进入 top-5: ${ids.join(', ')}`);
    }
  }
  assert.equal(retriever.search('发布 npm 包到内部 registry', { limit: 5 })[0].id, 'release-internal-npm');
  assert.equal(retriever.search('nebula-gateway E_CONN_POOL 429 怎么排查', { limit: 5 })[0].id, 'internal-error-codes');
  assert.deepEqual(retriever.search('   ', { limit: 5 }), []);
});

test('评测用例 40 条：20 应调用 + 20 不应调用，ID 唯一', () => {
  assert.equal(cases.length, 40);
  assert.equal(cases.filter((item) => item.expect === 'call').length, 20);
  assert.equal(cases.filter((item) => item.expect === 'no_call').length, 20);
  assert.equal(new Set(cases.map((item) => item.id)).size, 40);
  for (const item of cases.filter((entry) => entry.expect === 'call')) {
    assert.ok(Array.isArray(item.expectedSkillIds) && item.expectedSkillIds.length > 0, `${item.id} 缺少 expectedSkillIds`);
  }
});
