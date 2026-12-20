#!/usr/bin/env node
// 生成向量评测语料 data/vector-corpus.json：在旧目录元数据基础上为每个技能生成更丰富的 SKILL.md 风格正文。
// 正文用于向量匹配（chunk 化）；examples 一律留空占位，由 scripts/synth-examples.mjs 只读正文自动生成并回填。
// 保留已存在的 examples（bodyHash 未变化时）。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chunkBody, estimateTokens, stripFrontmatter } from '../plugin/chunker.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function sha256(text) {
  return `sha256:${createHash('sha256').update(String(text)).digest('hex')}`;
}

const TEMPLATES = {
  release: {
    pre: [
      '已确认待发布对象（{name}）的目标版本号、负责人与代码/配置评审结论。',
      '已具备制品库或发布平台权限、发布窗口与回滚方案；涉及生产环境时已提交变更单并完成审批。',
    ],
    steps: [
      '确认 {name} 的目标版本、发布窗口与影响范围，在变更单中登记关键时间点。',
      '完成发布前检查清单：依赖版本、环境配置差异、制品完整性、回滚点与值班安排。',
      '在预发或灰度通道执行 {name} 的验证，观察核心指标与日志，记录验证结果。',
      '按审批结论在发布窗口执行正式发布，保留制品与版本标签，并同步通知相关方。',
      '发布后进行冒烟验证；若指标异常，按回滚预案恢复到上一稳定版本并记录复盘项。',
    ],
    terms: ['语义化版本（major.minor.patch）与预发布标签', '制品库、发布通道（stable/canary）与制品签名', '变更单、发布窗口、灰度批次、回滚点'],
    notes: [
      '发布窗口外或涉及生产环境的变更，需要提前完成变更审批，不要在未确认回滚点的情况下直接发布。',
      '制品与版本标签必须可追溯；回滚后要在变更单中补充回滚原因与验证记录。',
      '灰度阶段不要一次性放量到全量，至少观察一个完整监控周期。',
    ],
    refs: ['发布变更管理规范', '制品库与版本标签使用说明', '线上回滚预案模板'],
  },
  compliance: {
    pre: [
      '已明确 {name} 涉及的数据范围、系统边界、责任人与合规负责人。',
      '已完成数据分级或风险初评，确认需要留存的审批记录、授权凭据与审计日志。',
    ],
    steps: [
      '梳理 {name} 涉及的个人信息、敏感数据与外部依赖，形成清单并标注风险等级。',
      '核验授权范围与最小权限原则，确认访问主体、用途、期限和审批链路。',
      '按规范执行脱敏、加密、日志留存或供应商评估等控制措施，并保存证据材料。',
      '提交合规审查或备案，处理评审意见并记录结论；未通过前不得进入生产环节。',
      '上线后定期复核权限与审计日志，发现异常按安全事件流程上报并跟踪整改。',
    ],
    terms: ['最小权限、职责分离与审批留痕', '数据分级、脱敏、加密与审计日志', '个人信息保护、等保测评与供应商评估'],
    notes: [
      '不要将生产数据明文复制到测试环境或个人设备；确需使用时必须完成脱敏与审批。',
      '涉及第三方 SDK、云服务或外部供应商时，先完成安全与合规评估再接入。',
      '审计日志与审批记录按保留周期归档，便于后续检查追溯。',
    ],
    refs: ['数据安全与隐私合规手册', '第三方供应商评估表', '安全事件上报流程'],
  },
  data: {
    pre: [
      '已明确 {name} 的业务口径、数据来源、更新频率与数据责任人。',
      '已确认目标环境（开发/测试/生产）的库表权限、调度资源与备份策略。',
    ],
    steps: [
      '梳理 {name} 的指标口径或数据模型，登记输入输出表、分区字段与血缘关系。',
      '在开发环境编写配置或 SQL，补充数据质量规则（空值、唯一性、波动范围）并自测。',
      '提交评审并核对影响范围，按发布流程在测试环境完成全链路验证与性能检查。',
      '在调度系统登记任务依赖、告警接收人与重跑策略，按窗口发布到生产环境。',
      '上线后监控任务成功率、数据量与延迟，出现异常按数据故障预案回滚或补数。',
    ],
    terms: ['事实表、维度表、分区与数据血缘', '指标口径、数据质量校验、任务调度与重跑', '数据生命周期、冷热分层与权限分级'],
    notes: [
      '口径变更要同步更新指标字典并通知下游，避免同名指标出现多种计算方式。',
      '生产环境的大表变更或数据清理必须先备份并走变更评审，禁止直接执行破坏性语句。',
      '调度任务需配置失败告警与重跑策略，避免静默失败导致报表数据缺失。',
    ],
    refs: ['数仓建模与指标口径规范', '数据质量校验清单', '数据变更与补数流程'],
  },
  testing: {
    pre: [
      '已明确 {name} 的验收标准、目标环境、测试数据与测试范围。',
      '已准备可复现的测试环境、账号权限与监控手段，并确认缺陷分级与提交流程。',
    ],
    steps: [
      '阅读需求或设计文档，提取 {name} 的测试点并划分优先级，确认边界与异常场景。',
      '准备测试数据与用例（正常、边界、异常、权限），标注预期结果和可观察指标。',
      '执行冒烟与功能验证，按缺陷分级提交问题并附复现步骤、日志和截图。',
      '完成回归与必要的性能/兼容性检查，输出测试报告，说明覆盖率、遗留风险与结论。',
      '发布后跟踪线上反馈与监控指标，将新发现问题补充到用例库与回归清单。',
    ],
    terms: ['测试点、用例优先级、断言与预期结果', '冒烟测试、回归测试、缺陷分级与复现步骤', '自动化测试、测试报告与质量度量'],
    notes: [
      '缺陷描述要包含环境、前置条件、复现步骤、实际结果与预期结果，避免只写“有问题”。',
      '不要只覆盖正常路径，权限不足、超时、重复提交与异常输入同样需要验证。',
      '测试结论需明确说明未覆盖范围与遗留风险，避免用“测试通过”掩盖未验证项。',
    ],
    refs: ['测试用例设计指南', '缺陷分级与提交规范', '测试报告模板'],
  },
  frontend: {
    pre: [
      '已明确 {name} 的目标浏览器/终端、设计稿或交互规范与验收标准。',
      '已确认组件依赖、构建配置、埋点需求和可访问性要求。',
    ],
    steps: [
      '拆分 {name} 的界面结构与状态（加载、空态、错误、禁用），确认交互与视觉规范。',
      '按项目约定实现组件、样式与状态管理，处理国际化文案、边界情况和降级展示。',
      '补充无障碍语义（键盘操作、焦点顺序、对比度）并完成浏览器/终端兼容性验证。',
      '接入埋点与错误监控，检查首屏性能、资源体积与缓存策略，提交代码评审。',
      '在测试环境完成交互验收与视觉走查，发布后观察错误率与性能指标。',
    ],
    terms: ['组件、状态管理、Props/State 与副作用', '无障碍（a11y）、语义化标签、键盘焦点与对比度', '首屏性能、懒加载、构建产物、i18n 与埋点'],
    notes: [
      '不要把敏感信息写入前端代码、日志或埋点参数；接口鉴权必须在服务端完成。',
      '涉及公共组件或设计系统的改动要检查下游使用方，避免破坏既有样式与行为。',
      '发布前确认静态资源版本与缓存策略，避免用户长期命中旧资源。',
    ],
    refs: ['前端编码与组件规范', '无障碍检查清单', '性能优化与埋点接入指南'],
  },
  backend: {
    pre: [
      '已明确 {name} 的接口契约、调用方、数据模型与容量预期。',
      '已确认超时、重试、幂等、限流降级与可观测性要求。',
    ],
    steps: [
      '定义 {name} 的输入输出契约、错误码与版本兼容策略，补充接口文档与示例。',
      '实现核心逻辑与数据访问层，处理事务边界、幂等、并发与异常降级路径。',
      '补充单元测试与集成测试，覆盖正常、边界、超时、依赖失败与权限校验场景。',
      '配置指标、日志与链路追踪，评估容量与限流阈值，完成代码评审后按发布流程上线。',
      '上线后观察错误率、延迟与饱和度；接口变更遵循版本兼容策略并通知调用方。',
    ],
    terms: ['REST/gRPC 接口契约、错误码与版本兼容', '超时、重试、幂等、限流降级与熔断', '事务一致性、缓存、消息队列与链路追踪'],
    notes: [
      '新增字段或接口优先保持向后兼容；破坏性变更必须走版本升级与迁移计划。',
      '重试必须配合幂等设计和退避策略，避免故障时放大流量。',
      '依赖外部服务时设置合理超时与降级方案，不要让单点依赖拖垮核心链路。',
    ],
    refs: ['接口设计与版本规范', '错误码与日志规范', '容量评估与限流降级指引'],
  },
  ops: {
    pre: [
      '已明确 {name} 的影响范围、值班负责人、升级路径与通知对象。',
      '已确认监控指标、告警阈值、操作权限与应急回滚/恢复方案。',
    ],
    steps: [
      '确认 {name} 的当前状态与影响面：查看监控、日志、变更记录和近期告警。',
      '按操作手册执行前置检查（容量、副本、备份、权限），重要操作双人复核并记录时间线。',
      '在变更或处置窗口内逐步操作，每步观察关键指标；异常时立即停止并按预案回滚或隔离。',
      '通过告警与业务指标验证恢复情况，通知相关方并持续观察至少一个监控周期。',
      '留存操作记录与证据，更新值班交接与故障复盘，跟踪改进项直到关闭。',
    ],
    terms: ['SLO、告警阈值、监控指标与日志检索', '容量、副本、备份恢复与演练', '变更窗口、值班交接、升级路径与根因分析'],
    notes: [
      '生产环境操作前确认权限与影响范围，破坏性操作必须有备份与回滚方案。',
      '处置过程中记录关键时间点与命令输出，便于事后复盘与审计。',
      '告警恢复后不要立即关闭事件，确认业务指标恢复并完成复盘记录。',
    ],
    refs: ['On-call 值班手册', '故障应急预案与回滚手册', '变更操作规范'],
  },
  docs: {
    pre: [
      '已明确 {name} 的目标读者、使用场景、维护责任人与发布范围。',
      '已确认文档模板、术语表、目录索引与版本管理约定。',
    ],
    steps: [
      '收集 {name} 的背景、目标读者与核心问题，列出提纲并确认需要引用的来源材料。',
      '按模板撰写正文，补齐步骤、示例、术语解释与常见问题，避免只写结论没有上下文。',
      '交叉校对事实、链接、命令与版本号，邀请相关方评审并修订有歧义的部分。',
      '按目录与索引规范归档发布，标注负责人、更新时间和适用范围，并通知目标读者。',
      '定期检查过期内容与失效链接，按版本更新流程修订或下线旧版文档。',
    ],
    terms: ['文档模板、提纲、术语表与示例', '目录索引、版本记录、归档与权限', '评审、校对、失效链接与过期内容清理'],
    notes: [
      '涉及操作步骤的文档要写明前置条件与风险提示，避免读者直接照搬到生产环境。',
      '文档中不要粘贴真实密钥、内部密码或个人敏感信息，示例使用占位符。',
      '内容过期或链接失效时及时更新版本记录，并在旧入口标注替代文档。',
    ],
    refs: ['文档编写与评审规范', '知识库目录与归档规范', '文档模板合集'],
  },
  product: {
    pre: [
      '已明确 {name} 的目标用户、业务目标、成功指标与时间范围。',
      '已收集相关数据、用户反馈或竞品信息，并确认评审参与方。',
    ],
    steps: [
      '描述 {name} 的用户场景与问题，明确目标用户、核心价值和成功指标。',
      '拆解需求范围与优先级，补充关键流程、异常分支与验收标准（含数据与埋点口径）。',
      '与设计、研发、测试和运营评审方案，确认依赖、风险、上线节奏与灰度验证方式。',
      '按版本计划推进落地，跟踪关键指标与用户反馈，及时记录需求变更及决策依据。',
      '上线后复盘目标达成情况，将结论沉淀到需求库、指标看板或后续迭代计划。',
    ],
    terms: ['用户故事、PRD、验收标准与范围边界', '优先级、版本路线图、依赖与风险', '埋点指标、A/B 实验、灰度验证与复盘'],
    notes: [
      '需求变更要记录原因、影响范围和决策人，避免口头变更导致验收口径不一致。',
      '上线前确认埋点与指标口径，未定义成功指标的需求不做大规模放量。',
      '涉及合规或用户隐私的方案先完成评审，再进入排期和开发。',
    ],
    refs: ['PRD 与需求评审模板', '需求变更管理流程', '埋点与指标口径规范'],
  },
  internal: {
    pre: [
      '已确认 {name} 的申请人、审批人、权限范围与业务用途。',
      '已了解相关系统入口、账号要求与安全规范，并准备好必要的信息（工单、成本中心、资产编号等）。',
    ],
    steps: [
      '在对应平台或工单系统发起 {name} 申请，填写用途、范围、期限与负责人信息。',
      '按流程补充必要材料并提交直属主管或系统负责人审批，关注审批意见并及时修改。',
      '审批通过后按指引完成配置或开通，确认权限最小化并设置必要的安全选项。',
      '验证服务或权限是否可用，记录开通结果与有效期；异常时联系对应支持人或提交故障工单。',
      '到期前评估是否续期；不再需要时及时回收权限、资产或关闭流程并归档记录。',
    ],
    terms: ['工单、审批流、负责人、SLA 与升级路径', '最小权限、账号安全、回收与有效期', '服务目录、申请材料、资产编号与成本中心'],
    notes: [
      '不要共用账号或绕过审批流程；临时权限必须写明期限并在到期后回收。',
      '提交申请前确认所需材料齐全，信息不完整会被退回并延长处理时间。',
      '流程异常时先记录工单号与报错信息，再联系对应系统支持人处理。',
    ],
    refs: ['内部系统服务目录', '工单与审批流程说明', '账号与权限安全规范'],
  },
};

