# CtxForge

分层上下文路由与裁剪工具：让 Agent **默认只带最小上下文**，再按场景、关键词和向量混合召回需要的技能；关键流程固定技能 ID，选不出来时走回退。

目标不是“把提示词写短一点”，而是把上下文当成一个需要装配的资源：

```text
默认不加载 → 场景先验 → 混合召回 → 决策/预算 → 按需加载 → 回退
```

## 为什么需要它

Agent 启动时常见的上下文膨胀来自：

- 技能数量多、描述长，甚至正文被提前加载
- MCP 工具 schema 占满上下文
- `AGENTS.md` / `instructions` 塞进了整本手册
- 长会话历史反复带入

CtxForge 负责其中“**技能选择与装配**”这一段：只让当前任务相关的技能进入上下文，并通过预算和回退兜底。它不替代系统提示压缩、MCP 瘦身和历史压缩，但可以配合使用。

> 说明：OpenCode V2 本身已经按需加载技能正文。CtxForge 的增量价值在于：更好的场景路由、混合召回、关键流程固定 ID、token 预算、可回退、可解释输出，以及供给层审计。

## 架构

```text
src/
├── core/                  # 基础设施
│   ├── tokens.js          # 轻量 token 估算
│   ├── frontmatter.js     # SKILL.md frontmatter 解析
│   ├── discover.js        # 技能 / 指令发现、hydrate、同名冲突
│   ├── glob.js            # glob 匹配与展开（指令文件、信号匹配）
│   ├── usage.js           # 技能使用记录（.ctxforge/usage.json）
│   └── config.js          # 配置默认值、校验、JSONC 解析
├── supply/                # 供给层：先弄清谁在占上下文
│   ├── opencode.js        # 读取 OpenCode 配置、MCP、skills、instructions
│   ├── mcp.js             # 连接 MCP server，统计真实工具 schema token
│   ├── audit.js           # 启动常驻估算 + 技能正文统计 + 建议
│   ├── optimize.js        # 瘦身计划生成与确认后应用
│   └── infer.js           # 从技能描述推断初始触发词
├── select/                # 选择层：只给当前任务相关的
│   ├── text.js            # 中文 bigram / 英文分词、BM25、反触发词
│   ├── scenarios.js       # 多标签场景打分
│   ├── recall.js          # 关键词 + 向量混合召回
│   ├── fusion.js          # 加权 / RRF 融合
│   ├── flows.js           # 固定流程与阶段解析
│   ├── fallback.js        # 低置信、歧义、预算回退
│   └── router.js          # 路由主流程 + 会话稳定
├── runtime/               # 运行层：预算、打包、会话
│   ├── budget.js          # token 预算裁剪
│   └── pack.js            # Context Pack 输出
├── cli/                   # 命令行
└── index.js               # 公共 API
```

## 快速开始

要求 Node.js >= 20，零运行时依赖，无需 `npm install`。

在包含 `.opencode/skills` 的项目根目录执行（把 `ctxforge/bin/ctxforge.js` 换成你的实际路径）：

```bash
# 1. 生成配置草稿
node /path/to/ctxforge/bin/ctxforge.js init

# 2. 编辑 ctxforge.config.json，补充 triggers / scenarios / flows

# 3. 校验
node /path/to/ctxforge/bin/ctxforge.js validate

# 4. 路由一条请求
node /path/to/ctxforge/bin/ctxforge.js route "根据需求生成测试点"

# 5. 输出本次要加载的技能与路径
node /path/to/ctxforge/bin/ctxforge.js plan "写 e2e 测试代码"
```

在本仓库（`/Users/min/workspace`）里可以直接运行：

```bash
node ctxforge/bin/ctxforge.js scan
node ctxforge/bin/ctxforge.js audit
node ctxforge/bin/ctxforge.js demo
npm --prefix ctxforge test
```

也可以把 `bin/ctxforge.js` 链接到 PATH，或 `npm link` 后直接使用 `ctxforge`。

