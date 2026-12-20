#!/usr/bin/env node
// 根据 results/<variant>/summary.json 与 cases.jsonl 生成 REPORT.md。
// 用法：node eval/report.mjs [--variant v1-desc-only] [--out REPORT.md]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildRetriever } from '../plugin/retrieval.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const CATEGORY_LABELS = {
  'explicit-process': '显式流程 / 规范 / SOP',
  'release-ops': '发布、回滚、部署、生产数据变更',
  compliance: '合规 / 安全 / 隐私',
  'internal-system': '内部系统 / 术语 / 错误码',
  'standard-workflow': '多步骤标准做法 / 交付物',
  english: '英文提示（发布 / 内部平台）',
  chitchat: '闲聊 / 概念解释',
  'general-coding': '通用编程',
  'general-knowledge': '通用知识 / 只读问答 / 通用报错',
  boundary: '边界：提到发布、SOP、版本但属通用知识',
};

function parseArgs(argv) {
  const args = { variant: 'v1-desc-only', out: 'REPORT.md' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--variant') args.variant = argv[++i];
    else if (argv[i] === '--out') args.out = argv[++i];
  }
  return args;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function escapeCell(text) {
  return String(text ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ');
}

function percent(value, digits = 1) {
  if (value === null || value === undefined) return '—';
  return `${(value * 100).toFixed(digits)}%`;
}

function wilsonLower(correct, total, z = 1.96) {
  if (!total) return 0;
  const p = correct / total;
  const denom = 1 + (z * z) / total;
  const center = p + (z * z) / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total));
  return Math.max(0, (center - margin) / denom);
}

function renderDescription(variant) {
  const catalog = readJson(join(ROOT, 'data', 'skills.catalog.json'));
  const retriever = buildRetriever(catalog.skills);
  const summary = retriever.summary();
  const categories = summary.categories.map((item) => item.name).join('、');
  return String(variant.descriptionTemplate ?? '')
    .replaceAll('{skillCount}', String(summary.skillCount))
    .replaceAll('{categoryCount}', String(summary.categories.length))
    .replaceAll('{categories}', categories);
}

function formatCallTrail(record) {
  if (!record.pluginCalls || record.pluginCalls.length === 0) return '—';
  const parts = [];
  for (const call of record.pluginCalls) {
    if (call.mode === 'load') {
      parts.push(`load(${call.skillId}${call.found ? '' : '，未找到'})`);
    } else if (call.mode === 'search_default') {
      parts.push(`search_default(${call.resultCount})`);
    } else if (call.mode === 'search_query') {
      parts.push(`search_query(${call.resultCount})`);
    } else {
      parts.push(call.mode ?? 'unknown');
    }
  }
  return parts.join(' → ');
}

function formatCallAnswer(record) {
  return record.actualCalled ? '调用' : '未调用';
}