TEMPLATES.review = {
  pre: [
    '已确认本次变更（{name}）的范围、目标分支、影响模块与评审人。',
    '已在本地完成自测与格式化，准备好变更说明、关联需求/缺陷链接和必要的测试证据。',
  ],
  steps: [
    '对照 {name} 检查变更范围：是否包含无关修改、调试代码、敏感信息或未提交的临时文件。',
    '逐项自查命名、错误处理、边界条件、日志与注释，补充必要的单元测试或验证命令。',
    '提交 PR 并填写变更说明（背景、方案、影响面、测试结果、回滚方式），指定评审人。',
    '根据评审意见修改并回复讨论；有争议的设计点补充记录或评审结论，确保所有检查项通过。',
    '合入前确认 CI 与必需审批通过，选择正确的合并策略并在合入后关注构建与部署结果。',
  ],
  terms: ['Pull Request、Code Review、Draft PR 与评审意见', '自检清单、单元测试、格式化与静态检查', '合入条件、必需审批、分支保护与回滚'],
  notes: [
    '不要提交密钥、Token、个人信息或大体积二进制文件；敏感配置使用占位符或密钥管理服务。',
    '评审通过前不要自行合入；紧急修复也要保留最小必要的评审与测试记录。',
    '变更范围过大时拆分为可独立评审的小提交，降低评审遗漏风险。',
  ],
  refs: ['代码评审与分支管理规范', '提交前自检清单', 'CI 检查项说明'],
};

