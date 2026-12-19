import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_ROUTING,
  normalizeConfig,
  stripJsonComments,
  validateConfig,
} from '../src/core/config.js';

test('normalizeConfig 填充默认值', () => {
  const config = normalizeConfig({ skills: [{ id: 'demo', triggers: 'a, b' }] });
  assert.deepEqual(config.skills[0].triggers, ['a', 'b']);
  assert.equal(config.skills[0].autoinvoke, true);
  assert.equal(config.routing.topK, DEFAULT_ROUTING.topK);
  assert.equal(config.routing.fallback.candidates, 3);
});

test('validateConfig 发现重复 ID 与缺失技能', () => {
  const config = normalizeConfig({
    skills: [{ id: 'demo' }, { id: 'demo' }],
    flows: { flow: { steps: [{ skill: 'missing' }] } },
  });
  const validation = validateConfig(config);
  assert.equal(validation.valid, false);
  assert.ok(validation.errors.some((error) => error.includes('重复')));
  assert.ok(validation.errors.some((error) => error.includes('missing')));
});

test('stripJsonComments 保留字符串里的 //', () => {
  const source = `{
    // comment
    "url": "https://example.com/a", /* block */
    "n": 1,
  }`;
  const parsed = JSON.parse(stripJsonComments(source).replace(/,\s*([}\]])/g, '$1'));
  assert.equal(parsed.url, 'https://example.com/a');
  assert.equal(parsed.n, 1);
});