## 命令

| 命令 | 作用 |
| --- | --- |
| `ctxforge scan` | 扫描技能，列出正文 token、是否 autoinvoke、同名冲突 |
| `ctxforge audit` | 估算启动常驻上下文（技能描述 + 指令文件 + 可选 MCP 工具 schema），给出瘦身建议 |
| `ctxforge mcp` | 连接 MCP server，统计每个工具的数量与 schema token |
| `ctxforge optimize` | 生成瘦身计划；`--apply` 确认后自动应用（如关闭无场景技能的 autoinvoke） |
| `ctxforge usage` | 查看/清空技能使用记录（选中次数、最近使用、未使用技能） |
| `ctxforge route "<请求>"` | 路由：返回选中技能、场景、流程、回退、token 估算 |
| `ctxforge plan "<请求>"` | 输出 Context Pack：要加载哪些技能、路径、原因 |
| `ctxforge validate` | 校验配置 |
| `ctxforge init` | 扫描 OpenCode 技能生成配置草稿，并从描述/名称推断初始触发词 |
| `ctxforge demo` | 用示例配置跑一组路由 |

常用选项：

```text
--config <文件>     指定配置，默认查找 ctxforge.config.json / .ctxforge/config.json
--session <id>      会话内同阶段复用路由结果
--phase <阶段>      当前阶段，用于固定流程和场景加权
--flow <id>         指定固定流程 ID
--vector hash       启用离线哈希向量（演示用，不是真正的语义向量）
--file <路径>       提供当前文件信号，可重复
--dep <依赖>        提供项目依赖信号，可重复
--probe-mcp         让 audit/optimize 连接 MCP server 探测真实工具 schema 占用
--timeout <秒>      MCP 探测超时（默认 5 秒）
--apply             应用瘦身计划中的自动动作（无 --yes 时交互确认）
--yes               跳过交互确认
--record            route/plan 时读取并写入使用记录（.ctxforge/usage.json）
--reset             清空使用记录
--force             强制重新路由
--json              输出 JSON
```

## 供给层能力

- **指令文件 glob 展开**：`opencode.json(c)` 的 `instructions` 支持 `docs/**/*.md`、`rules/*.md` 等通配符，审计时自动展开并统计真实 token；未匹配到文件的条目会给出提示。
- **MCP 真实工具占用**：`ctxforge mcp` 或 `ctxforge audit --probe-mcp` 会按 MCP 协议（stdio 与 streamable HTTP）连接配置里的 server，调用 `tools/list`，统计工具数量与每个工具 schema 的 token；连接失败、禁用或零工具的 server 会单独提示。默认审计不主动联网/启动进程。
- **同名技能冲突**：`scan`、`audit`、`init` 会报告被覆盖的同名技能（保留谁、忽略了谁）。
- **使用记录**：`ctxforge route --record "..."` 记录路由次数、回退、候选与选中次数；`audit` 会标出有记录但从未被选中的技能，`usage` 可查看汇总，`--reset` 清空。
- **瘦身计划与应用**：`ctxforge optimize` 把建议分成“可自动应用”（例如给无场景或长期未使用的技能写入 frontmatter `metadata.opencode/autoinvoke: false`，只改最小片段、保留其余内容）和“需要人工处理”（拆分过长指令文件、处理冲突、审查/禁用高占用 MCP）；`--apply` 会先展示再确认，`--yes` 可跳过确认，`--json` 便于脚本消费。
- **init 触发词推断**：从技能描述的“当用户要求 X、Y 时使用”、引号短语、顿号/逗号拆分以及技能名称生成初始 `triggers`，减少手工填写。

## 配置

完整示例见 [`examples/ctxforge.config.json`](examples/ctxforge.config.json)。

