> 当前方向（2026-12-20 更新）：在线检索只使用 examples，固定返回 top-5 摘要，由模型看标题/描述选择后再加载正文。下文早期的 body-chunks / dual-ai 结果与推荐仅保留为历史对比，不代表当前生产方案。

# skill-trigger-eval

验证“让模型知道什么时候该调用技能检索工具”：用一个**单工具三模式**的 `skills(query?, id?)` 工具 + 仅常驻工具 description，跑真实模型、真实 OpenCode 进程，统计「该调用时调用、不该调用时不调用」的工具调用准确率；并评估**只使用正文与 AI 自动生成 examples** 的向量检索方案（`name` / `description` / `triggers` / `tags` / `category` 不参与匹配）。

## 结果

### v1-desc-only（基线：BM25 + 离线哈希向量）

| 指标 | 结果 |
| --- | --- |
| 目标 | 工具调用准确率 ≥ 80% |
| 实测 | **100.0%（40/40）**，达成 |
| 应调用召回率 | 100.0%（20/20） |
| 不应调用正确率 | 100.0%（20/20） |
| 混淆矩阵 | TP=20，FN=0，TN=20，FP=0 |
| 95% Wilson 置信区间下限 | 91.2% |
| 模型 | `opencode-go/deepseek-v4.1-flash-fast` |
| 宿主 | OpenCode v2.6.4 |
| 触发配置 | 仅工具 description（无系统策略块、无宿主预检索提示、无强制首调） |

完整报告见 [`REPORT.md`](REPORT.md)（含逐条用例），原始证据在 `results/v1-desc-only/`。

### v2 向量后端（DeepSeek V4.1 Flash 触发回归 + 向量检索对比）

| 变体 | 定位 | 工具调用准确率 | 应调用 / 不应调用 | 插件工具调用 | 平均耗时 | 超时异常 |
| --- | --- | --- | --- | --- | --- | --- |
| `v2-vector-body` | **决策规则采用**：正文分块单路（α=0，floor=0.4504） | **100.0%（40/40）** | 20/20、20/20 | 46 次（search_query 22、load 24） | 15.25 s | 1 条（P14，超时前已触发工具调用，仍计 TP） |
| `v2-vector-dual` | 主对比：examples + body 融合（α=0.05，floor=0.4541） | **100.0%（40/40）** | 20/20、20/20 | 49 次（search_query 22、load 27） | 15.39 s | 2 条（P13/P14，超时前已触发工具调用，仍计 TP） |

- 回归模型：`commandcode/deepseek/deepseek-v4.1-flash`（DeepSeek V4.1 Flash 通道；原 `opencode-go` 通道配额受限，v1 结果保持不变）。
- 两变体的工具 description 与 `v1-desc-only` 完全相同，只把 `retrieval.backend` 切到 `vector`，并使用同一份 `data/index`（1000 技能、11825 向量：examples 5825 + body 6000）。
- 向量检索对比评测结论：主方案 `dual-ai` 的 test recall@5 为 **91.7%**，低于最佳符合硬约束单路 `body-chunks` 的 **95.8%**（`examples-ai` 80.6%）；按计划的决策规则，生产配置改用 **`body-chunks` 单路（α=0）**，单独校准后 OOD 误匹配率 4.0%（≤5%），相似度检索 P95 约 11.7 ms（≤300 ms）。因此“双路 recall@5 不低于所有单路最佳值”的原定验收目标未达成，已在报告中明确说明并回退到单路。
- 详细对比、分组指标、α 调参、floor 校准、迭代记录与局限见 [`VECTOR_RETRIEVAL_REPORT.md`](VECTOR_RETRIEVAL_REPORT.md)；向量回归证据在 `results/v2-vector-body/` 与 `results/v2-vector-dual/`。

## 向量检索设计（v2）

