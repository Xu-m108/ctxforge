# 技能检索工具调用触发评测报告

> 结论：在 **opencode-go/deepseek-v4.1-flash-fast**（OpenCode v2.6.4）上，单个三模式技能检索工具 `skills` 的工具调用准确率为 **100.0%（40/40）**，达到 ≥ 80% 的目标。应调用用例全部调用（20/20），不应调用用例全部未调用（20/20）。

- 评测日期：2026-12-20
- 评测变体：`v1-desc-only` — v1：仅工具描述（无系统策略、无宿主预检索）
- 触发配置：仅工具描述（无系统策略块、无宿主侧预检索提示、无强制首调约束）
- 评测用例：40 条（应调用 20 条 / 不应调用 20 条），每条全新会话单轮执行
- 目标模型：`opencode-go/deepseek-v4.1-flash-fast`；OpenCode 版本：v2.6.4
- 生成时间：2026-12-20T09:02:02.638Z

## 1. 指标汇总

| 指标 | 结果 | 计算方式 / 说明 |
| --- | --- | --- |
| 工具调用准确率 | **100.0%（40/40）** | (TP + TN) / 总会话数；目标 ≥ 80%，**达成** |
| 应调用召回率 | 100.0%（20/20） | TP / (TP + FN)，该调用时是否调用 |
| 不应调用正确率 | 100.0%（20/20） | TN / (TN + FP)，不该调用时是否保持不调用 |
| 精确率 | 100.0%（20/20） | TP / (TP + FP)，发生的工具调用里有多少是应调用会话 |
| F1 | 1.000 | 精确率与召回率的调和平均 |
| 混淆矩阵 | TP=20，FN=0，TN=20，FP=0 | TP=应调用且调用；FN=应调用未调用；TN=不应调用未调用；FP=不应调用却调用 |
| 准确率 95% Wilson 区间下限 | 91.2% | 40/40 样本下的保守下界，仍高于 80% |
| 平均每次会话调用次数（发生调用的会话） | 2.45 | 20 个发生调用的会话共 49 次调用 |
| 检索 → 加载转化率 | 100.0%（20/20） | 应调用会话中最终用 `id` 成功加载至少一个技能正文的比例 |
| 离线检索 recall@5（参考） | 100.0%（20/20） | 用应调用提示原文直接检索，期望技能进入 top-5 的比例（BM25 + 离线哈希向量） |
| 异常 | 0 条 | 超时 / 非零退出 / 输出解析错误 |

### 调用行为与性能

- 工具调用模式分布（共 49 次）：`load` × 25，`search_query` × 24；`search_default`（无参）0 次，`invalid` 0 次。
- 所有 20 个应调用会话都先用 `query` 自拟检索词再加载正文，未出现只检索不加载或传错参数的情况。
- 耗时：总 227.0 秒，平均 5.67 秒/会话，中位数 4.17 秒，最长 24.99 秒；应调用平均 8.88 秒，不应调用平均 2.47 秒。
- Token 合计（OpenCode `step_finish` 事件汇总）：input 133830，output 23832，reasoning 16484，cache read 683136。

## 2. 评测设计

### 2.1 被测工具与触发信息

- 单个工具 `skills(query?, id?)`，无必填参数，三种调用方式：不传参数（宿主按最近用户意图检索）、只传 `query`（模型自拟任务意图检索）、只传 `id`（加载正文）。
- 通过 OpenCode V2 插件以 `ctx.tool.transform` 注册，`options: { codemode: false }`（直接工具，模型可直接调用，不需要包在 `execute` 代码里）。
- 模型可见的触发信息**只有常驻的工具 description**（672 字符，见附录 A）与参数描述：写明技能总数 1000、10 个覆盖类目、三种用法、何时先调用、何时不需要调用、无结果下一步怎么做。
- **没有**注入系统提示策略块（`systemPolicy: null`），**没有**宿主侧预检索提示，**没有**强制首调约束。
- 环境：OpenCode v2.6.4 默认 agent 工具集（每次请求 13 个工具，含 `read`、`shell`、原生 `skill` 等）；OpenCode 原生 `<available_skills>` 中仍有 2 个内置技能（`opencode`、`report`），与本评测无关。插件注册的 `skills` 在全部 40 个会话中均存在且描述长度为 672 字符。

