import test from 'node:test';
import assert from 'node:assert/strict';

import { inferTriggers } from '../src/supply/infer.js';

test('从“当用户要求…时使用”描述推断触发词', () => {
  const triggers = inferTriggers({
    id: 'test-case-xmind',
    name: 'Test Case Xmind Generator',
    description: '当用户要求生成测试点、编写测试用例或输出 Xmind 时使用。',
  });
  assert.ok(triggers.includes('生成测试点'));
  assert.ok(triggers.includes('编写测试用例或输出 Xmind'));
  assert.ok(triggers.includes('Test Case Xmind Generator'));
  assert.equal(
    new Set(triggers.map((item) => item.toLowerCase())).size,
    triggers.length,
  );
});

test('引用短语和普通描述的逗号/顿号拆分', () => {
  const triggers = inferTriggers({
    id: 'page-scanner',
    name: 'Page Scanner',
    description: '扫描页面结构、元素定位，支持「页面地图」输出。',
  });
  assert.ok(triggers.includes('扫描页面结构'));
  assert.ok(triggers.includes('元素定位'));
  assert.ok(triggers.includes('页面地图'));
  assert.ok(triggers.includes('Page Scanner'));
});

test('触发词去重并限制数量', () => {
  const triggers = inferTriggers(
    {
      id: 'demo-skill',
      name: 'Demo',
      description: '扫描页面、扫描页面、扫描页面、扫描页面。',
    },
    { limit: 3 },
  );
  assert.ok(triggers.length <= 3);
  assert.equal(new Set(triggers.map((item) => item.toLowerCase())).size, triggers.length);
});