- **硬约束**：`name`、`description`、`triggers`、`tags`、`category` 不进入 embedding 输入、索引、匹配或打分；名称/描述只在返回 top-k 候选后用于展示。生产索引 manifest 只允许 `example` 与 `body` 两类条目；`desc-control` / `body-whole` 仅作评测对照。
- **examples（AI 自动生成）**：每个技能 5–8 条用户请求例句，全部由 LLM **只读 SKILL.md 正文**自动生成，无人工编写路径；自动质检（长度、去重、禁元词、不含技能名、与正文 3-gram 包含率 ≤0.75）、按 `bodyHash` 缓存失效、失败重试。本次全部 1000 个技能均用 DeepSeek V4.1 Flash 通道生成（历史通道：`deepseek-v4.1-flash-fast` × 673、`opencode/deepseek-v4.1-flash-free` × 215、`deepseek/deepseek-v4.1-flash` × 112；无其他模型）。
- **body-chunks**：剥离 frontmatter 后按 Markdown 标题切分，目标约 200–400 token、15% 重叠、过滤过短块（<20 token）、每技能最多 12 块，块前加标题路径。
- **打分与融合**：`S_ex = max cos(q, example)`，`S_body = max cos(q, body chunk)`；`score = α·S_ex + (1-α)·S_body`（只有一路时直接用该路）；top-k=5，默认 `max` 聚合。α 在 dev 上选（见向量报告），OOD floor 按 OOD 查询 top1 分数校准，`top1 < floor` 时返回无匹配提示。
- **Embedding**：默认配置为 OpenCode 推理接口 `qwen3-embedding-8b`（1024 维）。由于最终评测时远程推理配额受限，最终索引与评测改用本机 OpenAI 兼容服务 `scripts/local-embedding-server.py` + 本地 `Qwen3-Embedding-0.6B`（1024 维）；α、floor 均针对该模型重新校准，详见向量报告局限。
- **失败处理**：query embedding 超时/失败返回明确的“检索服务暂不可用，请基于现有能力继续”，不静默回退读取被禁字段。

## 目录

```text
skill-trigger-eval/
├── REPORT.md                     # 触发评测报告（v1 + v2 向量后端回归）
├── VECTOR_RETRIEVAL_REPORT.md    # 向量检索对比评测报告
├── plugin/
│   ├── index.js                  # OpenCode V2 插件：skills 工具（baseline / vector 后端）
│   ├── retrieval.js              # 基线检索：BM25 + 离线哈希向量
│   ├── embedding.js              # Embedding provider（HTTP 兼容接口 / 离线哈希）
│   ├── chunker.js                # 正文分块与标题路径
│   └── vector-retriever.js       # 向量索引加载、两路分量计算、融合、floor
├── variants/
│   ├── v1-desc-only.json         # v1 基线变体
│   ├── v2-vector-dual.json       # v2 双路向量变体（α=0.05）
│   └── v2-vector-body.json       # v2 单路正文向量变体（决策采用，α=0）
├── scripts/
│   ├── build-catalog.mjs         # 旧触发评测目录
│   ├── build-vector-corpus.mjs   # 向量评测语料（1000 技能正文）
│   ├── synth-examples.mjs        # AI 只读正文生成 examples + 质检 + 缓存
│   ├── build-vector-queries.mjs  # AI 生成留出查询集 + OOD
│   ├── build-vector-index.mjs    # 分块、批量 embedding、写索引与 manifest
│   ├── local-embedding-server.py # 可选的本机 OpenAI 兼容 embedding 服务
│   └── lib/opencode.mjs          # CLI/凭证/HTTP provider 配置（不落盘密钥）
├── data/
│   ├── skills.catalog.json       # 30 精细 + 970 合成技能目录（旧触发评测）
│   ├── eval-cases.jsonl          # 40 条触发用例（20 应调用 / 20 不应调用）
│   ├── vector-corpus.json        # 向量评测语料（含 AI examples）
│   ├── vector-eval/              # queries.jsonl / queries-meta.json
│   ├── generated/                # examples/ 与 queries/ 缓存、合成报告
│   └── index/                    # meta.json / vectors.f32 / embed-cache.json
├── eval/
│   ├── run-eval.mjs              # 真实 OpenCode 触发评测
│   ├── report.mjs                # 生成基线 REPORT.md
│   ├── run-retrieval-eval.mjs    # 向量对比评测、α 调参、floor 校准
│   └── vector-report.mjs         # 生成 VECTOR_RETRIEVAL_REPORT.md
├── tests/                        # 20 个单测与约束/数据审计
└── results/
    ├── v1-desc-only/             # v1 原始证据（未改动）
    ├── v2-vector-body/           # 单路向量触发回归证据
    ├── v2-vector-dual/           # 双路向量触发回归证据
    ├── vector-retrieval/         # 最终向量检索评测产物
    ├── vector-retrieval-v1-initial/   # 初版评测证据
    └── vector-retrieval-v3-grid04/    # 原 α 网格（0.4–0.8）证据
```