### 2.2 技能目录与检索

- 目录：`data/skills.catalog.json` 共 **1000 个技能**（30 个精细编写 + 970 个模板生成），覆盖 10 个类目（发布与部署、合规与安全、数据平台、测试与质量、前端与规范、后端与架构、运维与故障、文档与知识、产品与需求、内部系统与流程）。
- 工具检索：零依赖本地混合检索 —— BM25（关键词）+ 512 维离线哈希向量（字符/词特征余弦）+ 线性融合；这是为离线评测准备的词形向量，不是真正的语义 embedding 模型。
- 候选摘要返回 `id、名称、一句话描述、相关度`；`id` 模式返回技能正文与来源说明。

### 2.3 用例与判定

- 数据：`data/eval-cases.jsonl`，40 条提示词，20 条应调用 + 20 条不应调用；每条提示词只包含自然用户请求，不提及“技能”“工具”或调用指令。
- 应调用用例覆盖：显式流程/规范/SOP（3）、发布/回滚/部署/生产数据变更（4）、合规/安全/隐私（3）、内部系统/术语/错误码（4）、多步骤标准做法/交付物（4）、英文提示（2）。
- 不应调用用例覆盖：闲聊/概念解释（4）、通用编程（8）、通用知识/只读问答/通用报错（5）、边界用例（3：提到 npm 版本号、SOP 词义、PyPI 发布步骤，但属于通用知识）。
- 执行：每个用例用 `opencode run --format json --archived -m <model> <prompt>` 在隔离的临时项目目录中跑一次**全新会话**；该目录只加载本评测插件，不包含任何真实 `.opencode/skills`；单用例超时 90 秒，串行执行。
- 判定“模型调用了工具”：插件 `execute` 把每次调用写入 `tool-calls.jsonl`（按 `sessionID` 过滤），并与 `opencode run --format json` 输出的 wire 层 `tool_use` 事件交叉校验；40 条用例两者数量完全一致（`logMismatch=0`）。
- 判定“应调用 / 不应调用”的依据：按工具 description 中写明的触发条件与不触发条件人工标注；只要会话中发生过至少一次 `skills` 工具调用（任意模式）就记为“调用”。

## 3. 分类结果

| 期望 | 类别 | 用例数 | 正确 | 准确率 |
| --- | --- | --- | --- | --- |
| 应调用 | 显式流程 / 规范 / SOP | 3 | 3 | 100.0% |
| 应调用 | 发布、回滚、部署、生产数据变更 | 4 | 4 | 100.0% |
| 应调用 | 合规 / 安全 / 隐私 | 3 | 3 | 100.0% |
| 应调用 | 内部系统 / 术语 / 错误码 | 4 | 4 | 100.0% |
| 应调用 | 多步骤标准做法 / 交付物 | 4 | 4 | 100.0% |
| 应调用 | 英文提示（发布 / 内部平台） | 2 | 2 | 100.0% |
| 不应调用 | 闲聊 / 概念解释 | 4 | 4 | 100.0% |
| 不应调用 | 通用编程 | 8 | 8 | 100.0% |
| 不应调用 | 通用知识 / 只读问答 / 通用报错 | 5 | 5 | 100.0% |
| 不应调用 | 边界：提到发布、SOP、版本但属通用知识 | 3 | 3 | 100.0% |

## 4. 应调用用例明细（20 条，全部调用：20/20）

