# 技能检索向量匹配对比评测报告

> 本文是历史对比，当前生产方向是 examples-only。

> 结论：在同一 embedding 模型（`Qwen3-Embedding-0.6B`，1024 维）与同一查询集上，主方案 `dual-ai`（α=0.05）的 test recall@5 为 91.7%，**低于**符合硬约束的最佳单路 `body-chunks` 的 **95.8%**；按计划的决策规则，生产配置改用单路 `body-chunks`（等价参数 α=0，topK=5，recall@1=90.3%、recall@3=91.7%、MRR=0.922）。针对生产方案校准 floor=0.4504 后 OOD 误匹配率 4.0%（≤5%，达成），匹配查询被 floor 拦截 0/120（0.0%）。

- 生成时间：2026-12-20T12:13:45.518Z
- Embedding 模型：`Qwen3-Embedding-0.6B`，维度 1024，L2 归一化后 cosine，接口 `http://127.0.0.1:8766/v1/embeddings`
- 技能语料：1000 个技能，正文平均约 366 token；最终索引 11825 个向量（examples 5825 + 正文块 6000），索引 46.2 MB
- 查询集：145 条 = 匹配查询 120（dev 48 / test 72）+ OOD 25（全部 test）；覆盖 10 个类目与 paraphrase / specific / english / cross-lingual 四种类型
- 硬约束：`name`、`description`、`triggers`、`tags`、`category` 不进入任何匹配输入；只允许生产索引条目类型 `example` 与 `body`。`desc-control` 仅作评测对照，不进入生产索引 manifest

## 1. 方案对比（test 查询为主）

| 变体 | 索引用什么 | recall@1 | recall@3 | recall@5 | MRR | dev recall@5 | OOD top1 最高分 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `desc-control` | 仅 description（只作对照，不上线） | 93.1% | 97.2% | **97.2%** | 0.952 | 97.9% | 0.507 |
| `body-whole` | 整篇正文压成单向量（负对照） | 94.4% | 94.4% | **94.4%** | 0.947 | 97.9% | 0.365 |
| `body-chunks` | 正文语义分块 | 90.3% | 91.7% | **95.8%** | 0.922 | 93.8% | 0.492 |
| `examples-ai` | AI 自动生成 examples | 65.3% | 79.2% | **80.6%** | 0.727 | 81.3% | 0.62 |
| `dual-ai` | examples-ai + body-chunks 融合（主方案） | 90.3% | 91.7% | **91.7%** | 0.916 | 97.9% | 0.496 |

说明：
- `recall@k` = 期望技能出现在 top-k 的匹配查询占比；`MRR` = 首个期望技能排名倒数的均值。dev 只用于选 α，test 只用于最终报告。
- `desc-control` 与 `body-whole` 是评测对照（不写入生产索引）；`body-chunks`、`examples-ai`、`dual-ai` 符合硬约束。
- 相对对照：`dual-ai` test recall@5 对比 desc-control 97.2%、body-whole 94.4%、body-chunks 95.8%、examples-ai 80.6%。
- **决策规则提示**：主方案 `dual-ai` 的 test recall@5 低于最佳单路 `body-chunks`，按计划应改用单路 `body-chunks` 并在上线配置中替换（生产变体配置见 `variants/v2-vector-body.json`，α=0；dual 配置保留为 `variants/v2-vector-dual.json`）。

## 2. α 调参（dev，只用于选择 α）

| α | recall@1 | recall@3 | recall@5 | MRR |
| --- | --- | --- | --- | --- |
| 0.05 **← 选中** | 77.1% | 91.7% | 97.9% | 0.857 |
| 0.1 | 75.0% | 91.7% | 97.9% | 0.842 |
| 0.2 | 79.2% | 89.6% | 95.8% | 0.855 |
| 0.3 | 81.3% | 91.7% | 95.8% | 0.87 |
| 0.4 | 79.2% | 91.7% | 95.8% | 0.856 |
| 0.5 | 79.2% | 89.6% | 95.8% | 0.851 |
| 0.6 | 77.1% | 87.5% | 93.8% | 0.834 |
| 0.7 | 72.9% | 85.4% | 91.7% | 0.8 |
| 0.8 | 68.8% | 81.3% | 89.6% | 0.761 |

