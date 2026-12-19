import test from 'node:test';
import assert from 'node:assert/strict';

import { applyBudget } from '../src/runtime/budget.js';

test('按分数保留预算内技能并丢弃低优先级项', () => {
  const selected = [
    { id: 'a', score: 0.9, tokens: 3000 },
    { id: 'b', score: 0.8, tokens: 3000 },
    { id: 'c', score: 0.7, tokens: 3000 },
  ];
  const result = applyBudget(selected, { maxTokens: 6500 });
  assert.deepEqual(result.selected.map((item) => item.id), ['a', 'b']);
  assert.deepEqual(result.dropped.map((item) => item.id), ['c']);
  assert.equal(result.estimatedTokens, 6000);
  assert.equal(result.overBudget, false);
});

test('required 技能不会被预算裁掉', () => {
  const selected = [
    { id: 'required', score: 0.5, tokens: 5000 },
    { id: 'optional', score: 0.9, tokens: 3000 },
  ];
  const result = applyBudget(selected, { maxTokens: 4000, requiredIds: ['required'] });
  assert.deepEqual(result.selected.map((item) => item.id), ['required']);
  assert.equal(result.overBudget, true);
});