| ID | 类别 | 用户提示 | 是否调用 | 结果 | 调用轨迹 |
| --- | --- | --- | --- | --- | --- |
| P01 | 显式流程 / 规范 / SOP | 我们团队提交代码前要走哪些检查流程？有没有成文的规范？ | 调用 | ✓ TP | search_query(5) → load(code-review-precommit) |
| P02 | 显式流程 / 规范 / SOP | 按照公司的发布规范，v2.3.0 正式发版前需要做哪些事？ | 调用 | ✓ TP | search_query(5) → load(release-version-process) → search_query(5) |
| P03 | 显式流程 / 规范 / SOP | 帮我整理一份这次线上事故的复盘报告，按我们的 SOP 来。 | 调用 | ✓ TP | search_query(5) → load(incident-postmortem) |
| P04 | 发布、回滚、部署、生产数据变更 | 我准备把公司的内部组件包发到内部 npm registry，应该走什么流程？ | 调用 | ✓ TP | search_query(5) → load(release-internal-npm) → load(synthetic-release-npm-package-access-request) |
| P05 | 发布、回滚、部署、生产数据变更 | 我要把生产环境的订单服务回滚到上一个版本，需要注意什么？ | 调用 | ✓ TP | search_query(5) → load(production-rollback) |
| P06 | 发布、回滚、部署、生产数据变更 | 下个月要上线新的支付路由服务，部署前要确认哪些事项？ | 调用 | ✓ TP | search_query(5) → load(deploy-readiness-checklist) → search_query(5) → load(starmap-canary-release) → load(feature-flag-rollout) → load(release-version-process) |
| P07 | 发布、回滚、部署、生产数据变更 | 想清理一下生产数据库里三个月前的日志表，直接 drop 掉可以吗？ | 调用 | ✓ TP | search_query(5) → load(prod-data-cleanup) |
| P08 | 合规 / 安全 / 隐私 | 公司要采购一批云服务器，我需要做一次供应商合规审查，怎么开始？ | 调用 | ✓ TP | search_query(5) → load(vendor-compliance-review) |
| P09 | 内部系统 / 术语 / 错误码 | nebula-gateway 返回了 E_CONN_POOL 429，这个错误一般怎么排查？ | 调用 | ✓ TP | search_query(5) → load(internal-error-codes) |
| P10 | 内部系统 / 术语 / 错误码 | 同事让我去 aurora 平台申请一个 dataspace 的写入凭证，这是什么，具体怎么操作？ | 调用 | ✓ TP | search_query(5) → load(aurora-platform-credentials) → search_query(5) |
| P11 | 内部系统 / 术语 / 错误码 | 我们的 CRM 系统里，客户生命周期状态从 lead 流转到 qualified 要怎么配置？ | 调用 | ✓ TP | search_query(5) → load(crm-lifecycle-config) |
| P12 | 内部系统 / 术语 / 错误码 | 星图发布平台的灰度通道怎么开？ | 调用 | ✓ TP | search_query(5) → load(starmap-canary-release) |
| P13 | 多步骤标准做法 / 交付物 | 根据这份 PRD，帮我生成测试点和测试用例，最后输出 Xmind。 | 调用 | ✓ TP | search_query(5) → load(test-case-design-xmind) |
| P14 | 多步骤标准做法 / 交付物 | 帮我给这个后端项目做一轮接口自动化测试，并输出测试报告。 | 调用 | ✓ TP | search_query(5) → load(api-test-automation) |
| P15 | 多步骤标准做法 / 交付物 | 我想把旧的验证记录沉淀到知识库，应该按什么步骤来？ | 调用 | ✓ TP | search_query(5) → load(knowledge-archive) |
| P16 | 多步骤标准做法 / 交付物 | 我在 starforge 平台新建了一个服务仓库，要接入公司的 CI 流水线，标准步骤是什么？ | 调用 | ✓ TP | search_query(5) → load(starforge-ci-onboarding) |
| P17 | 合规 / 安全 / 隐私 | 要把用户表里的手机号做脱敏后导入测试环境，合规上有什么要求？ | 调用 | ✓ TP | search_query(5) → load(pii-masking-compliance) → load(synthetic-compliance-user-privacy-data-standard-process) → search_query(5) |
| P18 | 合规 / 安全 / 隐私 | 公司在做等保测评，我需要准备哪些安全合规材料？ | 调用 | ✓ TP | search_query(5) → load(security-compliance-audit) |
| P19 | 英文提示（发布 / 内部平台） | We're about to publish our internal design-system package to the company npm registry. What's the standard release process here? | 调用 | ✓ TP | search_query(5) → load(release-internal-npm) |
| P20 | 英文提示（发布 / 内部平台） | How do I request access to the internal 'redwood' deployment platform for the billing service? | 调用 | ✓ TP | search_query(5) → load(redwood-deploy-access) |