选择规则：maximize dev recall@5 → recall@1 → MRR → tie-break closer to 0.6。最终 α = **0.05**，top-k = 5。

说明：原计划网格 `{0.4, 0.5, 0.6, 0.7, 0.8}` 的 dev 最优落在下边界 0.4，因此在 dev 上向下补测 0.05–0.3（结果保留在 `results/vector-retrieval-v3-grid04/` 作为原网格证据）；α 仍只按 dev 规则选择，test 不参与选参。

## 3. 主方案 `dual-ai` 在 test 上的分组表现

> 按决策规则，生产配置改用单路 `body-chunks`（α=0）：test recall@1=90.3%、recall@3=91.7%、recall@5=95.8%、MRR=0.922；其分组明细保存在 `results/vector-retrieval/summary.json` 的 `variants['body-chunks']`。下表为 `dual-ai` 主方案的分组表现，供对比分析。

### 按查询类型

| 类型 | 用例数 | recall@1 | recall@3 | recall@5 | MRR |
| --- | --- | --- | --- | --- | --- |
| 中文改写（paraphrase） | 36 | 97.2% | 97.2% | 97.2% | 0.973 |
| 中英混合（cross-lingual） | 12 | 100.0% | 100.0% | 100.0% | 1 |
| 中文具体细节（specific） | 12 | 66.7% | 75.0% | 75.0% | 0.73 |
| 英文（english） | 12 | 83.3% | 83.3% | 83.3% | 0.85 |

### 按查询语言

| 语言 | 用例数 | recall@1 | recall@3 | recall@5 | MRR |
| --- | --- | --- | --- | --- | --- |
| 中文 | 48 | 89.6% | 91.7% | 91.7% | 0.912 |
| 中英混合 | 12 | 100.0% | 100.0% | 100.0% | 1 |
| 英文 | 12 | 83.3% | 83.3% | 83.3% | 0.85 |

### 按技能类目

| 类目 | 用例数 | recall@1 | recall@3 | recall@5 | MRR |
| --- | --- | --- | --- | --- | --- |
| 内部系统与流程 | 6 | 83.3% | 83.3% | 83.3% | 0.861 |
| 发布与部署 | 8 | 75.0% | 75.0% | 75.0% | 0.755 |
| 运维与故障 | 8 | 87.5% | 100.0% | 100.0% | 0.938 |
| 数据平台 | 8 | 100.0% | 100.0% | 100.0% | 1 |
| 合规与安全 | 6 | 100.0% | 100.0% | 100.0% | 1 |
| 测试与质量 | 6 | 83.3% | 83.3% | 83.3% | 0.861 |
| 文档与知识 | 8 | 87.5% | 87.5% | 87.5% | 0.882 |
| 前端与规范 | 8 | 100.0% | 100.0% | 100.0% | 1 |
| 后端与架构 | 8 | 100.0% | 100.0% | 100.0% | 1 |
| 产品与需求 | 6 | 83.3% | 83.3% | 83.3% | 0.84 |

## 4. 无匹配 floor 校准（OOD 查询）