TEMPLATES.config = {
  pre: [
    '已明确 {name} 的目标对象、当前配置基线、变更原因与影响范围。',
    '已确认测试/预发环境的验证入口、变更窗口与回退方式，并通知受影响的使用方。',
  ],
  steps: [
    '记录 {name} 的当前配置、关联字段与现状截图或导出结果，确认目标状态和验收标准。',
    '在测试或预发环境按方案完成配置修改，逐项验证正常路径、异常分支与权限边界。',
    '提交变更评审或审批，附上差异对比、影响评估与回退步骤，确认负责人和生效时间。',
    '在约定窗口执行生产配置变更，小步保存并观察生效情况；出现异常时按回退步骤恢复。',
    '验证关键业务流并通知使用方，更新配置文档或资产台账，保留变更记录以便追溯。',
  ],
  terms: ['配置基线、差异对比、影响范围与回退步骤', '测试环境验证、灰度生效与权限边界', '配置台账、变更记录、生效时间与负责人'],
  notes: [
    '不要在未备份或未记录旧配置的情况下直接修改生产配置。',
    '配置字段可能被多个流程共用，修改前先确认下游依赖与历史数据兼容性。',
    '变更完成后同步更新文档和台账，避免后续人员按过期配置操作。',
  ],
  refs: ['配置变更评审流程', '系统配置字段说明', '变更回退与验证清单'],
};

