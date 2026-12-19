import test from 'node:test';
import assert from 'node:assert/strict';

import { parseFrontmatter, readSkillMeta } from '../src/core/frontmatter.js';

test('解析嵌套 metadata 和布尔值', () => {
  const source = `---
name: Demo Skill
description: "当用户要求演示时使用"
metadata:
  opencode/autoinvoke: false
---

# 正文
内容`;
  const { data, body } = parseFrontmatter(source);
  assert.equal(data.name, 'Demo Skill');
  assert.equal(data.description, '当用户要求演示时使用');
  assert.equal(data.metadata['opencode/autoinvoke'], false);
  assert.match(body, /# 正文/);
});

test('没有 frontmatter 时返回空数据', () => {
  const { data, body } = parseFrontmatter('# just markdown');
  assert.deepEqual(data, {});
  assert.equal(body, '# just markdown');
});

test('readSkillMeta 识别隐藏技能', () => {
  const meta = readSkillMeta('/tmp/demo/SKILL.md', `---
name: Hidden
description: demo
metadata:
  opencode/autoinvoke: false
---

body`, 'demo');
  assert.equal(meta.id, 'demo');
  assert.equal(meta.autoinvoke, false);
  assert.equal(meta.body, 'body');
});

test('disable-model-invocation 同样隐藏技能', () => {
  const meta = readSkillMeta('/tmp/demo/SKILL.md', `---
name: Hidden
disable-model-invocation: true
---

body`, 'demo');
  assert.equal(meta.autoinvoke, false);
});