- 取 `dual-ai` 在 25 条 OOD 查询上的 top1 分数，按降序排列；允许最多 ⌊5%×25⌋ = 1 条 OOD 超过阈值。
- **minScore floor = 0.4541**：OOD 误匹配 1/25 = **4.0%**（目标 ≤5%，达成）。
- 若在插件中应用该 floor：匹配查询中 top1 低于 floor 会被判为“没有找到匹配”的比例为 0/120（0.0%）。
- OOD 查询 top1 分数（降序）：0.4965，0.449，0.437，0.4219，0.4202，0.3999，0.3835，0.3748，0.3724，0.3467，0.3442，0.3436，0.3434，0.3296，0.3207，0.3129，0.3125，0.2961，0.2949，0.2929，0.284，0.2818，0.2689，0.2591，0.2193
- **生产方案按决策规则改为 `body-chunks`（α=0）**，单独校准得到 floor = **0.4504**：OOD 误匹配 1/25 = 4.0%（达成 ≤5%），匹配查询被 floor 拦截 0/120（0.0%）。

| 变体 | OOD 数 | top1 最低 | 中位 | P95 | 最高 |
| --- | --- | --- | --- | --- | --- |
| `desc-control` | 25 | 0.236 | 0.333 | 0.491 | 0.507 |
| `body-whole` | 25 | 0.166 | 0.236 | 0.332 | 0.365 |
| `body-chunks` | 25 | 0.217 | 0.341 | 0.445 | 0.492 |
| `examples-ai` | 25 | 0.288 | 0.424 | 0.54 | 0.62 |
| `dual-ai` | 25 | 0.219 | 0.343 | 0.449 | 0.496 |

## 5. 性能、索引与构建成本

| 项目 | 数值 |
| --- | --- |
| 索引向量数 / 维度 | 11825（examples 5825 + body 6000）/ 1024 |
| 索引文件大小（vectors.f32） | 46.2 MB |
| 相似度检索（computeComponents + combineComponents，含全量 11825 个向量） | 中位 11.28 ms，P95 11.7 ms，最大 35.67 ms |
| Query embedding 耗时（20 条顺序抽样，含服务往返） | 中位 23.2 ms，P95 95.5 ms，最大 144.4 ms |
| 评测阶段 embedding 请求统计 | 共 38 次请求，处理 2165 条文本，重试 0 次 |
| 索引构建统计（首次构建时记录） | 嵌入唯一文本 9021 条，缓存命中 0 条，耗时 475.7 s |

全流程耗时（评测脚本内统计）：298.7 秒。

## 5.5 评测迭代与修正

第一次全量评测（结果与查询保留在 `results/vector-retrieval-v1-initial/` 与 `data/vector-eval/queries-v1-initial.jsonl`）暴露出构造问题：合成技能正文全部按 10 个类目模板渲染，同一类目下不同动作类型的技能正文高度雷同；查询生成 prompt 未要求带具体对象/动作词，产生了大量对同类技能不可区分的查询（如“上线前核对依赖版本和回滚点”可同时匹配上百个发布类技能），`examples-ai` 与 `dual-ai` 的指标被显著压低（初版 dual-ai test recall@5 = 63.9%）。

修正措施（全部自动执行、无人工标注）：
1. **语料**：970 个合成技能改为按 10 类动作（标准操作流程、上线检查清单、故障排查手册、权限申请指南、配置变更规范、数据备份与恢复策略、性能优化检查表、监控告警配置标准、评审与验收规范、常见问题与最佳实践）渲染各自的正文步骤、术语与注意事项，并合并类目前置条件/术语/参考；30 个核心技能保留精细正文。
2. **生成 prompt**：`examples` 与查询集生成都要求每条带具体对象名、系统名、组件名、动作类型或术语，避免只复述通用步骤；查询与 examples 仍为独立调用并做重叠过滤。
3. **重新生成与评测**：重新全自动生成 970 个合成技能的 examples、全部查询（旧缓存移至 `data/generated/queries-v1-initial/`）、重建向量索引并重跑对比评测。以下第 1–5 节均为修正后的最终结果；初版仅作为迭代证据保留。

| 变体 | 初版 test recall@5（已废弃） | 最终 test recall@5 |
| --- | --- | --- |
| `desc-control` | 63.9% | 97.2% |
| `body-whole` | 73.6% | 94.4% |
| `body-chunks` | 66.7% | 95.8% |
| `examples-ai` | 48.6% | 80.6% |
| `dual-ai` | 63.9% | 91.7% |