const TEMPLATE_OVERRIDES = {
  'code-review-precommit': 'review',
  'internal-error-codes': 'ops',
  'crm-lifecycle-config': 'config',
  'aurora-platform-credentials': 'internal',
  'prod-data-cleanup': 'ops',
};

// 970 个合成技能按“动作类型”使用不同正文模板，避免同一类目下不同动作的正文高度雷同。
const ACTION_TEMPLATES = {
  'standard-process': {
    pre: ['已确认本次 {name} 涉及的业务对象、参与角色与上下游系统，并拿到对应操作权限。'],
    steps: [
      '梳理 {name} 的输入、输出、参与角色和当前状态，记录需要处理的具体对象或编号。',
      '按标准流程逐步执行：先完成前置校验和权限确认，再操作关键步骤并保存每一步结果。',
      '对异常分支（超时、重复提交、权限不足、数据不一致）按兜底步骤处理，必要时暂停并升级给负责人。',
      '完成后核对输出结果与预期一致，通知相关方并把操作记录归档到工单或文档。',
    ],
    terms: ['标准操作步骤（SOP）、输入/输出与角色分工', '前置校验、异常分支、升级路径与操作留痕'],
    notes: [
      '不要跳过前置校验直接执行关键步骤；遇到未定义的状态先停止并确认。',
      '操作结果要可追溯，记录关键编号、时间和操作人。',
    ],
  },
  'launch-checklist': {
    pre: ['已确认 {name} 的发布窗口、负责人和本次上线范围。'],
    steps: [
      '列出 {name} 上线前检查项：版本/配置差异、依赖、容量、权限、监控告警与回滚点。',
      '逐项核对并标注负责人和结论，对未通过项建立整改跟踪，不允许带风险上线。',
      '在预发或灰度环境完成冒烟验证，确认核心指标、日志与告警正常工作。',
      '上线窗口内按清单复核后执行发布，完成后再次检查核心链路并留存检查记录。',
    ],
    terms: ['上线检查项、Checklist、负责人与通过标准', '预发验证、冒烟检查、监控告警与回滚点'],
    notes: [
      '检查项未全部通过或负责人未确认时不要上线；临时豁免需要审批记录。',
      '上线后保留检查清单作为变更证据，异常时按回滚点快速恢复。',
    ],
  },
  'troubleshooting-guide': {
    pre: ['已确认 {name} 对应的系统入口、日志/监控查看权限和值班联系人。'],
    steps: [
      '收集 {name} 的故障现象、报错信息、发生时间与影响范围，确认最近变更和受影响的用户或系统。',
      '查看监控指标、日志、链路与配置差异，按“症状 → 可能原因”列出排查假设并逐项验证。',
      '定位根因后执行最小化修复或隔离措施；需要回滚或降级时按预案操作并记录时间线。',
      '验证核心指标恢复并观察一个监控周期，输出故障排查记录、根因和后续改进项。',
    ],
    terms: ['故障现象、影响范围、错误码、日志与监控指标', '根因分析（RCA）、时间线、隔离/降级/回滚与复盘'],
    notes: [
      '排查前先确认影响范围与最近变更，不要盲目重启或清理现场证据。',
      '涉及生产环境的高风险操作需双人复核，并记录每步时间点与结果。',
    ],
  },
  'access-request': {
    pre: ['已确认 {name} 的申请人、使用人、权限范围、用途和有效期，并遵守最小权限原则。'],
    steps: [
      '明确 {name} 的申请人、使用人、权限范围、用途和有效期，确认最小权限原则。',
      '在权限平台或工单系统提交申请，填写系统/对象名称、权限级别、审批人和业务理由。',
      '跟踪审批进度，审批通过后按指引完成授权或账号配置，不共用账号并启用必要安全选项。',
      '验证权限可用后记录工单号；到期前评估续期，不再需要时及时回收权限并归档。',
    ],
    terms: ['最小权限、申请人/审批人、权限范围与有效期', '工单、审批链路、账号安全与到期回收'],
    notes: [
      '不要借用他人账号或绕过审批申请高权限；临时权限必须写明到期时间。',
      '权限回收后要确认相关令牌、密钥和访问入口同步失效。',
    ],
  },
  'config-change-spec': {
    pre: ['已准备好 {name} 的当前配置基线、目标配置、测试环境验证入口和回退步骤。'],
    steps: [
      '记录 {name} 当前配置基线、字段含义、依赖方与本次变更原因，备份旧配置或导出快照。',
      '在测试或预发环境修改配置并验证正常路径、异常分支、权限边界与兼容性。',
      '提交配置变更评审，附差异对比、影响范围、回退步骤和生效时间，确认审批通过。',
      '在变更窗口小步保存并观察生效情况，异常时按回退步骤恢复；完成后更新配置台账。',
    ],
    terms: ['配置基线、字段/开关、差异对比与依赖方', '变更评审、灰度生效、回退步骤与配置台账'],
    notes: [
      '修改生产配置前必须备份并记录旧值；共享配置项需确认下游依赖。',
      '配置生效后核对关键业务流，未验证前不要批量推送。',
    ],
  },
  'backup-recovery': {
    pre: ['已明确 {name} 的数据范围、保留周期、RPO/RTO 目标与备份存储位置。'],
    steps: [
      '明确 {name} 的数据范围、保留周期、RPO/RTO 目标与备份存储位置，确认加密和访问权限。',
      '配置全量/增量备份任务并设置成功告警，定期校验备份文件完整性。',
      '在隔离环境按步骤演练恢复流程，记录恢复耗时、数据一致性校验与失败处理方式。',
      '备份或恢复策略变更后更新预案并通知相关方，演练结果与问题项归档跟踪。',
    ],
    terms: ['RPO/RTO、全量/增量备份、保留周期与加密', '恢复演练、完整性校验、隔离环境与备份告警'],
    notes: [
      '只创建备份而不做恢复演练不可靠；备份文件要定期校验可读性。',
      '恢复操作前确认目标环境与覆盖范围，避免用旧备份覆盖生产新数据。',
    ],
  },
  'performance-checklist': {
    pre: ['已明确 {name} 的性能目标、基准指标与压测环境，并准备好监控和压测工具。'],
    steps: [
      '明确 {name} 的性能目标与基准指标（延迟、吞吐、资源占用、错误率），采集优化前基线与压测数据。',
      '通过监控、火焰图、慢查询或链路追踪定位瓶颈，按收益/成本排序优化项。',
      '逐项实施优化并做回归压测，确认吞吐/延迟改善且功能正确性与稳定性不下降。',
      '记录优化前后对比、容量结论和遗留风险，上线后持续观察核心指标。',
    ],
    terms: ['基准指标、延迟 P95/P99、吞吐、资源占用与压测', '火焰图、慢查询、缓存命中率与容量评估'],
    notes: [
      '没有基线和压测数据的优化不要直接上线；先定位瓶颈再改代码或配置。',
      '性能优化不能牺牲正确性与可观测性，变更后需回归核心链路。',
    ],
  },
  'monitoring-alert-standard': {
    pre: ['已梳理 {name} 的核心业务指标、日志字段和监控平台接入方式。'],
    steps: [
      '梳理 {name} 需要观测的核心指标（成功率、延迟、饱和度、业务量）和日志字段。',
      '配置指标采集、看板与告警规则，设置合理阈值、持续时间、分级和抑制规则，避免噪声。',
      '绑定告警接收人、值班群与升级路径，补充告警说明和排查手册链接。',
      '通过模拟触发验证告警可达、可读、可处理，定期复盘误报/漏报并调整规则。',
    ],
    terms: ['核心指标、看板、告警阈值、持续时间与分级', '告警抑制、升级路径、值班群与可观测性'],
    notes: [
      '没有接收人、说明或排查入口的告警不要直接上线。',
      '阈值要基于基线设定并定期评估误报率，关键告警需配置升级路径。',
    ],
  },
  'review-acceptance-spec': {
    pre: ['已准备 {name} 的评审/验收材料、检查项、测试证据与参与评审的相关方名单。'],
    steps: [
      '准备 {name} 的评审/验收材料：目标、范围、方案、检查项、测试证据与风险说明。',
      '邀请负责人和相关方参加评审，逐项核对标准并记录结论、待办、负责人和截止时间。',
      '对待整改项跟踪复核，全部通过后在验收单或评审记录中签字确认。',
      '归档评审与验收记录；上线或交付后按约定周期复盘实际效果并补充遗留项。',
    ],
    terms: ['评审材料、验收标准、检查项、结论与待办', '测试证据、风险说明、签字确认与归档'],
    notes: [
      '评审未通过或关键待办未关闭前不应进入下一阶段。',
      '评审记录要包含结论、责任人和时间点，避免只口头确认。',
    ],
  },
  'faq-best-practices': {
    pre: ['已收集 {name} 的常见问题、报错、使用反馈和适用场景，并确认内容维护人与更新周期。'],
    steps: [
      '收集 {name} 使用过程中最常被问到的问题、报错和容易踩坑的做法，按场景分类整理。',
      '对每个问题给出原因说明、推荐做法、示例和可执行的检查步骤，标注适用与不适用场景。',
      '补充最佳实践清单和权限/安全/性能注意事项，并链接到相关标准流程或排障手册。',
      '定期根据反馈和版本变化更新内容，标注更新时间与维护人，淘汰过期问答。',
    ],
    terms: ['常见问题（FAQ）、适用场景、推荐做法与示例', '最佳实践、易错点、反例与维护更新'],
    notes: [
      '不要把特定场景的经验当成通用规则；给出限制条件和替代方案。',
      '问答内容需定期校对版本与链接，过期条目要标注或下线。',
    ],
  },
};
const ACTION_KEYS = Object.keys(ACTION_TEMPLATES).sort((a, b) => b.length - a.length);