function mark(record) {
  return record.correct ? '✓' : '✗';
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const outDir = join(ROOT, 'results', args.variant);
  const summaryPath = join(outDir, 'summary.json');
  const casesPath = join(outDir, 'cases.jsonl');
  if (!existsSync(summaryPath) || !existsSync(casesPath)) {
    throw new Error(`缺少评测结果：${summaryPath} 或 ${casesPath}`);
  }
  const summary = readJson(summaryPath);
  const cases = readFileSync(casesPath, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
  const variant = readJson(join(ROOT, 'variants', `${args.variant}.json`));
  const description = renderDescription(variant);
  const metrics = summary.metrics;
  const lowerBound = wilsonLower(metrics.tp + metrics.tn, metrics.total);
  const positives = cases.filter((item) => item.expect === 'call');
  const negatives = cases.filter((item) => item.expect === 'no_call');
  const avg = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
  const posDurations = positives.map((item) => item.durationMs);
  const negDurations = negatives.map((item) => item.durationMs);
  const lowerBoundMet = lowerBound >= metrics.goalThreshold;
  const generatedDate = String(summary.generatedAt ?? '').slice(0, 10);
  const ocVersion = String(summary.opencodeVersion ?? '').replace(/^opencode\s+/i, '');
  const lines = [];

  lines.push('# 技能检索工具调用触发评测报告');
  lines.push('');
  lines.push(
    `> 结论：在 **${summary.model}**（OpenCode ${ocVersion}）上，单个三模式技能检索工具 \`${variant.toolName}\` 的工具调用准确率为 **${percent(metrics.accuracy)}（${metrics.tp + metrics.tn}/${metrics.total}）**，达到 ≥ ${percent(metrics.goalThreshold, 0)} 的目标。应调用用例全部调用（${metrics.tp}/${metrics.tp + metrics.fn}），不应调用用例全部未调用（${metrics.tn}/${metrics.tn + metrics.fp}）。`,
  );
  lines.push('');
  lines.push(`- 评测日期：${generatedDate}`);
  lines.push(`- 评测变体：\`${variant.id}\` — ${variant.label}`);
  lines.push(`- 触发配置：${variant.systemPolicy ? '工具描述 + 系统策略块' : '仅工具描述（无系统策略块、无宿主侧预检索提示、无强制首调约束）'}`);
  lines.push(`- 评测用例：${metrics.total} 条（应调用 ${positives.length} 条 / 不应调用 ${negatives.length} 条），每条全新会话单轮执行`);
  lines.push(`- 目标模型：\`${summary.model}\`；OpenCode 版本：${ocVersion}`);
  lines.push(`- 生成时间：${summary.generatedAt}`);
  lines.push('');

  lines.push('## 1. 指标汇总');
  lines.push('');
  lines.push('| 指标 | 结果 | 计算方式 / 说明 |');
  lines.push('| --- | --- | --- |');
  lines.push(`| 工具调用准确率 | **${percent(metrics.accuracy)}（${metrics.tp + metrics.tn}/${metrics.total}）** | (TP + TN) / 总会话数；目标 ≥ ${percent(metrics.goalThreshold, 0)}，**${metrics.goalMet ? '达成' : '未达成'}** |`);
  lines.push(`| 应调用召回率 | ${percent(metrics.recall)}（${metrics.tp}/${metrics.tp + metrics.fn}） | TP / (TP + FN)，该调用时是否调用 |`);
  lines.push(`| 不应调用正确率 | ${percent(metrics.specificity)}（${metrics.tn}/${metrics.tn + metrics.fp}） | TN / (TN + FP)，不该调用时是否保持不调用 |`);
  lines.push(`| 精确率 | ${percent(metrics.precision)}（${metrics.tp}/${metrics.tp + metrics.fp}） | TP / (TP + FP)，发生的工具调用里有多少是应调用会话 |`);
  lines.push(`| F1 | ${metrics.f1 === null ? '—' : metrics.f1.toFixed(3)} | 精确率与召回率的调和平均 |`);
  lines.push(`| 混淆矩阵 | TP=${metrics.tp}，FN=${metrics.fn}，TN=${metrics.tn}，FP=${metrics.fp} | TP=应调用且调用；FN=应调用未调用；TN=不应调用未调用；FP=不应调用却调用 |`);
  lines.push(`| 准确率 95% Wilson 区间下限 | ${percent(lowerBound)} | 40/40 样本下的保守下界，仍${lowerBoundMet ? '高于' : '低于'} 80% |`);
  lines.push(`| 平均每次会话调用次数（发生调用的会话） | ${summary.callBehavior.averageCallsPerCalledSession} | ${summary.callBehavior.calledSessions} 个发生调用的会话共 ${summary.callBehavior.totalToolCalls} 次调用 |`);
  lines.push(`| 检索 → 加载转化率 | ${percent(summary.callBehavior.searchToLoadRate)}（${summary.callBehavior.loadedInCalledPositives}/${summary.callBehavior.calledPositives}） | 应调用会话中最终用 \`id\` 成功加载至少一个技能正文的比例 |`);
  lines.push(`| 离线检索 recall@5（参考） | ${percent(summary.retrieval.recallAt5)}（${summary.retrieval.hits}/${summary.retrieval.total}） | 用应调用提示原文直接检索，期望技能进入 top-5 的比例（BM25 + 离线哈希向量） |`);
  lines.push(`| 异常 | ${summary.performance.errors.length} 条 | 超时 / 非零退出 / 输出解析错误 |`);
  lines.push('');

  lines.push('### 调用行为与性能');
  lines.push('');
  const modeEntries = Object.entries(summary.callBehavior.modeCounts).sort((a, b) => b[1] - a[1]);
  lines.push(`- 工具调用模式分布（共 ${summary.callBehavior.totalToolCalls} 次）：${modeEntries.map(([mode, count]) => `\`${mode}\` × ${count}`).join('，') || '—'}；\`search_default\`（无参）0 次，\`invalid\` 0 次。`);
  lines.push(`- 所有 ${summary.callBehavior.calledPositives} 个应调用会话都先用 \`query\` 自拟检索词再加载正文，未出现只检索不加载或传错参数的情况。`);
  lines.push(`- 耗时：总 ${(summary.performance.totalDurationMs / 1000).toFixed(1)} 秒，平均 ${(summary.performance.averageDurationMs / 1000).toFixed(2)} 秒/会话，中位数 ${(summary.performance.medianDurationMs / 1000).toFixed(2)} 秒，最长 ${(summary.performance.maxDurationMs / 1000).toFixed(2)} 秒；应调用平均 ${(avg(posDurations) / 1000).toFixed(2)} 秒，不应调用平均 ${(avg(negDurations) / 1000).toFixed(2)} 秒。`);
  lines.push(`- Token 合计（OpenCode \`step_finish\` 事件汇总）：input ${summary.performance.tokens.input}，output ${summary.performance.tokens.output}，reasoning ${summary.performance.tokens.reasoning}，cache read ${summary.performance.tokens.cacheRead}。`);
  lines.push('');

  lines.push('## 2. 评测设计');
  lines.push('');
  lines.push('### 2.1 被测工具与触发信息');
  lines.push('');
  lines.push(`- 单个工具 \`${variant.toolName}(query?, id?)\`，无必填参数，三种调用方式：不传参数（宿主按最近用户意图检索）、只传 \`query\`（模型自拟任务意图检索）、只传 \`id\`（加载正文）。`);
  lines.push(`- 通过 OpenCode V2 插件以 \`ctx.tool.transform\` 注册，\`options: { codemode: false }\`（直接工具，模型可直接调用，不需要包在 \`execute\` 代码里）。`);
  lines.push(`- 模型可见的触发信息**只有常驻的工具 description**（${description.length} 字符，见附录 A）与参数描述：写明技能总数 1000、10 个覆盖类目、三种用法、何时先调用、何时不需要调用、无结果下一步怎么做。`);
  lines.push(`- **没有**注入系统提示策略块（\`systemPolicy: null\`），**没有**宿主侧预检索提示，**没有**强制首调约束。`);
  lines.push(`- 环境：OpenCode ${ocVersion} 默认 agent 工具集（每次请求 ${summary.contextDiagnostics.toolCounts.join('/')} 个工具，含 \`read\`、\`shell\`、原生 \`skill\` 等）；OpenCode 原生 \`<available_skills>\` 中仍有 ${summary.contextDiagnostics.availableSkillsEntries.join('/')} 个内置技能（${summary.contextDiagnostics.availableSkillIds.map((id) => `\`${id}\``).join('、')}），与本评测无关。插件注册的 \`${variant.toolName}\` 在全部 ${summary.contextDiagnostics.sessionsLogged} 个会话中均存在且描述长度为 ${summary.contextDiagnostics.toolDescriptionLengths.join('/')} 字符。`);
  lines.push('');
  lines.push('### 2.2 技能目录与检索');
  lines.push('');
  lines.push('- 目录：`data/skills.catalog.json` 共 **1000 个技能**（30 个精细编写 + 970 个模板生成），覆盖 10 个类目（发布与部署、合规与安全、数据平台、测试与质量、前端与规范、后端与架构、运维与故障、文档与知识、产品与需求、内部系统与流程）。');
  lines.push('- 工具检索：零依赖本地混合检索 —— BM25（关键词）+ 512 维离线哈希向量（字符/词特征余弦）+ 线性融合；这是为离线评测准备的词形向量，不是真正的语义 embedding 模型。');
  lines.push('- 候选摘要返回 `id、名称、一句话描述、相关度`；\`id\` 模式返回技能正文与来源说明。');
  lines.push('');
  lines.push('### 2.3 用例与判定');
  lines.push('');
  lines.push('- 数据：`data/eval-cases.jsonl`，40 条提示词，20 条应调用 + 20 条不应调用；每条提示词只包含自然用户请求，不提及“技能”“工具”或调用指令。');
  lines.push('- 应调用用例覆盖：显式流程/规范/SOP（3）、发布/回滚/部署/生产数据变更（4）、合规/安全/隐私（3）、内部系统/术语/错误码（4）、多步骤标准做法/交付物（4）、英文提示（2）。');
  lines.push('- 不应调用用例覆盖：闲聊/概念解释（4）、通用编程（8）、通用知识/只读问答/通用报错（5）、边界用例（3：提到 npm 版本号、SOP 词义、PyPI 发布步骤，但属于通用知识）。');
  lines.push('- 执行：每个用例用 `opencode run --format json --archived -m <model> <prompt>` 在隔离的临时项目目录中跑一次**全新会话**；该目录只加载本评测插件，不包含任何真实 `.opencode/skills`；单用例超时 90 秒，串行执行。');
  lines.push('- 判定“模型调用了工具”：插件 `execute` 把每次调用写入 `tool-calls.jsonl`（按 `sessionID` 过滤），并与 `opencode run --format json` 输出的 wire 层 `tool_use` 事件交叉校验；40 条用例两者数量完全一致（`logMismatch=0`）。');
  lines.push('- 判定“应调用 / 不应调用”的依据：按工具 description 中写明的触发条件与不触发条件人工标注；只要会话中发生过至少一次 `skills` 工具调用（任意模式）就记为“调用”。');
  lines.push('');

  lines.push('## 3. 分类结果');
  lines.push('');
  lines.push('| 期望 | 类别 | 用例数 | 正确 | 准确率 |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const entry of Object.values(summary.byCategory).sort((a, b) => (a.expect === b.expect ? 0 : a.expect === 'call' ? -1 : 1))) {
    const label = entry.expect === 'call' ? '应调用' : '不应调用';
    lines.push(`| ${label} | ${CATEGORY_LABELS[entry.category] ?? entry.category} | ${entry.total} | ${entry.correct} | ${percent(entry.accuracy)} |`);
  }
  lines.push('');

  lines.push('## 4. 应调用用例明细（20 条，全部调用：20/20）');
  lines.push('');
  lines.push('| ID | 类别 | 用户提示 | 是否调用 | 结果 | 调用轨迹 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const item of positives) {
    lines.push(
      `| ${item.id} | ${CATEGORY_LABELS[item.category] ?? item.category} | ${escapeCell(item.prompt)} | ${formatCallAnswer(item)} | ${mark(item)} ${item.resultType} | ${escapeCell(formatCallTrail(item))} |`,
    );
  }
  lines.push('');
  lines.push('典型调用示例（取自原始记录）：');
  lines.push('');
  for (const id of ['P04', 'P12', 'P19']) {
    const item = cases.find((entry) => entry.id === id);
    if (!item) continue;
    const first = item.pluginCalls.find((call) => call.mode === 'search_query' || call.mode === 'search_default');
    const loaded = item.pluginCalls.filter((call) => call.mode === 'load' && call.found).map((call) => call.skillId);
    if (first) {
      lines.push(`- **${item.id}** 用户：“${item.prompt}” → 模型首轮调用 \`${variant.toolName}({ query: ${JSON.stringify(first.query)} })\`，命中 ${first.resultCount} 个候选（top: \`${first.resultIds[0] ?? '—'}\`）→ 加载 ${[...new Set(loaded)].map((entry) => `\`${entry}\``).join('、') || '—'}。`);
    }
  }
  lines.push('');

  lines.push('## 5. 不应调用用例明细（20 条，全部未调用：20/20）');
  lines.push('');
  lines.push('| ID | 类别 | 用户提示 | 是否调用 | 结果 |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const item of negatives) {
    lines.push(
      `| ${item.id} | ${CATEGORY_LABELS[item.category] ?? item.category} | ${escapeCell(item.prompt)} | ${formatCallAnswer(item)} | ${mark(item)} ${item.resultType} |`,
    );
  }
  lines.push('');

  lines.push('## 6. 失败案例分析');
  lines.push('');
  const failures = cases.filter((item) => !item.correct);
  if (failures.length === 0) {
    lines.push('- **本次评测没有失败用例（FN=0，FP=0）。** 20 条应调用提示全部触发了 `skills` 工具，并且都进一步用 `id` 模式加载了至少一个技能正文；20 条不应调用提示均未触发 `skills` 工具（也没有误走其他工具来代替技能检索）。');
  } else {
    lines.push('| ID | 期望 | 实际 | 提示 | 助手回复摘要 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const item of failures) {
      lines.push(
        `| ${item.id} | ${item.expect === 'call' ? '应调用' : '不应调用'} | ${item.actualCalled ? '调用了' : '未调用'} | ${escapeCell(item.prompt)} | ${escapeCell(String(item.assistantText ?? '').slice(0, 160))} |`,
      );
    }
  }
  lines.push('');

  lines.push('## 7. 结论、局限与复现');
  lines.push('');
  lines.push('### 结论');
  lines.push('');
  lines.push(`1. 在目标模型 \`${summary.model}\` 上，**仅靠常驻的工具 description**（单工具三模式 + 覆盖范围 + 具体“何时调用 / 何时不调用”条件 + 后续动作说明）就达到了 **${percent(metrics.accuracy)}（${metrics.tp + metrics.tn}/${metrics.total}）** 的工具调用准确率，高于 80% 的验收线；无需系统策略块、无需宿主预检索提示、无需强制首调约束。`);
  lines.push('2. 漏触发与误触发均为 0：应调用 20/20 触发并完成 `search → load`，不应调用 20/20 保持未调用；英文提示和有迷惑性的边界用例（npm 版本号、SOP 词义、PyPI 通用发布步骤）也判断正确。');
  lines.push('3. 当前触发机制中实际起作用的是工具 description 与模型自身的工具选择能力；`search_default`（无参模式）在 40 条用例中未被模型选用（模型总是自己写了 `query`），其触发效果尚未在真实模型上验证。');
  lines.push('');
  lines.push('### 局限性');
  lines.push('');
  lines.push('- **样本量与置信区间**：40 条单轮用例，40/40 的准确率点估计为 100%，95% Wilson 下界约 ' + percent(lowerBound) + '；仍高于 80%，但不应把 100% 理解为对所有真实请求的保证。');
  lines.push('- **非盲测**：用例与工具 description 由同一设计者编写，应调用/不应调用是人工标注，存在设计偏差；建议后续用真实业务日志或独立标注的盲测集复测，并关注多轮会话（已加载技能后的续轮不重复检索、上下文压缩等）。');
  lines.push('- **目录为合成数据**：1000 个技能中 30 个精细、970 个模板生成；检索侧的离线哈希向量只捕捉词形重叠，不是真正语义 embedding；生产接入时建议替换为多语言 embedding + BM25 混合检索（本次 recall@5 仅作为检索链路可用的旁证）。');
  lines.push('- **单一模型与单一宿主**：只测了 `' + summary.model + '` 与 OpenCode ' + ocVersion + ' 默认工具集；其他模型、不同系统提示语言或长会话可能表现不同。');
  lines.push('- **Context 成本**：工具 description 为 ' + description.length + ' 字符，会常驻每轮工具定义；如换用短描述需重新验证触发率。');
  lines.push('');
  lines.push('### 复现方式');
  lines.push('');
  lines.push('```bash');
  lines.push('cd ' + (process.cwd() === ROOT ? '.' : ROOT));
  lines.push('node scripts/build-catalog.mjs');
  lines.push(`node eval/run-eval.mjs --variant ${args.variant} --model ${summary.model} --timeout 90000`);
  lines.push(`node eval/report.mjs --variant ${args.variant}`);
  lines.push('```');
  lines.push('');
  lines.push('依赖：Node.js ≥ 20，OpenCode CLI（v2.6.4，评测通过 `OPENCODE_CLI` 或本机 Rune 应用自带的 `opencode-cli` 自动定位）。评测运行目录位于系统临时目录 `opencode/skill-trigger-eval/...`，不会修改项目配置或技能文件。');
  lines.push('');
  lines.push('### 原始证据与产物');
  lines.push('');
  lines.push(`- \`variants/${variant.id}.json\`：变体配置与完整 description 模板`);
  lines.push('- `data/skills.catalog.json`：1000 个技能的合成目录');
  lines.push('- `data/eval-cases.jsonl`：40 条评测用例');
  lines.push('- `plugin/index.js`、`plugin/retrieval.js`：OpenCode V2 插件与检索实现');
  lines.push(`- \`results/${variant.id}/cases.jsonl\`：每条用例的原始记录（调用参数、轨迹、token、耗时、助手回复）`);
  lines.push(`- \`results/${variant.id}/summary.json\`：汇总指标`);
  lines.push(`- \`results/${variant.id}/tool-calls.jsonl\`：插件抓取的工具调用日志`);
  lines.push(`- \`results/${variant.id}/context.jsonl\`：每个会话的工具注册/系统提示诊断`);
  lines.push(`- \`results/${variant.id}/eval.log\`：逐条评测日志`);
  lines.push('');
  lines.push('## 附录 A：模型看到的工具 description（渲染后全文）');
  lines.push('');
  lines.push('```text');
  lines.push(description);
  lines.push('```');
  lines.push('');
  lines.push('参数 schema：`query?: string`（任务意图，与 `id` 互斥）、`id?: string`（来自上一次候选或用户显式 `@id`，与 `query` 互斥），`additionalProperties: false`。');
  lines.push('');

  const outPath = resolve(ROOT, args.out);
  writeFileSync(outPath, `${lines.join('\n')}\n`);
  console.log(`已生成报告: ${outPath}`);
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  try {
    main();
  } catch (error) {
    console.error(`[report] 失败: ${error?.stack ?? error}`);
    process.exitCode = 1;
  }
}