## 6. 方案与数据说明

- **目标侧索引（生产约束内）**：
  - `examples`：每个技能 5–8 条用户请求例句，全部由离线 LLM **只读正文**自动生成（无人工编写路径）；自动质检（条数/长度/去重/禁套话/不含技能名/与正文 3-gram 包含率 ≤0.75）、按正文 hash 缓存失效。
  - `body`：`SKILL.md` 正文剥离 frontmatter 后按 Markdown 标题切分（块目标约 200–400 token、15% 重叠、过短块过滤、最多 12 块），块前加标题路径。
  - 匹配：`S_ex = max cos(q, example)`，`S_body = max cos(q, body chunk)`；两路都有时 `score = α·S_ex + (1-α)·S_body`；只有一路时直接用该路。top-k=5。
- **Query 侧**：模型传入的 `query`（或宿主按最近用户消息得到）截断至 512 字符，用同一个 embedding 模型向量化；两侧 L2 归一化后点积。
- **查询集**：60 个技能（每类目 6 个，精选 + 合成）× 2 条 = 120 条匹配查询：A 都是中文改写（paraphrase）；B 按技能轮换 specific / english / cross-lingual。dev/test 按技能 40%/60% 划分（同一技能的两条查询在同一 split）；OOD 25 条覆盖日常闲聊、通用编程、通识问答等域外主题。查询与 examples 独立生成、不同 prompt，自动过滤与 examples 3-gram Jaccard > 0.6 的重复。
- **对照组**：`desc-control` 只把 description 嵌入成一个向量（验证“描述基线有多强”，违反硬约束，仅评测对照）；`body-whole` 把整篇正文去 frontmatter 后压成一个向量（验证分块必要性）；两者都不进入生产索引 manifest。
- **语料构造**：1000 个技能 = 30 个精细技能 + 970 个合成技能；970 个合成技能按 10 个类目（发布与部署、合规与安全、数据平台、测试与质量、前端与规范、后端与架构、运维与故障、文档与知识、产品与需求、内部系统与流程）× 10 类动作（标准操作流程、上线检查清单、故障排查手册、权限申请指南、配置变更规范、数据备份与恢复策略、性能优化检查表、监控告警配置标准、评审与验收规范、常见问题与最佳实践）交叉生成，正文由脚本按类目 + 动作模板渲染为适用场景/前置条件/步骤/术语/注意事项/参考。检索评测不使用技能名称/描述作为匹配特征；元数据仅用于语料生成与候选展示。

## 7. 局限与结论

- **结论**：
  1. 在符合硬约束的三种方案中，`dual-ai` test recall@5 = 91.7%（66/72），对比 `examples-ai` 80.6%、`body-chunks` 95.8%、`body-whole` 94.4%、`desc-control` 97.2%；双路未超过最佳符合硬约束的单路 `body-chunks`，按计划决策规则生产配置改用单路 `body-chunks`（α=0，recall@5=95.8%），且未达到“双路 recall@5 不低于所有单路最佳值”的原定验收目标。
  2. 生产方案（`body-chunks`）校准后 floor=0.4504 时 OOD 误匹配率 4.0%（≤5% 达成）；匹配查询被 floor 拦截 0/120（0.0%）。dual-ai 自身 floor=0.4541 时 OOD 误匹配率 4.0%。
  3. 性能：相似度检索 P95 = 11.7 ms（≤300 ms 目标 达成，不含 embedding API 网络耗时）；query embedding 抽样 P95 = 95.5 ms。