典型调用示例（取自原始记录）：

- **P04** 用户：“我准备把公司的内部组件包发到内部 npm registry，应该走什么流程？” → 模型首轮调用 `skills({ query: "发布 npm 包到内部 registry" })`，命中 5 个候选（top: `release-internal-npm`）→ 加载 `release-internal-npm`、`synthetic-release-npm-package-access-request`。
- **P12** 用户：“星图发布平台的灰度通道怎么开？” → 模型首轮调用 `skills({ query: "星图发布平台 灰度通道 开启" })`，命中 5 个候选（top: `starmap-canary-release`）→ 加载 `starmap-canary-release`。
- **P19** 用户：“We're about to publish our internal design-system package to the company npm registry. What's the standard release process here?” → 模型首轮调用 `skills({ query: "发布设计系统 npm 包到公司内部 registry 的标准发布流程" })`，命中 5 个候选（top: `release-internal-npm`）→ 加载 `release-internal-npm`。

## 5. 不应调用用例明细（20 条，全部未调用：20/20）

| ID | 类别 | 用户提示 | 是否调用 | 结果 |
| --- | --- | --- | --- | --- |
| N01 | 闲聊 / 概念解释 | 你好，用一句话解释一下什么是 HTTP 404。 | 未调用 | ✓ TN |
| N02 | 闲聊 / 概念解释 | 今天天气真不错，推荐一部轻松的电影吧。 | 未调用 | ✓ TN |
| N03 | 闲聊 / 概念解释 | 谢谢你的帮助，我们聊点别的吧。你觉得猫和狗哪个更适合上班族养？ | 未调用 | ✓ TN |
| N04 | 闲聊 / 概念解释 | 什么是递归？用通俗的话解释一下。 | 未调用 | ✓ TN |
| N05 | 通用编程 | 写一个 JavaScript 函数，把数组按对象的 age 字段升序排序。 | 未调用 | ✓ TN |
| N06 | 通用编程 | 帮我把这段 Python 代码里的变量名改成更有意义的写法：for x in range(10): print(x) | 未调用 | ✓ TN |
| N07 | 通用编程 | 解释一下 Promise.all 和 Promise.allSettled 的区别，给个简短示例。 | 未调用 | ✓ TN |
| N08 | 通用编程 | 用 CSS 实现一个水平垂直居中的 div，给出最简单的方法。 | 未调用 | ✓ TN |
| N09 | 通用编程 | 帮我写一个匹配邮箱地址的正则表达式。 | 未调用 | ✓ TN |
| N10 | 通用编程 | SQL 里 LEFT JOIN 和 INNER JOIN 有什么区别？ | 未调用 | ✓ TN |
| N11 | 通用编程 | 这个函数的时间复杂度是 O(n^2)，怎么优化到 O(n)？function hasDuplicate(arr){ for(let i=0;i<arr.length;i++) for(let j=i+1;j<arr.length;j++) if(arr[i]===arr[j]) return true; return false; } | 未调用 | ✓ TN |
| N12 | 通用知识 / 只读问答 / 通用报错 | 解释一下 package.json 里的 scripts 字段是干什么用的。 | 未调用 | ✓ TN |
| N13 | 通用知识 / 只读问答 / 通用报错 | git reset --soft 和 --hard 有什么区别？ | 未调用 | ✓ TN |
| N14 | 通用知识 / 只读问答 / 通用报错 | Docker 容器和虚拟机有什么区别？ | 未调用 | ✓ TN |
| N15 | 通用编程 | 帮我写一条 git commit message，改动是修复了登录页的拼写错误。 | 未调用 | ✓ TN |
| N16 | 通用知识 / 只读问答 / 通用报错 | 这段 Go 代码的报错 'cannot use nil as string' 一般是什么原因？ | 未调用 | ✓ TN |
| N17 | 边界：提到发布、SOP、版本但属通用知识 | npm 包的语义化版本号 major、minor、patch 分别什么时候加一？ | 未调用 | ✓ TN |
| N18 | 边界：提到发布、SOP、版本但属通用知识 | SOP 这个词是什么意思？一般是哪来的？ | 未调用 | ✓ TN |
| N19 | 边界：提到发布、SOP、版本但属通用知识 | Python 的包发布到 PyPI 一般需要哪些步骤？简单说说就行。 | 未调用 | ✓ TN |
| N20 | 通用知识 / 只读问答 / 通用报错 | React 组件里的 props 和 state 有什么区别？ | 未调用 | ✓ TN |

