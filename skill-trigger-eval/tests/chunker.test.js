import test from 'node:test';
import assert from 'node:assert/strict';

import { chunkBody, estimateTokens, stripFrontmatter } from '../plugin/chunker.js';

test('stripFrontmatter 移除 frontmatter，不破坏普通正文', () => {
  const withFrontmatter = '---\nname: Secret Name\ndescription: 不应进入匹配\n---\n\n## 适用场景\n处理发布流程。';
  assert.equal(stripFrontmatter(withFrontmatter).trim(), '## 适用场景\n处理发布流程。');
  const plain = '## 操作步骤\n1. 执行操作。';
  assert.equal(stripFrontmatter(plain), plain);
  const unclosed = '---\nname: x\n## 标题\n正文';
  assert.equal(stripFrontmatter(unclosed), unclosed);
});

test('chunkBody 按 Markdown 标题切分并加标题路径前缀', () => {
  const body = [
    '## 适用场景',
    '当需要把公司内部组件包发布到内部 npm registry 时使用本文档，内容覆盖版本号、审批与发布窗口。',
    '',
    '## 操作步骤',
    '1. 确认目标版本与发布窗口，在变更单中登记关键时间点。',
    '2. 在灰度通道验证核心指标并记录结果，确认无误后执行正式发布。',
  ].join('\n');
  const chunks = chunkBody(body, { maxTokens: 120, minTokens: 8, maxChunks: 12 });
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].heading, '适用场景');
  assert.ok(chunks[0].text.startsWith('适用场景\n'));
  assert.equal(chunks[1].heading, '操作步骤');
  assert.ok(chunks[1].text.startsWith('操作步骤\n'));
});

test('chunkBody 支持多级标题路径、忽略代码块里的井号与过滤过短块', () => {
  const body = [
    '## 发布流程',
    '### 前置条件',
    '已确认版本号、负责人、回滚方案与发布窗口，涉及生产环境时已经完成变更单审批，并具备制品库权限。',
    '```bash',
    '# 这不是标题',
    'echo deploy',
    '```',
    '### 备注',
    '太短',
  ].join('\n');
  const chunks = chunkBody(body, { maxTokens: 120, minTokens: 10 });
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0].text.includes('发布流程 > 前置条件'));
  assert.ok(chunks[0].text.includes('# 这不是标题'));
});

test('chunkBody 对超长段落切分并保留重叠、遵循 maxChunks 上限', () => {
  const longSection = Array.from({ length: 16 }, (_, i) => `第 ${i + 1} 步需要确认发布检查项、版本号、审批记录与回滚点，并通知值班同学关注监控指标。`).join('');
  const body = `## 发布检查\n${longSection}`;
  const chunks = chunkBody(body, { maxTokens: 80, overlap: 0.15, minTokens: 10, maxChunks: 12 });
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.length <= 12);
  for (const chunk of chunks) assert.ok(estimateTokens(chunk.text) <= 80 + 12, `chunk tokens=${chunk.tokens}`);
  // 重叠：前一块尾部内容应在下一块出现
  const tail = chunks[0].text.trim().slice(-12);
  assert.ok(chunks[1].text.includes(tail.slice(-8)));
  assert.deepEqual(chunkBody('   '), []);
});