```jsonc
{
  "version": 1,
  "skills": [
    {
      "id": "test-case-xmind",
      "name": "Test Case Xmind Generator",
      "description": "...",
      "path": ".opencode/skills/test-case-xmind/SKILL.md",
      "triggers": ["测试点", "生成测试点", "测试用例"],
      "antiTriggers": ["只生成测试代码"],
      "scenarios": { "testing": 1.0, "e2e": 0.7 },
      "tokens": 3700
    }
  ],
  "scenarios": {
    "testing": {
      "keywords": ["测试", "测试点", "用例", "断言", "e2e"],
      "fileGlobs": ["tests/**", "*.test.js"],
      "projectSignals": { "dependencies": ["@playwright/test", "vitest"] },
      "skillWeights": {
        "test-case-xmind": 1.0,
        "test-code-generator": 0.9
      }
    }
  },
  "flows": {
    "test-delivery": {
      "triggers": ["完整测试交付流程", "测试交付"],
      "steps": [
        { "skill": "page-scanner", "phase": "recon", "required": false, "optional": true },
        { "skill": "test-case-xmind", "phase": "design", "required": true },
        { "skill": "test-code-generator", "phase": "code", "required": true },
        { "skill": "test-knowledge-archive", "phase": "archive", "required": true }
      ]
    }
  },
  "routing": {
    "topK": 3,
    "threshold": 0.25,
    "margin": 0.08,
    "highConfidence": 0.6,
    "relativeThreshold": 0.85,
    "maxTokens": 12000,
    "scenarioThreshold": 0.15,
    "flowThreshold": 0.6,
    "fusion": "weighted",
    "rrfK": 60,
    "vectorThreshold": 0.2,
    "weights": {
      "scenario": 0.35,
      "keyword": 0.45,
      "vector": 0.1,
      "usage": 0.1
    },
    "fallback": {
      "enabled": true,
      "candidates": 3,
      "searchLimit": 5
    }
  }
}
```

### 字段

**skill**

| 字段 | 说明 |
| --- | --- |
| `id` | 唯一 ID，显式调用用 `@id` |
| `path` | `SKILL.md` 路径；配置里可以不写 `tokens`，会自动 hydrate |
| `triggers` | 触发短语，关键词召回的核心；写得越像用户原话越好 |
| `antiTriggers` | 反触发短语；支持简单否定识别（“不要生成测试代码”不会误伤“生成测试代码”） |
| `scenarios` | 场景权重映射，如 `{ "testing": 1.0, "e2e": 0.7 }` |
| `tokens` | 正文 token 估算；不写时按正文自动估算 |
| `autoinvoke` | 是否在启动时向模型广告；`false` 表示只能显式或按需加载 |

**scenario**（多标签，不是互斥分类）

| 字段 | 说明 |
| --- | --- |
| `keywords` | 场景触发词 |
| `fileGlobs` | 当前文件命中这些 glob 时加权 |
| `projectSignals` | 依赖、配置文件等静态信号 |
| `skillWeights` | 场景内各技能的权重 |
| `phase` | 可选的阶段绑定 |

**flow**（关键流程固定技能 ID）

| 字段 | 说明 |
| --- | --- |
| `triggers` | 命中流程的强触发短语 |
| `steps[].skill` | 固定技能 ID |
| `steps[].phase` | 当前阶段 |
| `steps[].required` / `optional` | 预算裁剪时的保留策略 |

**routing**

| 字段 | 说明 |
| --- | --- |
| `threshold` | 最低分，低于走回退 |
| `margin` | 第一名与第二名的最小差距 |
| `highConfidence` | 高于该值时，即使差距小也按多技能处理 |
| `relativeThreshold` | 候选分数至少为第一名的比例，避免“带一个低相关技能” |
| `maxTokens` | 选中技能正文的 token 预算 |
| `fusion` | `weighted` 或 `rrf` |
| `weights` | 场景 / 关键词 / 向量 / 使用频率的融合权重；缺失信号会自动重新归一化 |

## 路由流程