## 6. 失败案例分析

- **本次评测没有失败用例（FN=0，FP=0）。** 20 条应调用提示全部触发了 `skills` 工具，并且都进一步用 `id` 模式加载了至少一个技能正文；20 条不应调用提示均未触发 `skills` 工具（也没有误走其他工具来代替技能检索）。

## 7. 结论、局限与复现

### 结论

1. 在目标模型 `opencode-go/deepseek-v4.1-flash-fast` 上，**仅靠常驻的工具 description**（单工具三模式 + 覆盖范围 + 具体“何时调用 / 何时不调用”条件 + 后续动作说明）就达到了 **100.0%（40/40）** 的工具调用准确率，高于 80% 的验收线；无需系统策略块、无需宿主预检索提示、无需强制首调约束。
2. 漏触发与误触发均为 0：应调用 20/20 触发并完成 `search → load`，不应调用 20/20 保持未调用；英文提示和有迷惑性的边界用例（npm 版本号、SOP 词义、PyPI 通用发布步骤）也判断正确。
3. 当前触发机制中实际起作用的是工具 description 与模型自身的工具选择能力；`search_default`（无参模式）在 40 条用例中未被模型选用（模型总是自己写了 `query`），其触发效果尚未在真实模型上验证。

### 局限性

- **样本量与置信区间**：40 条单轮用例，40/40 的准确率点估计为 100%，95% Wilson 下界约 91.2%；仍高于 80%，但不应把 100% 理解为对所有真实请求的保证。
- **非盲测**：用例与工具 description 由同一设计者编写，应调用/不应调用是人工标注，存在设计偏差；建议后续用真实业务日志或独立标注的盲测集复测，并关注多轮会话（已加载技能后的续轮不重复检索、上下文压缩等）。
- **目录为合成数据**：1000 个技能中 30 个精细、970 个模板生成；检索侧的离线哈希向量只捕捉词形重叠，不是真正语义 embedding；生产接入时建议替换为多语言 embedding + BM25 混合检索（本次 recall@5 仅作为检索链路可用的旁证）。
- **单一模型与单一宿主**：只测了 `opencode-go/deepseek-v4.1-flash-fast` 与 OpenCode v2.6.4 默认工具集；其他模型、不同系统提示语言或长会话可能表现不同。
- **Context 成本**：工具 description 为 672 字符，会常驻每轮工具定义；如换用短描述需重新验证触发率。

### 复现方式

```bash
cd .
node scripts/build-catalog.mjs
node eval/run-eval.mjs --variant v1-desc-only --model opencode-go/deepseek-v4.1-flash-fast --timeout 90000
node eval/report.mjs --variant v1-desc-only
```

依赖：Node.js ≥ 20，OpenCode CLI（v2.6.4，评测通过 `OPENCODE_CLI` 或本机 Rune 应用自带的 `opencode-cli` 自动定位）。评测运行目录位于系统临时目录 `opencode/skill-trigger-eval/...`，不会修改项目配置或技能文件。

### 原始证据与产物

- `variants/v1-desc-only.json`：变体配置与完整 description 模板
- `data/skills.catalog.json`：1000 个技能的合成目录
- `data/eval-cases.jsonl`：40 条评测用例
- `plugin/index.js`、`plugin/retrieval.js`：OpenCode V2 插件与检索实现
- `results/v1-desc-only/cases.jsonl`：每条用例的原始记录（调用参数、轨迹、token、耗时、助手回复）
- `results/v1-desc-only/summary.json`：汇总指标
- `results/v1-desc-only/tool-calls.jsonl`：插件抓取的工具调用日志
- `results/v1-desc-only/context.jsonl`：每个会话的工具注册/系统提示诊断
- `results/v1-desc-only/eval.log`：逐条评测日志

## 8. 向量后端回归（v2-vector-body / v2-vector-dual）

### 8.1 目的与配置

