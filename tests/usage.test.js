import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  loadUsage,
  recordRouteUsage,
  saveUsage,
  skillUsageScores,
  summarizeUsage,
  usageFilePath,
} from '../src/core/usage.js';

const sampleResult = {
  request: '写 e2e 测试代码',
  mode: 'skills',
  selected: [{ id: 'test-code-generator' }],
  candidates: [{ id: 'test-code-generator' }, { id: 'page-scanner' }],
  fallback: null,
};

test('recordRouteUsage 记录选中、候选与历史', () => {
  const usage = recordRouteUsage(undefined, sampleResult, { at: '2026-01-01T00:00:00.000Z' });
  assert.equal(usage.routes, 1);
  assert.equal(usage.fallbacks, 0);
  assert.equal(usage.skills['test-code-generator'].selected, 1);
  assert.equal(usage.skills['test-code-generator'].matched, 1);
  assert.equal(usage.skills['page-scanner'].selected, 0);
  assert.equal(usage.skills['page-scanner'].matched, 1);
  assert.equal(usage.history.length, 1);
  assert.deepEqual(usage.history[0].selected, ['test-code-generator']);
});

test('fallback 结果计入 fallbacks 且不产生 selected', () => {
  const usage = recordRouteUsage(undefined, {
    request: '今天天气',
    mode: 'fallback',
    selected: [],
    candidates: [],
    fallback: { reason: 'no_match' },
  });
  assert.equal(usage.routes, 1);
  assert.equal(usage.fallbacks, 1);
  assert.deepEqual(usage.skills, {});
  assert.equal(usage.history[0].fallback, 'no_match');
});

test('skillUsageScores 与 summarizeUsage 汇总', () => {
  let usage = recordRouteUsage(undefined, sampleResult);
  usage = recordRouteUsage(usage, {
    request: '生成测试点',
    mode: 'skills',
    selected: [{ id: 'test-case-xmind' }],
    candidates: [{ id: 'test-case-xmind' }],
    fallback: null,
  });

  const scores = skillUsageScores(usage);
  assert.equal(scores['test-code-generator'], 1.2);
  assert.equal(scores['page-scanner'], 0.2);
  assert.equal(scores['test-case-xmind'], 1.2);

  const summary = summarizeUsage(usage, { skills: ['test-code-generator', 'page-scanner', 'unused-skill'] });
  assert.equal(summary.routes, 2);
  assert.equal(summary.totalSelections, 2);
  assert.deepEqual(summary.unusedSkills, ['page-scanner', 'unused-skill']);
  assert.equal(summary.skills[0].selected, 1);
});

test('usage 持久化到 .ctxforge/usage.json，坏文件回退为空', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'ctxforge-usage-'));
  const next = recordRouteUsage(undefined, sampleResult);
  const filePath = await saveUsage(next, cwd);
  assert.equal(filePath, usageFilePath(cwd));
  assert.equal(JSON.parse(await readFile(filePath, 'utf8')).routes, 1);

  const loaded = await loadUsage(cwd);
  assert.equal(loaded.skills['test-code-generator'].selected, 1);

  await writeFile(filePath, '{ not json', 'utf8');
  const fallback = await loadUsage(cwd);
  assert.equal(fallback.routes, 0);
});