```text
用户请求
  │
  ├─ 显式信号：@skill-id / --flow / 会话继承的流程
  │
  ├─ 固定流程匹配（命中则按阶段只加载当前步骤）
  │
  ├─ 会话缓存：同 session + 同 phase 直接复用
  │
  ├─ 场景打分：关键词 + 文件 glob + 项目信号 + 阶段（多标签）
  │
  ├─ 混合召回：
  │    ├─ 关键词：中文 bigram / 英文词，覆盖 triggers + name + tags
  │    ├─ BM25：triggers ×3 + name ×2 + description
  │    └─ 向量：可选（离线哈希 / HTTP embedding）
  │
  ├─ 融合排序：归一化加权或 RRF
  │
  ├─ 决策：threshold + margin + relativeThreshold + topK
  │
  ├─ 预算：applyBudget，按分数保留，超预算降级
  │
  └─ 回退：no_match / low_confidence / ambiguous / budget_exceeded / explicit_missing
```

优先级：

```text
显式 @技能 > 固定流程 > 场景+混合路由 > 回退候选
```

### 场景打分

- 每个场景独立计算，保留所有超过 `scenarioThreshold` 的场景，形成多标签分布
- 原始分 = `0.6 * keyword + 0.2 * file + 0.15 * project + 0.05 * phase`
- 再做最大值归一化
- 技能的场景先验 = 所有 active 场景中 `场景分 × 技能权重` 的最大值

### 混合召回

- **关键词覆盖**：把请求和技能 triggers/name/tags 都切成中文 bigram + 英文词
- **BM25**：对 triggers 重复加权，负责候选内部排序
- **向量**：
  - `--vector hash`：零依赖离线哈希，只捕捉词形重叠，适合演示
  - `createHttpEmbedding({ url, model, apiKey })`：OpenAI 兼容 `/embeddings` 接口，用于真实语义召回
- **融合**：
  - `weighted`：每路归一化后按权重相加
  - `rrf`：关键词和向量按排名做 Reciprocal Rank Fusion

### 回退

| reason | 场景 |
| --- | --- |
| `no_match` | 没有候选 |
| `low_confidence` | 最高分低于阈值 |
| `ambiguous` | 前两名太接近且置信度不高，返回候选让调用方/用户确认 |
| `budget_exceeded` | 预算裁剪后为空或丢弃了部分候选 |
| `explicit_missing` | 指定的流程/技能不存在 |

## 作为库使用

```js
import { createRouter, loadConfig, createHttpEmbedding } from 'ctxforge';

const config = await loadConfig('ctxforge.config.json');
const router = await createRouter(config, {
  cwd: process.cwd(),
  // 可选：真实语义向量
  // embeddingProvider: createHttpEmbedding({
  //   url: 'https://api.openai.com/v1/embeddings',
  //   model: 'text-embedding-3-small',
  //   apiKey: process.env.OPENAI_API_KEY,
  // }),
});

const result = await router.route('写 e2e 测试代码', {
  sessionId: 'session-1',
  phase: 'code',
  files: ['tests/demo/e2e/demo.spec.js'],
  projectSignals: { dependencies: ['@playwright/test'] },
});

console.log(result.selected.map((item) => item.id));
// ['test-code-generator']
```

`result` 结构：

```js
{
  mode: 'skills' | 'flow' | 'fallback',
  scenarios: [{ id, score, reasons, components }],
  flow: { id, phase, current, next, steps } | null,
  selected: [{ id, name, path, score, tokens, reasons, components }],
  dropped: [...],
  candidates: [...],
  estimatedTokens,
  overBudget,
  fallback: { reason, mode, candidates, hint } | null,
  cached: false,
  warnings: []
}
```

## 与 OpenCode 集成

当前版本提供的是核心库和 CLI，OpenCode 侧可以这样接：