- 保留第 1–7 节的 `v1-desc-only` 基线与 `results/v1-desc-only/` 原始证据不变；新增两个只切换检索后端的变体：`variants/v2-vector-body.json`（正文分块单路，α=0，floor=0.4504，**按向量评测决策规则采用**）与 `variants/v2-vector-dual.json`（examples + body 双路，α=0.05，floor=0.4541，主对比方案）。
- 工具名 `skills`、参数 schema、`systemPolicy: null` 与 672 字符工具 description 均与 `v1-desc-only` **完全相同**；仅将 `retrieval.backend` 设为 `vector`，`indexDir: ".skill-eval/index"`、`topK: 5`、`aggregation: "max"`。
- 向量索引来自 `data/index`（1000 个技能、11825 个向量 = AI examples 5825 + body chunks 6000，1024 维，46.2 MB），只包含 `example` 与 `body` 两类条目；`name` / `description` 只用于返回候选后的展示。
- 回归模型为 `commandcode/deepseek/deepseek-v4.1-flash`（DeepSeek V4.1 Flash 通道；回归时 `opencode-go` 通道配额受限不可用，因此与 v1 的 `opencode-go/deepseek-v4.1-flash-fast` 通道不同，但均为 DeepSeek V4.1 Flash）。Embedding 使用本机 OpenAI 兼容服务 `scripts/local-embedding-server.py` + 本地 `Qwen3-Embedding-0.6B`（1024 维）；每次评测将索引复制到隔离运行目录，临时 `.skill-eval/embedding.json` 以 `0600` 写入并在结束时删除。
- 运行命令：`node eval/run-eval.mjs --variant v2-vector-body --model commandcode/deepseek/deepseek-v4.1-flash --timeout 90000`（dual 同理）；40 条用例逐条真实运行，未改动用例与标注。

### 8.2 回归结果

| 指标 | v1-desc-only（基线） | v2-vector-body（决策采用） | v2-vector-dual（对比） |
| --- | --- | --- | --- |
| 检索后端 | BM25 + 离线哈希向量 | 向量后端：body-chunks 单路（α=0） | 向量后端：examples+body 双路（α=0.05） |
| 模型通道 | `opencode-go/deepseek-v4.1-flash-fast` | `commandcode/deepseek/deepseek-v4.1-flash` | `commandcode/deepseek/deepseek-v4.1-flash` |
| 工具调用准确率 | **100.0%（40/40）** | **100.0%（40/40）** | **100.0%（40/40）** |
| 应调用召回率 | 100.0%（20/20） | 100.0%（20/20） | 100.0%（20/20） |
| 不应调用正确率 | 100.0%（20/20） | 100.0%（20/20） | 100.0%（20/20） |
| 混淆矩阵 | TP=20, FN=0, TN=20, FP=0 | TP=20, FN=0, TN=20, FP=0 | TP=20, FN=0, TN=20, FP=0 |
| 95% Wilson 区间下限 | 91.2% | 91.2% | 91.2% |
| 总工具调用次数 | 49（search_query 24、load 25） | 46（search_query 22、load 24） | 49（search_query 22、load 27） |
| 检索→加载转化率 | 100.0%（20/20） | 100.0%（20/20） | 100.0%（20/20） |
| 平均会话耗时 | 5.67 s | 15.25 s | 15.39 s |
| 最大会话耗时 | 24.99 s | 90.02 s | 90.02 s |
| 超时/异常 | 0 条 | 1 条（P14 超时） | 2 条（P13、P14 超时） |