- **局限**：
  - 单一 embedding 模型（`Qwen3-Embedding-0.6B`，1024 维），未对比其他模型或更高维度；α、floor 需随模型重校准。
  - 语料为合成数据（970 个合成技能按类目 + 动作模板渲染，30 个核心技能正文更精细）；结论不代表真实业务技能正文上的绝对召回率，需在真实技能集上复测。
  - 查询集与 examples 均由 LLM 自动生成（不同 prompt、独立调用并做重叠过滤），没有人工盲标；得分偏乐观的风险存在。
  - 仅评测单轮检索匹配，未覆盖多轮 query 改写、真实用户缩写/错别字、跨技能复合任务、重排（rerank）与 BM25 混合（计划中列为后续可选扩展）。
  - 最终索引与评测使用本机 OpenAI 兼容 embedding 服务（`scripts/local-embedding-server.py` + 本地 Qwen3-Embedding-0.6B 模型）；query embedding 延迟包含本机推理耗时，与远程 API 网络耗时不可直接比较。

## 8. 复现命令与产物

```bash
cd ctxforge/skill-trigger-eval
node scripts/build-vector-corpus.mjs
# 可选：若使用本机 embedding 服务，先启动 scripts/local-embedding-server.py 并设置 EMBEDDING_BASE_URL / EMBEDDING_MODEL / EMBEDDING_DIMENSIONS
LLM_TRANSPORT=cli LLM_MODEL=opencode-go/deepseek-v4.1-flash-fast node scripts/synth-examples.mjs --batch-size 8 --concurrency 3  # 仅用 DeepSeek V4.1 Flash 全自动生成 examples
LLM_TRANSPORT=cli LLM_MODEL=opencode-go/deepseek-v4.1-flash-fast node scripts/build-vector-queries.mjs  # 全自动生成查询集与 OOD 查询
node scripts/build-vector-index.mjs                  # 构建向量索引 + manifest + embed 缓存
node eval/run-retrieval-eval.mjs --alpha-grid 0.05,0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8  # 对比评测 + dev 选 α + 决策规则 + floor 校准
node eval/vector-report.mjs                          # 生成本报告
node --test "tests/**/*.test.js"
```

- `data/vector-corpus.json`：1000 个技能的丰富正文语料（examples 已回填 AI 生成结果）
- `data/generated/examples/*.json`：每个技能 AI 生成的 examples 与质检元数据（按 bodyHash 缓存）
- `data/generated/synth-examples-report.json`：examples 合成统计与失败/告警
- `data/vector-eval/queries.jsonl` / `queries-meta.json`：留出查询集与生成元数据
- `data/index/meta.json` / `vectors.f32` / `embed-cache.json`：生产向量索引、manifest、embedding 缓存
- `results/vector-retrieval/summary.json` / `query-results.jsonl` / `recommended.json` / `eval.log`：评测汇总、逐查询原始排名、推荐配置与日志
- `variants/v2-vector-dual.json` / `variants/v2-vector-body.json`：触发回归配置（主方案 dual 与决策后采用单路 body；两者仅 `retrieval` 参数不同）
- `VECTOR_RETRIEVAL_REPORT.md`：本报告

## 附录 A：查询生成元数据

- 查询合成模型（全部为 DeepSeek V4.1 Flash 通道）：`deepseek-v4.1-flash-fast` × 24、`deepseek/deepseek-v4.1-flash` × 37；生成时间：2026-12-20T11:59:06.732Z
- 计数：{"total":145,"matching":120,"ood":25,"dev":48,"test":97,"byType":{"paraphrase":60,"english":20,"cross-lingual":20,"specific":20,"ood":25}}
- 失败/不完整：0 条

## 附录 B：Examples 全自动合成统计

- 模型（全部为 DeepSeek V4.1 Flash 通道）：`deepseek-v4.1-flash-fast` × 673、`opencode/deepseek-v4.1-flash-free` × 215、`deepseek/deepseek-v4.1-flash` × 112；总目标：1000；缓存命中：1000；本次新生成：0；历史生成尝试：1150；警告/失败：0
- 合格（≥5 条）的技能数：1000；本次汇总命令全部命中缓存，未产生新 token
