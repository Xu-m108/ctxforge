# ctxforge

工具驱动的按需技能检索：Agent 启动时不加载全部技能正文；需要时调用检索工具，固定返回 **top-5** 候选摘要，由模型看标题和描述选一个，再按 id 加载该技能正文。

目标是解决“Agent 一启动就加载所有技能，占用大量上下文、消耗大量 token”的问题。

## 目标方案（examples-only）

> 评测 harness、examples-only 索引、top-5 模型选择、低分保险线和真实技能验证都已完成；安装器见下文“安装到项目”。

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

## 安装到项目

前置要求：

- Node ≥ 20；
- 一个 OpenAI 兼容的 embedding 服务（本地 `Qwen3-Embedding-0.6B` 或远程接口）；
- 技能目录，每个技能一个子目录，至少包含 `SKILL.md`。

一条命令：

```bash
node scripts/install.mjs \
  --project /path/to/project \
  --skills-dir /path/to/project/skills \
  --build-index
```

它会：

1. 校验技能目录；
2. 准备并校验索引；
3. 把插件链接到 `<project>/.opencode/plugins/ctxforge`；
4. 写入 `<project>/ctxforge.plugin.json`。

索引有三种来源，按需选一种：

| 方式 | 参数 | 说明 |
| --- | --- | --- |
| 现场构建 | `--build-index` | 调用 `build-vector-index.mjs`，需要 embedding 服务 |
| 下载索引包 | `--download-index <url>` | 可配 `--index-sha256` 校验 |
| 已有索引 | 不传 | 要求 `--index-dir` 下已有有效索引 |

常用选项：

```text
--project <dir>            安装到哪个项目，默认当前目录
--index-dir <dir>          索引目录，默认 <project>/.ctxforge/index
--mode link|copy           插件安装方式，默认 link
--min-score <n>            低分保险线，默认 0.35
--embedding-url <url>      默认 http://127.0.0.1:8766/v1
--embedding-model <name>   默认 Qwen3-Embedding-0.6B
--embedding-dims <n>       默认 1024
--hide-native              给技能加 metadata.opencode/autoinvoke: false
--check                    只校验，不写入
--dry-run                  只打印将执行的动作
--force                    覆盖已有插件与配置
```

安装后校验：

```bash
node scripts/install.mjs --project /path/to/project --skills-dir /path/to/project/skills --check
```

手动安装（等价）：

```bash
mkdir -p .opencode/plugins
ln -s /path/to/ctxforge/skill-trigger-eval/plugin .opencode/plugins/ctxforge
```

然后在项目根目录创建 `ctxforge.plugin.json`：

```json
{
  "skillsDir": "./skills",
  "indexDir": "./.ctxforge/index",
  "minScore": 0.35,
  "embedding": {
    "baseUrl": "http://127.0.0.1:8766/v1",
    "model": "Qwen3-Embedding-0.6B",
    "dimensions": 1024
  }
}
```

插件只使用 examples-only 索引，固定返回 top-5 摘要，模型选中后才加载正文。详细说明见 [`skill-trigger-eval/plugin/README.md`](skill-trigger-eval/plugin/README.md)。

## 打包

```bash
npm run plugin:pack
```

产物是 `ctxforge-opencode-plugin-0.3.0.tgz`（约 18KB，11 个文件），只包含插件运行所需文件。

注意：

- 这是插件包，不含索引，也不含 embedding 服务；
- `opencode plugin add <spec>` 只接受 npm registry 或 git 规格；
- 当前包仍是 `private: true`，没有发布到 npm，本地分发请用安装器、tarball 或软链。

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
- 合成基准 examples-only 检索（1000 技能、12 条固定槽位 examples、120 条匹配查询 + 50 条 OOD）：
  - recall@1 **68.3%**，recall@3 **81.7%**，recall@5 **88.3%**，MRR **0.758**
  - test OOD 误匹配 **0/25**，正常查询被 floor 拦截 **0/120**，floor **0.6278**
- specific 查询仍是短板：recall@5 **65%**；paraphrase 95%、cross-lingual 95%、english 85%。
- 真实技能集（24 技能、72 匹配、40 easy OOD、10 hard OOD）：top-5 **93.1%**，模型选择端到端 **91.7%**，easy OOD none **95%**，hard OOD none **100%**；低分保险线 **0.35**。
- top-5 模型选择（DeepSeek V4.1 Flash）：top-5 命中 88.3%，5 选 1 端到端准确率 **86.7%**；候选命中时选择准确率 **98.1%**。

详细对比、分组指标、α/floor 校准和局限见 [`skill-trigger-eval/VECTOR_RETRIEVAL_REPORT.md`](skill-trigger-eval/VECTOR_RETRIEVAL_REPORT.md)。

## 当前状态

- 评测 harness、examples 生成、索引构建和触发评测已跑通。
- 索引构建已支持 `--examples-only`；当前本地 `data/index` 为 examples-only（5825 条 example 向量，约 22.8MB，无 body 向量）。
- 插件已支持 examples-only 索引：固定 `topK=5`，只计算 example 分量，top-5 摘要包含 id、标题、描述和分数。
- examples-only OOD floor 已用 25 条 dev OOD + 25 条 test OOD 校准：floor=**0.5954**，test OOD 误匹配 0/25，匹配查询被拦截 0/120。
- 全量 1000 技能已替换为 12 条固定槽位 examples（12000 条向量），examples-only 索引 46.9MB。
- 还需要：
  1. 继续优化 specific 查询的 examples 覆盖；
  2. 重新打包并上传 examples-only Release 索引；
  3. 更新完整评测报告与版本说明。