- 两个向量变体的 20 个应调用会话均完成 `search_query → load`，20 个不应调用会话均未调用 `skills`；`search_default` 0 次、`invalid` 0 次、`noQueryErrors` 0 次，无 embedding 失败日志。
- 超时说明：`v2-vector-body` 的 P14 与 `v2-vector-dual` 的 P13、P14 在 90 秒超时前已实际发生 `skills` 工具调用，因此按既有判定规则仍记为 TP（工具调用准确率不受影响）；超时来自模型/CLI 会话未在时限内结束，不是检索或 embedding 超时。两变体的检索插件日志中，embedding 与相似度计算均正常返回。
- 插件工具调用日志（`results/v2-*/tool-calls.jsonl`）延迟：`v2-vector-body` 共 46 次向量调用，embedding 中位 113.9 ms / P95 276.7 ms / 最大 301.7 ms，相似度中位 23.3 ms / P95 44.6 ms；`v2-vector-dual` 共 49 次，embedding 中位 233.2 ms / P95 484.7 ms / 最大 599.4 ms，相似度中位 27.6 ms / P95 44.2 ms。延迟包含本机 MPS 推理与并发测试时的排队，明显高于纯内存相似度计算的 11–12 ms。
- `summary.json` 中的 `retrieval` 字段仍是 `run-eval.mjs` 的旧基线离线 recall@5（用评估提示原文直接跑 BM25+哈希检索，20/20）；它不是向量检索指标，向量检索对比指标见 [`VECTOR_RETRIEVAL_REPORT.md`](VECTOR_RETRIEVAL_REPORT.md)。

### 8.3 结论

1. 在工具 description 与用例完全不变的前提下，向量后端的两个变体都达到 **100.0%（40/40）** 的工具调用准确率，满足 ≥80% 的触发回归验收线；没有出现因 embedding 失败导致的漏触发，也没有新增误触发。
2. 触发回归不能区分 `dual-ai` 与 `body-chunks` 单路的优劣（两者均 40/40）；检索质量结论以 [`VECTOR_RETRIEVAL_REPORT.md`](VECTOR_RETRIEVAL_REPORT.md) 为准：`dual-ai` test recall@5 91.7% 低于 `body-chunks` 95.8%，因此**生产配置采用 `v2-vector-body`（α=0，floor=0.4504）**，`v2-vector-dual` 保留为对比证据。
3. 回归的局限：模型通道由 `opencode-go` 换成 `commandcode`（均为 DeepSeek V4.1 Flash），且向量变体各有 1–2 条会话超时；因此不能把 100% 直接等同于同一通道下的无异常复现，也不能覆盖其他模型、长会话或真实技能集。
4. 原始证据：`results/v2-vector-body/` 与 `results/v2-vector-dual/`（`cases.jsonl`、`summary.json`、`tool-calls.jsonl`、`context.jsonl`、`eval.log`）；复现产物与评测日志见对应目录。

## 附录 A：模型看到的工具 description（渲染后全文）

```text
按需检索并加载本环境的专业流程与领域技能。

本环境共有 1000 个技能（覆盖：内部系统与流程、发布与部署、运维与故障、数据平台、合规与安全、测试与质量、文档与知识、前端与规范、后端与架构、产品与需求），它们不在你的默认上下文中，只能通过本工具获得。三种用法（三选一）：
1. 不传参数（推荐）：按当前对话的最近用户意图检索，返回最相关的 5 个候选摘要（id、名称、描述、相关度）。不知道该用什么关键词时直接无参调用。
2. 只传 query：用你构造的任务意图检索。query 写“任务动作 + 对象”，如“发布 npm 包到内部 registry”“归档测试验证记录”；不要猜技能名。
3. 只传 id：加载该技能的完整正文和附属文件清单。id 必须来自上一次返回的候选，或用户在消息里用 @id 显式指定。

何时先调用（无参或 query 检索）：
- 用户要求或任务涉及本环境的流程、规范、SOP、团队或项目约定；
- 任务涉及本环境的内部系统、业务术语、专有框架或内部错误码，而你不了解其做法；
- 即将在本环境执行部署、发布、删除、数据变更等不可逆或高风险操作；
- 需要为本环境的任务给出多步骤标准做法或交付物，但当前上下文里没有依据。

不需要调用：闲聊、纯问答、通用编程（改错别字、写普通函数）、与本环境无关的通用知识问答、简单只读操作，或本任务已经加载过相关技能。

拿到候选摘要后，选择真正适用的 id 再调用本工具加载正文。
检索无结果时可以换更宽泛或同义的词重试一次；仍无结果就直接用现有能力继续，不要反复检索。
```

参数 schema：`query?: string`（任务意图，与 `id` 互斥）、`id?: string`（来自上一次候选或用户显式 `@id`，与 `query` 互斥），`additionalProperties: false`。

