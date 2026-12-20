#!/usr/bin/env node
// 生成 VECTOR_RETRIEVAL_REPORT.md（向量检索对比评测报告）。
// 用法：node eval/vector-report.mjs [--summary results/vector-retrieval/summary.json] [--out VECTOR_RETRIEVAL_REPORT.md]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const VARIANT_LABELS = {
  'desc-control': '仅 description（只作对照，不上线）',
  'body-whole': '整篇正文压成单向量（负对照）',
  'body-chunks': '正文语义分块',
  'examples-ai': 'AI 自动生成 examples',
  'dual-ai': 'examples-ai + body-chunks 融合（主方案）',
};
const TYPE_LABELS = {
  paraphrase: '中文改写（paraphrase）',
  specific: '中文具体细节（specific）',
  english: '英文（english）',
  'cross-lingual': '中英混合（cross-lingual）',
  ood: '域外无匹配（ood）',
};
const LANG_LABELS = { zh: '中文', en: '英文', mixed: '中英混合' };

function parseArgs(argv) {
  const args = { summary: 'results/vector-retrieval/summary.json', out: 'VECTOR_RETRIEVAL_REPORT.md' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--summary') args.summary = argv[++i];
    else if (argv[i] === '--out') args.out = argv[++i];
  }
  return args;
}
function readJson(file, fallback = null) {
  try {
    if (!existsSync(resolve(ROOT, file))) return fallback;
    return JSON.parse(readFileSync(resolve(ROOT, file), 'utf8'));
  } catch {
    return fallback;
  }
}
function pct(value, digits = 1) {
  if (value === null || value === undefined) return '—';
  return `${(value * 100).toFixed(digits)}%`;
}
function num(value, digits = 4) {
  if (value === null || value === undefined) return '—';
  return Number(value).toFixed(digits).replace(/\.?0+$/, '') || '0';
}
function esc(text) {
  return String(text ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ');
}
function variantRow(name, variants) {
  const s = variants[name];
  if (!s || s.skipped) return `| \`${name}\` | ${esc(VARIANT_LABELS[name] ?? name)} | — | — | — | — | — | — |`;
  return `| \`${name}\` | ${esc(VARIANT_LABELS[name] ?? name)} | ${pct(s.test.recallAt1)} | ${pct(s.test.recallAt3)} | **${pct(s.test.recallAt5)}** | ${num(s.test.mrr, 3)} | ${pct(s.dev.recallAt5)} | ${num(s.ood.top1Max, 3)} |`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const summary = JSON.parse(readFileSync(resolve(ROOT, args.summary), 'utf8'));
  const queriesMeta = readJson('data/vector-eval/queries-meta.json', null);
  const examplesReport = readJson('data/generated/synth-examples-report.json', null);
  const initialSummary = readJson('results/vector-retrieval-v1-initial/summary.json', null);
  const variants = summary.variants;
  const dual = variants['dual-ai'];
  const singleBest = ['examples-ai', 'body-chunks']
    .map((name) => ({ name, recall5: variants[name]?.test?.recallAt5 ?? -1 }))
    .sort((a, b) => b.recall5 - a.recall5)[0];
  const desc = variants['desc-control'];
  const whole = variants['body-whole'];
  const floor = summary.floor;
  const perf = summary.performance;
  const indexInfo = summary.index;
  const counts = indexInfo.counts;
  const sourceStats = indexInfo.sourceStats ?? {};
  const buildStats = indexInfo.buildStats ?? {};
  const chosenAlpha = summary.tuning.chosenAlpha;
  const production = summary.production ?? { variant: 'dual-ai', alpha: chosenAlpha, topK: 5, minScore: floor.floor, floorInfo: floor, dualBeatsBestSingle: dual.test.recallAt5 >= singleBest.recall5, singleBestName: singleBest.name };
  const productionVariant = production.variant;
  const productionSummary = variants[productionVariant] ?? dual;
  const productionFloor = production.floorInfo ?? floor;
  const productionFloorMet = productionFloor.oodFalseMatchRate !== null && productionFloor.oodFalseMatchRate <= 0.05;
  const dualBeatsSingle = dual.test.recallAt5 >= singleBest.recall5;
  const floorMet = floor.oodFalseMatchRate !== null && floor.oodFalseMatchRate <= 0.05;
  const lines = [];

  lines.push('# 技能检索向量匹配对比评测报告');
  lines.push('');
  if (dualBeatsSingle) {
    lines.push(
      `> 结论：在同一 embedding 模型（\`${summary.embedding.model}\`，${summary.embedding.dimensions} 维）与同一查询集上，**\`dual-ai\`（AI 自动生成 examples + 正文语义分块，α=${chosenAlpha}）** 的 test recall@5 为 **${pct(dual.test.recallAt5)}**（recall@1=${pct(dual.test.recallAt1)}，recall@3=${pct(dual.test.recallAt3)}，MRR=${num(dual.test.mrr, 3)}），不低于最佳单路 \`${singleBest.name}\` 的 ${pct(singleBest.recall5)}。${floorMet ? `校准 floor=${floor.floor} 后 OOD 误匹配率 ${pct(floor.oodFalseMatchRate)}（≤5%），` : `校准 floor=${floor.floor} 后 OOD 误匹配率 ${pct(floor.oodFalseMatchRate)}（未达 ≤5%），`}匹配查询被 floor 拦截 ${floor.matchedBelowFloorCount}/${dual.all.total}（${pct(floor.matchedBelowFloorRate)}）。`,
    );
  } else {
    lines.push(
      `> 结论：在同一 embedding 模型（\`${summary.embedding.model}\`，${summary.embedding.dimensions} 维）与同一查询集上，主方案 \`dual-ai\`（α=${chosenAlpha}）的 test recall@5 为 ${pct(dual.test.recallAt5)}，**低于**符合硬约束的最佳单路 \`${singleBest.name}\` 的 **${pct(singleBest.recall5)}**；按计划的决策规则，生产配置改用单路 \`${singleBest.name}\`（等价参数 α=${production.alpha}，topK=5，recall@1=${pct(productionSummary.test.recallAt1)}、recall@3=${pct(productionSummary.test.recallAt3)}、MRR=${num(productionSummary.test.mrr, 3)}）。针对生产方案校准 floor=${productionFloor.floor} 后 OOD 误匹配率 ${pct(productionFloor.oodFalseMatchRate)}（${productionFloorMet ? '≤5%，达成' : '未达 ≤5%'}），匹配查询被 floor 拦截 ${productionFloor.matchedBelowFloorCount}/${productionSummary.all.total}（${pct(productionFloor.matchedBelowFloorRate)}）。`,
    );
  }
  lines.push('');
  lines.push(`- 生成时间：${summary.generatedAt}`);
  lines.push(`- Embedding 模型：\`${summary.embedding.model}\`，维度 ${summary.embedding.dimensions}，L2 归一化后 cosine，接口 \`${summary.embedding.baseUrl}/embeddings\``);
  lines.push(`- 技能语料：1000 个技能，正文平均约 ${sourceStats.averageBodyTokens ?? '—'} token；最终索引 ${counts.vectors} 个向量（examples ${counts.examples} + 正文块 ${counts.bodyChunks}），索引 ${(indexInfo.bytes / 1024 / 1024).toFixed(1)} MB`);
  lines.push(`- 查询集：${summary.queries.total} 条 = 匹配查询 ${summary.queries.matching}（dev ${summary.queries.dev} / test ${summary.queries.test}）+ OOD ${summary.queries.ood}（全部 test）；覆盖 10 个类目与 paraphrase / specific / english / cross-lingual 四种类型`);
  lines.push(`- 硬约束：\`name\`、\`description\`、\`triggers\`、\`tags\`、\`category\` 不进入任何匹配输入；只允许生产索引条目类型 \`example\` 与 \`body\`。\`desc-control\` 仅作评测对照，不进入生产索引 manifest`);
  lines.push('');

  lines.push('## 1. 方案对比（test 查询为主）');
  lines.push('');
  lines.push('| 变体 | 索引用什么 | recall@1 | recall@3 | recall@5 | MRR | dev recall@5 | OOD top1 最高分 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const name of ['desc-control', 'body-whole', 'body-chunks', 'examples-ai', 'dual-ai']) {
    lines.push(variantRow(name, variants));
  }
  lines.push('');
  lines.push('说明：');
  lines.push('- `recall@k` = 期望技能出现在 top-k 的匹配查询占比；`MRR` = 首个期望技能排名倒数的均值。dev 只用于选 α，test 只用于最终报告。');
  lines.push('- `desc-control` 与 `body-whole` 是评测对照（不写入生产索引）；`body-chunks`、`examples-ai`、`dual-ai` 符合硬约束。');
  lines.push(`- 相对对照：\`dual-ai\` test recall@5 对比 desc-control ${pct(desc.test.recallAt5)}、body-whole ${pct(whole.test.recallAt5)}、body-chunks ${pct(variants['body-chunks'].test.recallAt5)}、examples-ai ${pct(variants['examples-ai'].test.recallAt5)}。`);
  if (!dualBeatsSingle) {
    lines.push(`- **决策规则提示**：主方案 \`dual-ai\` 的 test recall@5 低于最佳单路 \`${singleBest.name}\`，按计划应改用单路 \`${singleBest.name}\` 并在上线配置中替换（生产变体配置见 \`variants/v2-vector-body.json\`，α=0；dual 配置保留为 \`variants/v2-vector-dual.json\`）。`);
  } else {
    lines.push('- **决策规则**：`dual-ai` 的 test recall@5 不低于所有单路最佳值，按计划采用 `dual-ai`。');
  }
  lines.push('');

  lines.push('## 2. α 调参（dev，只用于选择 α）');
  lines.push('');
  lines.push('| α | recall@1 | recall@3 | recall@5 | MRR |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const row of summary.tuning.devRows) {
    const mark = row.alpha === chosenAlpha ? ' **← 选中**' : '';
    lines.push(`| ${row.alpha}${mark} | ${pct(row.recallAt1)} | ${pct(row.recallAt3)} | ${pct(row.recallAt5)} | ${num(row.mrr, 3)} |`);
  }
  lines.push('');
  lines.push(`选择规则：${summary.tuning.rule}。最终 α = **${chosenAlpha}**，top-k = 5。`);
  if (summary.tuning.alphaGrid.includes(0.05)) {
    lines.push('');
    lines.push('说明：原计划网格 `{0.4, 0.5, 0.6, 0.7, 0.8}` 的 dev 最优落在下边界 0.4，因此在 dev 上向下补测 0.05–0.3（结果保留在 `results/vector-retrieval-v3-grid04/` 作为原网格证据）；α 仍只按 dev 规则选择，test 不参与选参。');
  }
  lines.push('');

  lines.push('## 3. 主方案 `dual-ai` 在 test 上的分组表现');
  lines.push('');
  if (productionVariant !== 'dual-ai') {
    lines.push(`> 按决策规则，生产配置改用单路 \`${productionVariant}\`（α=${production.alpha}）：test recall@1=${pct(productionSummary.test.recallAt1)}、recall@3=${pct(productionSummary.test.recallAt3)}、recall@5=${pct(productionSummary.test.recallAt5)}、MRR=${num(productionSummary.test.mrr, 3)}；其分组明细保存在 \`results/vector-retrieval/summary.json\` 的 \`variants['${productionVariant}']\`。下表为 \`dual-ai\` 主方案的分组表现，供对比分析。`);
    lines.push('');
  }
  lines.push('### 按查询类型');
  lines.push('');
  lines.push('| 类型 | 用例数 | recall@1 | recall@3 | recall@5 | MRR |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const [type, m] of Object.entries(dual.testByType)) {
    lines.push(`| ${esc(TYPE_LABELS[type] ?? type)} | ${m.total} | ${pct(m.recallAt1)} | ${pct(m.recallAt3)} | ${pct(m.recallAt5)} | ${num(m.mrr, 3)} |`);
  }
  lines.push('');
  lines.push('### 按查询语言');
  lines.push('');
  lines.push('| 语言 | 用例数 | recall@1 | recall@3 | recall@5 | MRR |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const [lang, m] of Object.entries(dual.testByLang)) {
    lines.push(`| ${esc(LANG_LABELS[lang] ?? lang)} | ${m.total} | ${pct(m.recallAt1)} | ${pct(m.recallAt3)} | ${pct(m.recallAt5)} | ${num(m.mrr, 3)} |`);
  }
  lines.push('');
  lines.push('### 按技能类目');
  lines.push('');
  lines.push('| 类目 | 用例数 | recall@1 | recall@3 | recall@5 | MRR |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const [category, m] of Object.entries(dual.testByCategory)) {
    lines.push(`| ${esc(category)} | ${m.total} | ${pct(m.recallAt1)} | ${pct(m.recallAt3)} | ${pct(m.recallAt5)} | ${num(m.mrr, 3)} |`);
  }
  lines.push('');

  lines.push('## 4. 无匹配 floor 校准（OOD 查询）');
  lines.push('');
  lines.push(`- 取 \`dual-ai\` 在 ${floor.oodCount} 条 OOD 查询上的 top1 分数，按降序排列；允许最多 ⌊5%×${floor.oodCount}⌋ = ${floor.allowedFalseMatches} 条 OOD 超过阈值。`);
  lines.push(`- **minScore floor = ${floor.floor}**：OOD 误匹配 ${floor.oodFalseMatches}/${floor.oodCount} = **${pct(floor.oodFalseMatchRate)}**（目标 ≤5%，${floorMet ? '达成' : '未达成'}）。`);
  lines.push(`- 若在插件中应用该 floor：匹配查询中 top1 低于 floor 会被判为“没有找到匹配”的比例为 ${floor.matchedBelowFloorCount}/${dual.all.total}（${pct(floor.matchedBelowFloorRate)}）。`);
  lines.push(`- OOD 查询 top1 分数（降序）：${floor.oodTop1ScoresDesc.map((value) => num(value, 4)).join('，')}`);
  if (productionVariant !== 'dual-ai') {
    lines.push(`- **生产方案按决策规则改为 \`${productionVariant}\`（α=${production.alpha}）**，单独校准得到 floor = **${productionFloor.floor}**：OOD 误匹配 ${productionFloor.oodFalseMatches}/${productionFloor.oodCount} = ${pct(productionFloor.oodFalseMatchRate)}（${productionFloorMet ? '达成 ≤5%' : '未达成'}），匹配查询被 floor 拦截 ${productionFloor.matchedBelowFloorCount}/${productionSummary.all.total}（${pct(productionFloor.matchedBelowFloorRate)}）。`);
  }
  lines.push('');
  lines.push('| 变体 | OOD 数 | top1 最低 | 中位 | P95 | 最高 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const name of ['desc-control', 'body-whole', 'body-chunks', 'examples-ai', 'dual-ai']) {
    const s = variants[name];
    if (!s || s.skipped) continue;
    lines.push(`| \`${name}\` | ${s.ood.count} | ${num(s.ood.top1Min, 3)} | ${num(s.ood.top1Median, 3)} | ${num(s.ood.top1P95, 3)} | ${num(s.ood.top1Max, 3)} |`);
  }
  lines.push('');

  lines.push('## 5. 性能、索引与构建成本');
  lines.push('');
  lines.push('| 项目 | 数值 |');
  lines.push('| --- | --- |');
  lines.push(`| 索引向量数 / 维度 | ${counts.vectors}（examples ${counts.examples} + body ${counts.bodyChunks}）/ ${summary.embedding.dimensions} |`);
  lines.push(`| 索引文件大小（vectors.f32） | ${(indexInfo.bytes / 1024 / 1024).toFixed(1)} MB |`);
  lines.push(`| 相似度检索（computeComponents + combineComponents，含全量 ${counts.vectors} 个向量） | 中位 ${perf.similarityMs.median} ms，P95 ${perf.similarityMs.p95} ms，最大 ${perf.similarityMs.max} ms |`);
  lines.push(`| Query embedding 耗时（${perf.queryEmbeddingMs.samples} 条顺序抽样，含服务往返） | 中位 ${perf.queryEmbeddingMs.median} ms，P95 ${perf.queryEmbeddingMs.p95} ms，最大 ${perf.queryEmbeddingMs.max} ms |`);
  lines.push(`| 评测阶段 embedding 请求统计 | 共 ${perf.embeddingStats.requests} 次请求，处理 ${perf.embeddingStats.texts} 条文本，重试 ${perf.embeddingStats.retries} 次 |`);
  lines.push(`| 索引构建统计（首次构建时记录） | 嵌入唯一文本 ${buildStats.embeddedUniqueTexts ?? '—'} 条，缓存命中 ${buildStats.cacheHits ?? '—'} 条，耗时 ${buildStats.buildMs ? (buildStats.buildMs / 1000).toFixed(1) + ' s' : '—'} |`);
  lines.push('');
  lines.push('全流程耗时（评测脚本内统计）：' + `${(perf.totalElapsedMs / 1000).toFixed(1)} 秒。`);
  lines.push('');

  if (initialSummary?.variants) {
    lines.push('## 5.5 评测迭代与修正');
    lines.push('');
    lines.push('第一次全量评测（结果与查询保留在 `results/vector-retrieval-v1-initial/` 与 `data/vector-eval/queries-v1-initial.jsonl`）暴露出构造问题：合成技能正文全部按 10 个类目模板渲染，同一类目下不同动作类型的技能正文高度雷同；查询生成 prompt 未要求带具体对象/动作词，产生了大量对同类技能不可区分的查询（如“上线前核对依赖版本和回滚点”可同时匹配上百个发布类技能），`examples-ai` 与 `dual-ai` 的指标被显著压低（初版 dual-ai test recall@5 = ' + pct(initialSummary.variants?.['dual-ai']?.test?.recallAt5) + '）。');
    lines.push('');
    lines.push('修正措施（全部自动执行、无人工标注）：');
    lines.push('1. **语料**：970 个合成技能改为按 10 类动作（标准操作流程、上线检查清单、故障排查手册、权限申请指南、配置变更规范、数据备份与恢复策略、性能优化检查表、监控告警配置标准、评审与验收规范、常见问题与最佳实践）渲染各自的正文步骤、术语与注意事项，并合并类目前置条件/术语/参考；30 个核心技能保留精细正文。');
    lines.push('2. **生成 prompt**：`examples` 与查询集生成都要求每条带具体对象名、系统名、组件名、动作类型或术语，避免只复述通用步骤；查询与 examples 仍为独立调用并做重叠过滤。');
    lines.push('3. **重新生成与评测**：重新全自动生成 970 个合成技能的 examples、全部查询（旧缓存移至 `data/generated/queries-v1-initial/`）、重建向量索引并重跑对比评测。以下第 1–5 节均为修正后的最终结果；初版仅作为迭代证据保留。');
    lines.push('');
    lines.push('| 变体 | 初版 test recall@5（已废弃） | 最终 test recall@5 |');
    lines.push('| --- | --- | --- |');
    for (const name of ['desc-control', 'body-whole', 'body-chunks', 'examples-ai', 'dual-ai']) {
      lines.push(`| \`${name}\` | ${pct(initialSummary.variants?.[name]?.test?.recallAt5)} | ${pct(variants?.[name]?.test?.recallAt5)} |`);
    }
    lines.push('');
  }

  lines.push('## 6. 方案与数据说明');
  lines.push('');
  lines.push('- **目标侧索引（生产约束内）**：');
  lines.push('  - `examples`：每个技能 5–8 条用户请求例句，全部由离线 LLM **只读正文**自动生成（无人工编写路径）；自动质检（条数/长度/去重/禁套话/不含技能名/与正文 3-gram 包含率 ≤0.75）、按正文 hash 缓存失效。');
  lines.push('  - `body`：`SKILL.md` 正文剥离 frontmatter 后按 Markdown 标题切分（块目标约 200–400 token、15% 重叠、过短块过滤、最多 12 块），块前加标题路径。');
  lines.push('  - 匹配：`S_ex = max cos(q, example)`，`S_body = max cos(q, body chunk)`；两路都有时 `score = α·S_ex + (1-α)·S_body`；只有一路时直接用该路。top-k=5。');
  lines.push('- **Query 侧**：模型传入的 `query`（或宿主按最近用户消息得到）截断至 512 字符，用同一个 embedding 模型向量化；两侧 L2 归一化后点积。');
  lines.push('- **查询集**：60 个技能（每类目 6 个，精选 + 合成）× 2 条 = 120 条匹配查询：A 都是中文改写（paraphrase）；B 按技能轮换 specific / english / cross-lingual。dev/test 按技能 40%/60% 划分（同一技能的两条查询在同一 split）；OOD 25 条覆盖日常闲聊、通用编程、通识问答等域外主题。查询与 examples 独立生成、不同 prompt，自动过滤与 examples 3-gram Jaccard > 0.6 的重复。');
  lines.push('- **对照组**：`desc-control` 只把 description 嵌入成一个向量（验证“描述基线有多强”，违反硬约束，仅评测对照）；`body-whole` 把整篇正文去 frontmatter 后压成一个向量（验证分块必要性）；两者都不进入生产索引 manifest。');
  lines.push('- **语料构造**：1000 个技能 = 30 个精细技能 + 970 个合成技能；970 个合成技能按 10 个类目（发布与部署、合规与安全、数据平台、测试与质量、前端与规范、后端与架构、运维与故障、文档与知识、产品与需求、内部系统与流程）× 10 类动作（标准操作流程、上线检查清单、故障排查手册、权限申请指南、配置变更规范、数据备份与恢复策略、性能优化检查表、监控告警配置标准、评审与验收规范、常见问题与最佳实践）交叉生成，正文由脚本按类目 + 动作模板渲染为适用场景/前置条件/步骤/术语/注意事项/参考。检索评测不使用技能名称/描述作为匹配特征；元数据仅用于语料生成与候选展示。');
  lines.push('');

  lines.push('## 7. 局限与结论');
  lines.push('');
  lines.push('- **结论**：');
  lines.push(`  1. 在符合硬约束的三种方案中，\`dual-ai\` test recall@5 = ${pct(dual.test.recallAt5)}（${Math.round(dual.test.recallAt5 * dual.test.total)}/${dual.test.total}），对比 \`examples-ai\` ${pct(variants['examples-ai'].test.recallAt5)}、\`body-chunks\` ${pct(variants['body-chunks'].test.recallAt5)}、\`body-whole\` ${pct(whole.test.recallAt5)}、\`desc-control\` ${pct(desc.test.recallAt5)}；${dualBeatsSingle ? '双路不低于所有单路，按决策规则采用双路。' : `双路未超过最佳符合硬约束的单路 \`${productionVariant}\`，按计划决策规则生产配置改用单路 \`${productionVariant}\`（α=${production.alpha}，recall@5=${pct(productionSummary.test.recallAt5)}），且未达到“双路 recall@5 不低于所有单路最佳值”的原定验收目标。`}`);
  lines.push(`  2. 生产方案（\`${productionVariant}\`）校准后 floor=${productionFloor.floor} 时 OOD 误匹配率 ${pct(productionFloor.oodFalseMatchRate)}（≤5% ${productionFloorMet ? '达成' : '未达成'}）；匹配查询被 floor 拦截 ${productionFloor.matchedBelowFloorCount}/${productionSummary.all.total}（${pct(productionFloor.matchedBelowFloorRate)}）。dual-ai 自身 floor=${floor.floor} 时 OOD 误匹配率 ${pct(floor.oodFalseMatchRate)}。`);
  lines.push(`  3. 性能：相似度检索 P95 = ${perf.similarityMs.p95} ms（≤300 ms 目标 ${perf.similarityMs.p95 <= 300 ? '达成' : '未达成'}，不含 embedding API 网络耗时）；query embedding 抽样 P95 = ${perf.queryEmbeddingMs.p95} ms。`);
  lines.push('- **局限**：');
  lines.push('  - 单一 embedding 模型（`' + summary.embedding.model + '`，' + summary.embedding.dimensions + ' 维），未对比其他模型或更高维度；α、floor 需随模型重校准。');
  lines.push('  - 语料为合成数据（970 个合成技能按类目 + 动作模板渲染，30 个核心技能正文更精细）；结论不代表真实业务技能正文上的绝对召回率，需在真实技能集上复测。');
  lines.push('  - 查询集与 examples 均由 LLM 自动生成（不同 prompt、独立调用并做重叠过滤），没有人工盲标；得分偏乐观的风险存在。');
  lines.push('  - 仅评测单轮检索匹配，未覆盖多轮 query 改写、真实用户缩写/错别字、跨技能复合任务、重排（rerank）与 BM25 混合（计划中列为后续可选扩展）。');
  const isLocalEmbedding = /localhost|127\.0\.0\.1/.test(String(summary.embedding.baseUrl ?? ''));
  lines.push(isLocalEmbedding
    ? '  - 最终索引与评测使用本机 OpenAI 兼容 embedding 服务（`scripts/local-embedding-server.py` + 本地 Qwen3-Embedding-0.6B 模型）；query embedding 延迟包含本机推理耗时，与远程 API 网络耗时不可直接比较。'
    : '  - Embedding 调用经过远程 OpenCode 推理接口，延迟受网络波动影响；索引向量的生成成本按 usage 计费（Go/余额）。');
  lines.push('');

  lines.push('## 8. 复现命令与产物');
  lines.push('');
  lines.push('```bash');
  lines.push('cd ' + ROOT);
  lines.push('node scripts/build-vector-corpus.mjs');
  lines.push('# 可选：若使用本机 embedding 服务，先启动 scripts/local-embedding-server.py 并设置 EMBEDDING_BASE_URL / EMBEDDING_MODEL / EMBEDDING_DIMENSIONS');
  lines.push('LLM_TRANSPORT=cli LLM_MODEL=opencode-go/deepseek-v4.1-flash-fast node scripts/synth-examples.mjs --batch-size 8 --concurrency 3  # 仅用 DeepSeek V4.1 Flash 全自动生成 examples');
  lines.push('LLM_TRANSPORT=cli LLM_MODEL=opencode-go/deepseek-v4.1-flash-fast node scripts/build-vector-queries.mjs  # 全自动生成查询集与 OOD 查询');
  lines.push('node scripts/build-vector-index.mjs                  # 构建向量索引 + manifest + embed 缓存');
  lines.push('node eval/run-retrieval-eval.mjs --alpha-grid 0.05,0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8  # 对比评测 + dev 选 α + 决策规则 + floor 校准');
  lines.push('node eval/vector-report.mjs                          # 生成本报告');
  lines.push('node --test "tests/**/*.test.js"');
  lines.push('```');
  lines.push('');
  lines.push('- `data/vector-corpus.json`：1000 个技能的丰富正文语料（examples 已回填 AI 生成结果）');
  lines.push('- `data/generated/examples/*.json`：每个技能 AI 生成的 examples 与质检元数据（按 bodyHash 缓存）');
  lines.push('- `data/generated/synth-examples-report.json`：examples 合成统计与失败/告警');
  lines.push('- `data/vector-eval/queries.jsonl` / `queries-meta.json`：留出查询集与生成元数据');
  lines.push('- `data/index/meta.json` / `vectors.f32` / `embed-cache.json`：生产向量索引、manifest、embedding 缓存');
  lines.push('- `results/vector-retrieval/summary.json` / `query-results.jsonl` / `recommended.json` / `eval.log`：评测汇总、逐查询原始排名、推荐配置与日志');
  lines.push('- `variants/v2-vector-dual.json` / `variants/v2-vector-body.json`：触发回归配置（主方案 dual 与决策后采用单路 body；两者仅 `retrieval` 参数不同）');
  lines.push('- `VECTOR_RETRIEVAL_REPORT.md`：本报告');
  lines.push('');

  if (queriesMeta) {
    lines.push('## 附录 A：查询生成元数据');
    lines.push('');
    const qModels = queriesMeta.stats?.models ? Object.entries(queriesMeta.stats.models).map(([m, c]) => `\`${m}\` × ${c}`).join('、') : `\`${queriesMeta.model}\``;
    lines.push(`- 查询合成模型（全部为 DeepSeek V4.1 Flash 通道）：${qModels}；生成时间：${queriesMeta.generatedAt}`);
    lines.push(`- 计数：${JSON.stringify(queriesMeta.counts)}`);
    lines.push(`- 失败/不完整：${(queriesMeta.failures ?? []).length} 条`);
    lines.push('');
  }
  if (examplesReport) {
    lines.push('## 附录 B：Examples 全自动合成统计');
    lines.push('');
    const eModels = examplesReport.models ? Object.entries(examplesReport.models).map(([m, c]) => `\`${m}\` × ${c}`).join('、') : `\`${examplesReport.model}\``;
    lines.push(`- 模型（全部为 DeepSeek V4.1 Flash 通道）：${eModels}；总目标：${examplesReport.targets}；缓存命中：${examplesReport.cached}；本次新生成：${examplesReport.generated}；历史生成尝试：${examplesReport.totalAttempts ?? examplesReport.totalCalls}；警告/失败：${(examplesReport.failures ?? []).length}`);
    const tokenNote = (examplesReport.totalPromptTokens ?? 0) + (examplesReport.totalCompletionTokens ?? 0) > 0
      ? `；prompt/completion tokens：${examplesReport.totalPromptTokens}/${examplesReport.totalCompletionTokens}`
      : '；本次汇总命令全部命中缓存，未产生新 token';
    lines.push(`- 合格（≥5 条）的技能数：${examplesReport.counts?.withAtLeast5 ?? '—'}${tokenNote}`);
    lines.push('');
  }

  const outPath = resolve(ROOT, args.out);
  writeFileSync(outPath, `${lines.join('\n')}\n`);
  console.log(`已生成向量检索报告: ${outPath}`);
}

main();