## 设计要点（触发评测）

- **一个工具**：`skills(query?, id?)`，无必填参数。
  - 不传参数：宿主按最近用户意图检索（本评测中模型实际未选用，模型总是自己写 `query`）。
  - 只传 `query`：模型自拟任务意图检索，返回 top-5 摘要（`id、名称、描述、相关度`）。
  - 只传 `id`：加载正文。
- **触发信息只有工具 description**：写明技能总数 1000、10 个覆盖类目、“何时先调用 / 不需要调用”的具体条件、三种用法与无结果下一步。没有额外系统策略块、没有预检索提示、没有强制首调约束。
- **直接工具注册**：OpenCode V2 插件通过 `ctx.tool.transform` 注册，`options: { codemode: false }`，模型直接调用 `skills`，不走 `execute` 代码包装。
- **真实运行**：每条用例用 `opencode run --format json --archived -m <model> <prompt>` 在一个隔离的临时项目目录里新建会话执行；目录只包含本评测插件，不含真实 `.opencode/skills`。插件 `execute` 记录调用参数与轨迹，并与 wire 层 `tool_use` 事件交叉校验。
- **基线检索**：1000 条合成技能上使用 BM25 + 离线哈希向量 + 线性融合；哈希向量只捕捉词形/子词重叠，不是语义 embedding。v2 用真实语义向量后端替代检索分支，baseline 分支保留兼容。

## 复现

要求：Node.js ≥ 20；OpenCode CLI（v2.6.4）。脚本会自动尝试 `OPENCODE_CLI` 环境变量、`PATH` 中的 `opencode`，以及 macOS 上 Rune 应用自带的 `opencode-cli`。

### 触发评测

```bash
cd ctxforge/skill-trigger-eval
node scripts/build-catalog.mjs
node eval/run-eval.mjs --variant v1-desc-only --model opencode-go/deepseek-v4.1-flash-fast --timeout 90000
node eval/report.mjs --variant v1-desc-only --out REPORT.md
node --test "tests/**/*.test.js"
```

向量后端回归（使用本机 embedding 服务时先启动 `scripts/local-embedding-server.py` 并设置对应 `EMBEDDING_*` 环境变量）：

```bash
python scripts/local-embedding-server.py \
  --model-dir ~/.cache/skill-embed/models/Qwen3-Embedding-0.6B \
  --port 8766 --batch-size 64 --device mps &
EMBEDDING_BASE_URL=http://127.0.0.1:8766/v1 EMBEDDING_MODEL=Qwen3-Embedding-0.6B EMBEDDING_DIMENSIONS=1024 \
  node eval/run-eval.mjs --variant v2-vector-body \
  --model commandcode/deepseek/deepseek-v4.1-flash --timeout 90000
```

### 向量语料、examples、索引与对比评测