function composeBody({ name, description, triggers, template }) {
  const fill = (text) => String(text ?? '').replaceAll('{name}', name);
  const lines = [];
  lines.push('## 适用场景');
  if (description) lines.push(description);
  lines.push(`本文档说明「${name}」的标准做法、检查项与注意事项，适用于需要按团队规范处理相关事务的场景。`);
  if (triggers.length > 0) lines.push(`常见相关场景与说法：${triggers.join('、')}。`);
  lines.push('');
  lines.push('## 前置条件');
  for (const item of template.pre) lines.push(`- ${fill(item)}`);
  lines.push('');
  lines.push('## 操作步骤');
  template.steps.forEach((step, index) => lines.push(`${index + 1}. ${fill(step)}`));
  lines.push('');
  lines.push('## 常用命令与术语');
  for (const term of template.terms) lines.push(`- ${fill(term)}`);
  lines.push('');
  lines.push('## 注意事项与常见问题');
  for (const note of template.notes) lines.push(`- ${fill(note)}`);
  lines.push('');
  lines.push('## 相关参考');
  for (const ref of template.refs) lines.push(`- 内部知识库：${fill(ref)}`);
  return lines.join('\n');
}

function buildEnrichedBody(skill) {
  const name = skill.name ?? skill.id;
  const description = String(skill.description ?? '').trim();
  const triggers = Array.isArray(skill.triggers) ? skill.triggers.slice(0, 5) : [];
  if (String(skill.id).startsWith('synthetic-')) {
    const actionKey = ACTION_KEYS.find((key) => String(skill.id).endsWith(`-${key}`));
    if (actionKey) {
      const categoryTpl = TEMPLATES[skill.category] ?? TEMPLATES.internal;
      const actionTpl = ACTION_TEMPLATES[actionKey];
      return composeBody({
        name,
        description,
        triggers,
        template: {
          pre: [categoryTpl.pre[0], ...actionTpl.pre],
          steps: actionTpl.steps,
          terms: [...categoryTpl.terms, ...actionTpl.terms],
          notes: [...actionTpl.notes, categoryTpl.notes[0]],
          refs: categoryTpl.refs,
        },
      });
    }
  }
  const templateKey = TEMPLATE_OVERRIDES[skill.id] ?? skill.category;
  const template = TEMPLATES[templateKey] ?? TEMPLATES.internal;
  return composeBody({ name, description, triggers, template });
}

