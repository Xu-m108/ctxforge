# ctxforge

工具驱动的按需技能检索：Agent 启动时不加载全部技能正文；需要时调用检索工具，固定返回 **top-5** 候选摘要，由模型看标题和描述选一个，再按 id 加载该技能正文。

目标是解决“Agent 一启动就加载所有技能，占用大量上下文、消耗大量 token”的问题。

## 目标方案（examples-only）

> 当前仓库已完成评测 harness 和原型；examples-only 生产索引、top-5 模型选择与最终 floor 校准尚未全部接入，已实现部分见文末“当前状态”。

```text
用户请求
  ↓
模型判断是否需要技能
  ↓
调用 skills(query)
  ↓
examples 向量检索，固定返回 top-5 摘要
  ↓
模型看 id / 标题 / 描述，选择最合适的一个
  ↓
按 id 加载该技能正文
```

- 在线检索只使用 **examples**，不使用正文向量。
- 正文只在两个地方出现：
  1. 离线生成 examples 时读取；
  2. 用户/模型最终选中技能后加载。
- `name` / `description` 只在 top-5 结果里用于展示和模型判断，不参与 examples 向量打分。
- 固定 top-5，不动态改 topK；最终保留置信度门槛，分数太低时返回“没有匹配”。

## 目录

```text
ctxforge/
├── skill-trigger-eval/        # 评测与原型
│   ├── plugin/                # skills 工具插件（baseline / vector）
│   ├── scripts/               # 语料、examples、查询、索引构建
│   ├── eval/                  # 触发评测、检索对比评测、报告生成
│   ├── data/                  # 技能语料、examples、查询、向量索引
│   ├── results/               # 原始评测结果
│   ├── tests/                 # 20 个单测与约束审计
│   ├── variants/              # 触发评测变体
│   ├── README.md              # 详细使用说明
│   └── VECTOR_RETRIEVAL_REPORT.md
├── LICENSE
└── README.md
```

## 快速开始

```bash
npm test
```

或者进入子项目：

```bash
cd skill-trigger-eval
node --test "tests/**/*.test.js"
```

向量索引、examples、查询集和复现命令见 [`skill-trigger-eval/README.md`](skill-trigger-eval/README.md)。

## 技能 examples 文件

每个技能目录可以放一份纯文本 `examples.txt`：

```text
skills/<skill-id>/
├── SKILL.md
├── examples.txt
└── meta.json
```

`examples.txt` 一行一条用户场景，空行和 `#` 注释行忽略。索引时使用 `--skills-dir` 读取，`meta.json` 不参与匹配。

## 向量索引文件

`vectors.f32`、`meta.json` 和 `embed-cache.json` 不进入 git：

- 从 GitHub Release 下载 `ctxforge-index-20261220.zip`，解压到 `skill-trigger-eval/data/index/`；
- `embed-cache.json` 可以不要，重建索引时会自动生成；
- examples 和 `data/vector-corpus.json` 保留在仓库中，因此可以在不重新生成 examples 的前提下重建相同索引。


## 评测结果

- 40 条触发用例：`v1-desc-only` 和向量后端回归均为 **100%（40/40）**。
- examples-only 检索（随机 30 技能、60 查询、全量 1000 技能）：
  - 12 条自由补全 examples：recall@1 **51.7%**，recall@5 **78.3%**
  - 12 条固定槽位 examples：recall@1 **60.0%**，recall@5 **90.0%**
- examples-only 固定槽位已达到 recall@5 ≥85%，但 recall@1 仍需继续优化。

详细对比、分组指标、α/floor 校准和局限见 [`skill-trigger-eval/VECTOR_RETRIEVAL_REPORT.md`](skill-trigger-eval/VECTOR_RETRIEVAL_REPORT.md)。

## 当前状态

- 评测 harness、examples 生成、索引构建和触发评测已跑通。
- 索引构建已支持 `--examples-only`；当前本地 `data/index` 为 examples-only（5825 条 example 向量，约 22.8MB，无 body 向量）。
- 生产检索接入还需要：
  1. 插件读取 examples-only 索引并固定 `topK=5`；
  2. top-5 摘要包含标题和描述，交给模型选择；
  3. 用 examples-only 的 OOD 分数重新校准最终置信度门槛；
  4. 增加“top-5 中模型选对率”的评测指标。
