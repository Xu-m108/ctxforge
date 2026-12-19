import test from 'node:test';
import assert from 'node:assert/strict';

import { createRouter } from '../src/select/router.js';
import { makeConfig } from './helpers.js';

const config = makeConfig();
const router = await createRouter(config);

test('场景 + 关键词：生成测试点只选 test-case-xmind', async () => {
  const result = await router.route('根据需求生成测试点');
  assert.equal(result.mode, 'skills');
  assert.deepEqual(result.selected.map((item) => item.id), ['test-case-xmind']);
  assert.ok(result.scenarios.some((scenario) => scenario.id === 'testing'));
});

test('e2e 测试代码选中 test-code-generator', async () => {
  const result = await router.route('写 e2e 测试代码');
  assert.deepEqual(result.selected.map((item) => item.id), ['test-code-generator']);
});

test('扫描页面结构选中 page-scanner', async () => {
  const result = await router.route('帮我扫描页面结构，输出 page-map');
  assert.deepEqual(result.selected.map((item) => item.id), ['page-scanner']);
});

test('归档请求选中 test-knowledge-archive', async () => {
  const result = await router.route('把这次验证归档到知识库');
  assert.deepEqual(result.selected.map((item) => item.id), ['test-knowledge-archive']);
});

test('无关请求走 no_match 回退', async () => {
  const result = await router.route('今天天气怎么样');
  assert.equal(result.mode, 'fallback');
  assert.equal(result.selected.length, 0);
  assert.equal(result.fallback.reason, 'no_match');
});

test('显式 @技能 优先于语义路由', async () => {
  const result = await router.route('@page-scanner 生成测试点');
  assert.equal(result.mode, 'skills');
  assert.deepEqual(result.selected.map((item) => item.id), ['page-scanner']);
  assert.ok(result.selected[0].reasons.includes('explicit:page-scanner'));
});

test('反触发词会屏蔽技能', async () => {
  const result = await router.route('不要生成测试代码，只生成测试点');
  assert.equal(result.selected.some((item) => item.id === 'test-code-generator'), false);
  assert.ok(result.selected.some((item) => item.id === 'test-case-xmind'));
});

test('固定流程按阶段加载单个技能', async () => {
  const session = { sessionId: 'flow-s1' };
  const first = await router.route('走完整测试交付流程', session);
  assert.equal(first.mode, 'flow');
  assert.equal(first.flow.id, 'test-delivery');
  assert.equal(first.flow.current.skill, 'page-scanner');
  assert.deepEqual(first.selected.map((item) => item.id), ['page-scanner']);

  const design = await router.route('继续', { ...session, phase: 'design' });
  assert.equal(design.mode, 'flow');
  assert.equal(design.flow.current.skill, 'test-case-xmind');
  assert.deepEqual(design.selected.map((item) => item.id), ['test-case-xmind']);

  const archive = await router.route('继续', { ...session, phase: 'archive' });
  assert.equal(archive.mode, 'flow');
  assert.equal(archive.flow.current.skill, 'test-knowledge-archive');
});

test('不存在的显式流程返回 explicit_missing', async () => {
  const result = await router.route('继续', { flowId: 'nope' });
  assert.equal(result.mode, 'fallback');
  assert.equal(result.fallback.reason, 'explicit_missing');
});

test('文件与依赖信号参与场景打分', async () => {
  const result = await router.route('帮我看看这个', {
    files: ['tests/api/notes.test.js'],
    projectSignals: { dependencies: ['@playwright/test'], files: ['playwright.config.js'] },
  });
  assert.ok(result.scenarios.some((scenario) => scenario.id === 'testing'));
});

test('会话内同阶段复用路由结果，切阶段后重新路由', async () => {
  const sessionRouter = await createRouter(makeConfig());
  const first = await sessionRouter.route('生成测试点', { sessionId: 's1', phase: 'design' });
  assert.deepEqual(first.selected.map((item) => item.id), ['test-case-xmind']);
  assert.equal(first.cached, false);

  const second = await sessionRouter.route('写 e2e 测试代码', { sessionId: 's1', phase: 'design' });
  assert.equal(second.cached, true);
  assert.deepEqual(second.selected.map((item) => item.id), ['test-case-xmind']);

  const third = await sessionRouter.route('写 e2e 测试代码', { sessionId: 's1', phase: 'code' });
  assert.equal(third.cached, false);
  assert.deepEqual(third.selected.map((item) => item.id), ['test-code-generator']);
});

test('token 预算裁剪低优先级候选', async () => {
  const budgetRouter = await createRouter(makeConfig({ routing: { maxTokens: 4000 } }));
  const result = await budgetRouter.route('生成测试点并写 e2e 测试代码');
  assert.equal(result.selected.length, 1);
  assert.ok(result.dropped.length >= 1);
  assert.ok(result.estimatedTokens <= 4000);
  assert.equal(result.fallback.reason, 'budget_exceeded');
});

test('得分接近且置信度不高时走 ambiguous 回退', async () => {
  const custom = makeConfig({
    skills: [
      { id: 'alpha', name: 'Alpha', description: 'alpha', triggers: [], scenarios: { testing: 1 }, tokens: 100 },
      { id: 'beta', name: 'Beta', description: 'beta', triggers: [], scenarios: { testing: 1 }, tokens: 100 },
    ],
    scenarios: {
      testing: { keywords: ['测试'], skillWeights: { alpha: 1, beta: 1 } },
    },
    flows: {},
  });
  const customRouter = await createRouter(custom);
  const result = await customRouter.route('测试一下');
  assert.equal(result.mode, 'fallback');
  assert.equal(result.fallback.reason, 'ambiguous');
  assert.ok(result.candidates.length >= 2);
});

test('离线哈希向量路径可运行', async () => {
  const vectorRouter = await createRouter(makeConfig(), { vector: 'hash' });
  const result = await vectorRouter.route('页面结构扫描');
  assert.ok(result.selected.some((item) => item.id === 'page-scanner'));
});