```bash
node scripts/build-vector-corpus.mjs
# 仅使用 DeepSeek V4.1 Flash；LLM_TRANSPORT=cli 走本机 OpenCode CLI 通道
LLM_TRANSPORT=cli LLM_MODEL=opencode-go/deepseek-v4.1-flash-fast \
  node scripts/synth-examples.mjs --batch-size 8 --concurrency 3
LLM_TRANSPORT=cli LLM_MODEL=opencode-go/deepseek-v4.1-flash-fast \
  node scripts/build-vector-queries.mjs
EMBEDDING_BASE_URL=http://127.0.0.1:8766/v1 EMBEDDING_MODEL=Qwen3-Embedding-0.6B \
  EMBEDDING_DIMENSIONS=1024 EMBEDDING_BATCH_SIZE=64 EMBEDDING_TIMEOUT_MS=600000 \
  node scripts/build-vector-index.mjs --examples-only --force --embed-concurrency 1
EMBEDDING_BASE_URL=http://127.0.0.1:8766/v1 EMBEDDING_MODEL=Qwen3-Embedding-0.6B \
  EMBEDDING_DIMENSIONS=1024 EMBEDDING_BATCH_SIZE=128 \
  node eval/run-retrieval-eval.mjs --alpha-grid 0.05,0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8
node eval/vector-report.mjs
```

`--examples-only` 只写入 `example` 向量，不读取正文、不生成 body 块；当前本地 `data/index` 已按该模式构建（5825 条向量，约 22.8MB）。

### 每技能 examples.txt

技能目录可以直接作为索引输入，不再需要把 examples 写进 JSON：

```text
skills/
├── answer-me-with-html/
│   ├── SKILL.md
│   ├── examples.txt
│   └── meta.json        # 可选；不参与匹配
└── another-skill/
    ├── SKILL.md
    └── examples.txt
```

`examples.txt` 格式：

- 一行一条用户请求或场景；
- 空行忽略；
- 以 `#` 开头的行当注释忽略；
- 不做 JSON 包装。

生成 12 条固定槽位 examples：

```bash
node scripts/synth-examples-txt.mjs   --skills-dir /path/to/skills   --batch-size 8   --concurrency 3
```

构建：

```bash
node scripts/build-vector-index.mjs   --skills-dir /path/to/skills   --examples-only   --force
```

`--skills-dir` 会只读取目录名、`SKILL.md` 正文和 `examples.txt`；`meta.json` 里的 `name` / `description` 不参与索引和匹配。

索引文件 `data/index/vectors.f32` / `meta.json` 不进入 git；从 Release 下载 `ctxforge-index-20261220.zip`（12000 条 examples-only 向量，约 41MB，SHA256 `ecee4ddae105f8310e82b96865788ee0e2227eaaac2c32d2c5dbc6c4ce62942d`）解压到 `data/index/`，或运行上面的 `build-vector-index.mjs` 重建。`embed-cache.json` 可以不下载，重建时自动生成；examples 保留在仓库中，重建索引不需要重新生成 examples。

默认（不设置 `EMBEDDING_BASE_URL` / `LLM_TRANSPORT`）走 `.env.example` 中的远程 OpenAI 兼容接口；本机 embedding 服务脚本只依赖 `torch`、`transformers`、`numpy`、`safetensors`（装在项目外 venv 即可，不写入仓库）。运行产物（临时项目、插件日志、临时凭证文件）在系统临时目录，不会修改工作区其他项目或配置。

## 局限

- 40 条单轮全新会话、单一模型通道、单一宿主；v2 回归与 v1 的模型通道不同（`commandcode/deepseek/deepseek-v4.1-flash` vs `opencode-go/deepseek-v4.1-flash-fast`），且 v2 存在 1–2 条用例超时异常（工具已触发并计为 TP），不能把 100% 理解为对所有真实请求的保证。
- 测试集由工具 description 的同一设计者构造，非盲测；后续可用真实日志或独立标注的盲测集复测。
- 向量语料为合成数据（970 个合成技能按类目 + 动作模板渲染，30 个核心技能正文更精细）；最终 embedding 为本地 `Qwen3-Embedding-0.6B`（1024 维），未在真实技能集/其他 embedding 模型上复测；查询集与 examples 由 LLM 自动生成，没有人工盲标。
- 主方案 `dual-ai` 在 test 上未超过最佳单路 `body-chunks`，因此按决策规则采用 `body-chunks` 单路；若未来更换 embedding、语料或 chunk 参数，需要重新调 α、重跑对比与 floor 校准。
- 工具 description 为 672 字符，会常驻每轮工具定义，是有意的 context 成本。