1. **启动前**：用 `ctxforge audit --probe-mcp` 检查技能描述、指令文件、MCP 真实工具占用；用 `ctxforge optimize` 生成瘦身计划，确认后 `--apply`。
2. **生成配置**：用 `ctxforge init` 扫描 `.opencode/skills`（自动推断初始触发词），补充场景和流程。
3. **运行时路由**：在插件或外部编排层调用 `createRouter().route()`，根据返回的 `selected[].path` 只加载当前步骤的技能正文。
4. **固定流程**：把多步骤工作流写成 `flows`，按 `phase` 推进；会话内会自动继承流程 ID。
5. **显式兜底**：用户可以用 `@skill-id` 绕过路由；路由失败时返回 `fallback.candidates` 或提示用户确认。

一个插件里的典型用法：

```js
import { createRouter, loadConfig } from 'ctxforge';

const config = await loadConfig('ctxforge.config.json');
const router = await createRouter(config, { cwd: process.cwd() });

// 每条用户消息或阶段切换时
const decision = await router.route(userText, {
  sessionId,
  phase: currentPhase,
});

// 只把 decision.selected 中的技能正文注入上下文
```

OpenCode V2 插件可以用 `session.hook("context", ...)` 在请求发出前过滤 `event.system` / `event.tools`，但动态修改 system 可能影响 prompt cache，建议按会话/阶段稳定，而不是每轮重算。

## 当前限制与后续

**已实现（v0.1）**

- 供给层：技能扫描、同名冲突报告、OpenCode 配置读取、instructions glob 展开、启动常驻估算、MCP 真实工具 schema 探测、使用记录、瘦身建议与确认后应用、init 触发词推断
- 选择层：多标签场景、关键词 + BM25 + 可选向量、加权/RRF 融合、固定流程、反触发词、回退
- 运行层：token 预算裁剪、Context Pack、会话内稳定与流程继承
- CLI：scan / audit / mcp / optimize / usage / route / plan / validate / init / demo
- 56 个测试

**后续可以做**

- OpenCode 插件适配：把 `route()` 结果真正用于 `context` hook 与按需加载工具
- 真实 embedding provider 的 CLI 配置（`--embedding-url` / `--embedding-model`）
- LLM 精排：对 top-k 候选做一次“适用/不适用”判断
- 评估集与指标：recall@k、precision@k、回退率、错误加载率、每次任务 token
- 自动把 MCP 禁用建议写回 opencode.json(c)（目前只做人工提示，避免破坏 JSONC 注释）
- 更精确的 tokenizer（可选接入 provider tokenizer）

**已知限制**

- token 估算用启发式规则，不是精确 tokenizer
- 会话缓存是进程内内存；CLI 单次调用之间不共享，需要 `--flow` 显式指定流程
- 离线哈希向量不是真正语义向量；语义召回请接 `createHttpEmbedding`
- MCP 探测需要本机可启动对应 server 或可访问 URL，默认 `audit` 不主动探测；探测到的不是 OpenCode 实际注入的全部工具包装开销
- 瘦身计划目前只自动修改 `SKILL.md` frontmatter（`autoinvoke:false`）；指令文件拆分、冲突清理、MCP 禁用仍需人工确认处理
- 使用记录默认关闭，需要 `--record` 显式开启，写入项目目录 `.ctxforge/usage.json`

## Skill trigger evaluation

`skill-trigger-eval/` 是独立评估项目，用来验证“模型按需调用检索工具，而不是启动时加载全部技能”的方案：

- 只使用 AI 从技能正文生成的 examples 做向量召回；
- 固定返回 top-5 候选摘要，由模型看标题/描述选择；
- 选中后才加载该技能正文；
- 包含触发准确率评测、examples-only 检索评测、约束审计和复现报告。

详见 [`skill-trigger-eval/README.md`](skill-trigger-eval/README.md) 与 [`skill-trigger-eval/VECTOR_RETRIEVAL_REPORT.md`](skill-trigger-eval/VECTOR_RETRIEVAL_REPORT.md)。
