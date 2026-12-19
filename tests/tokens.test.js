import test from 'node:test';
import assert from 'node:assert/strict';

import { estimateTokens, estimateJsonTokens, formatTokens } from '../src/core/tokens.js';

test('estimateTokens 空输入返回 0', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens(null), 0);
});

test('estimateTokens 对中英文都给出正数估算', () => {
  const english = estimateTokens('hello world, this is a test');
  const chinese = estimateTokens('帮我扫描页面结构，然后生成测试代码');
  assert.ok(english > 0);
  assert.ok(chinese > 0);
  assert.ok(chinese > english, '同样的字符量下中文 token 应更多');
});

test('estimateJsonTokens 可估算对象', () => {
  assert.ok(estimateJsonTokens({ text: 'abc' }) > 0);
});

test('formatTokens 格式化', () => {
  assert.equal(formatTokens(999), '999');
  assert.equal(formatTokens(1500), '1.5K');
  assert.equal(formatTokens(2_000_000), '2.0M');
});