function main() {
  const catalogPath = join(ROOT, 'data', 'skills.catalog.json');
  const corpusPath = join(ROOT, 'data', 'vector-corpus.json');
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const previous = existsSync(corpusPath) ? JSON.parse(readFileSync(corpusPath, 'utf8')) : null;
  const previousById = new Map((previous?.skills ?? []).map((entry) => [entry.id, entry]));

  let preserved = 0;
  const skills = catalog.skills.map((skill) => {
    const body = buildEnrichedBody(skill);
    const bodyHash = sha256(body);
    const old = previousById.get(skill.id);
    const keepExamples =
      old && old.bodyHash === bodyHash && Array.isArray(old.examples) && old.examples.length > 0;
    if (keepExamples) preserved += 1;
    const examples = keepExamples ? old.examples : [];
    const examplesSource = keepExamples ? old.examplesSource ?? 'ai' : 'pending';
    const examplesHash = keepExamples && old.examplesHash ? old.examplesHash : examples.length ? sha256(JSON.stringify(examples)) : null;
    return {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      category: skill.category,
      categoryName: skill.categoryName,
      body,
      bodyHash,
      examples,
      examplesSource,
      examplesHash,
    };
  });

  const lengths = skills.map((skill) => estimateTokens(skill.body));
  const chunkCounts = skills.map((skill) => chunkBody(skill.body).length);
  const corpus = {
    version: 1,
    generatedAt: new Date().toISOString(),
    source: 'data/skills.catalog.json',
    stats: {
      skillCount: skills.length,
      examplesPreservedFromCache: preserved,
      averageBodyTokens: Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length),
      minBodyTokens: Math.min(...lengths),
      maxBodyTokens: Math.max(...lengths),
      averageChunksPerSkill: Math.round((chunkCounts.reduce((a, b) => a + b, 0) / chunkCounts.length) * 100) / 100,
      minChunks: Math.min(...chunkCounts),
      maxChunks: Math.max(...chunkCounts),
      skillsWithoutChunks: chunkCounts.filter((count) => count === 0).length,
    },
    skills,
  };
  mkdirSync(dirname(corpusPath), { recursive: true });
  writeFileSync(corpusPath, `${JSON.stringify(corpus, null, 2)}\n`);
  console.log(`已生成向量评测语料: ${corpusPath}`);
  console.log(JSON.stringify(corpus.stats, null, 2));
}

main();
