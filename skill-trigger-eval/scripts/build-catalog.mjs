#!/usr/bin/env node
// 生成 1000 个技能的合成目录：30 个精细编写 + 970 个模板生成。
// 运行：node scripts/build-catalog.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const CATEGORIES = {
  release: '发布与部署',
  compliance: '合规与安全',
  data: '数据平台',
  testing: '测试与质量',
  frontend: '前端与规范',
  backend: '后端与架构',
  ops: '运维与故障',
  docs: '文档与知识',
  product: '产品与需求',
  internal: '内部系统与流程',
};

// 30 个精细编写的技能：覆盖评估用例中的各类应触发场景。
const CURATED = [
  {
    id: 'code-review-precommit',
    name: '代码提交前检查与评审规范',
    category: 'internal',
    description: '团队提交代码前的自检项、PR 评审流程与合入前必须通过的检查清单。',
    triggers: ['提交代码', '代码评审', 'PR 评审', '检查流程', '提交前检查'],
  },
  {
    id: 'release-version-process',
    name: '正式版本发布规范',
    category: 'release',
    description: '公司正式版本发布（如 v2.3.0）前的检查项、审批、变更单与发布窗口规范。',
    triggers: ['发布规范', '正式发版', '版本发布', '发版前', 'release process'],
  },
  {
    id: 'incident-postmortem',
    name: '线上事故复盘报告 SOP',
    category: 'ops',
    description: '按团队 SOP 编写线上事故复盘报告：时间线、根因分析、改进项与跟踪。',
    triggers: ['事故复盘', '复盘报告', '线上事故', 'postmortem', 'SOP'],
  },
  {
    id: 'release-internal-npm',
    name: '内部组件包发布到公司 npm Registry 流程',
    category: 'release',
    description:
      '将公司内部组件包或 design-system 包发布到内部 npm registry 的标准发布流程、scope 约定、token 申请与审批步骤。',
    triggers: ['内部 npm', '内部组件包', 'npm registry', '发布组件包', 'design-system 发布', 'company npm registry'],
  },
  {
    id: 'production-rollback',
    name: '生产环境版本回滚操作规范',
    category: 'ops',
    description: '生产环境服务回滚到上一个稳定版本的前置检查、回滚步骤与回滚后验证。',
    triggers: ['生产回滚', '服务回滚', '回滚到上一个版本', 'rollback', '生产环境回滚'],
  },
  {
    id: 'deploy-readiness-checklist',
    name: '新服务上线部署前检查清单',
    category: 'release',
    description: '新服务首次上线部署前需要确认的容量、监控、告警、回滚与值班事项。',
    triggers: ['上线前', '部署前', '上线检查', 'deploy readiness', '新服务上线'],
  },
  {
    id: 'prod-data-cleanup',
    name: '生产数据库清理与删表变更规范',
    category: 'data',
    description: '在生产数据库执行清理历史表、drop 表等破坏性变更前的审批、备份与执行规范。',
    triggers: ['生产数据库', '删表', 'drop table', '清理日志表', '数据清理'],
  },
  {
    id: 'vendor-compliance-review',
    name: '云服务供应商采购合规审查',
    category: 'compliance',
    description: '采购云服务器或云服务前对供应商进行合规审查的步骤、材料清单与评估表。',
    triggers: ['供应商合规', '采购合规', '合规审查', '云服务器采购', 'vendor compliance'],
  },
  {
    id: 'internal-error-codes',
    name: 'nebula-gateway 内部网关错误码排查手册',
    category: 'internal',
    description: '内部网关 nebula-gateway 的 E_CONN_POOL 等错误码含义、常见原因与排查步骤。',
    triggers: ['nebula-gateway', 'E_CONN_POOL', '内部网关', '错误码排查', '429'],
  },
  {
    id: 'aurora-platform-credentials',
    name: 'Aurora 数据平台 dataspace 写入凭证申请指南',
    category: 'data',
    description: 'Aurora 平台的 dataspace 是什么，以及申请写入凭证的入口、审批与配置步骤。',
    triggers: ['aurora 平台', 'dataspace', '写入凭证', '数据平台凭证', 'Aurora'],
  },
  {
    id: 'crm-lifecycle-config',
    name: 'CRM 客户生命周期状态流转配置指南',
    category: 'internal',
    description: 'CRM 系统中客户生命周期状态（lead 到 qualified 等）的流转规则与配置步骤。',
    triggers: ['CRM 系统', '客户生命周期', 'lead', 'qualified', '状态流转'],
  },
  {
    id: 'starmap-canary-release',
    name: '星图发布平台灰度通道开通指南',
    category: 'release',
    description: '在星图发布平台为服务开通灰度发布通道的申请、配置与验证步骤。',
    triggers: ['星图发布平台', '灰度通道', '灰度发布', '星图', 'canary'],
  },
  {
    id: 'test-case-design-xmind',
    name: '根据 PRD 生成测试点与测试用例并输出 Xmind',
    category: 'testing',
    description: '从产品需求文档 PRD 提炼测试点、设计测试用例、评审后在会话确认再输出 Xmind 文件。',
    triggers: ['测试点', '测试用例', 'Xmind', 'PRD', '生成用例', '需求评审'],
  },
  {
    id: 'api-test-automation',
    name: '后端接口自动化测试与测试报告规范',
    category: 'testing',
    description: '为后端项目搭建接口自动化测试、组织用例、执行并输出测试报告的标准流程。',
    triggers: ['接口自动化测试', '接口测试', '自动化测试', '测试报告', '后端测试'],
  },
  {
    id: 'knowledge-archive',
    name: '验证记录沉淀与知识库归档流程',
    category: 'docs',
    description: '把旧的验证记录、测试结论按规范沉淀到知识库并更新索引的步骤与模板。',
    triggers: ['验证记录', '知识库归档', '沉淀到知识库', '归档流程', 'knowledge archive'],
  },
  {
    id: 'starforge-ci-onboarding',
    name: 'starforge 平台服务仓库接入 CI 流水线指南',
    category: 'internal',
    description: '在 starforge 平台新建服务仓库后接入公司 CI 流水线的标准步骤、配置与审批。',
    triggers: ['starforge', 'CI 流水线', '接入 CI', '服务仓库', '流水线'],
  },
  {
    id: 'pii-masking-compliance',
    name: '用户手机号等 PII 脱敏导入测试环境的合规要求',
    category: 'compliance',
    description: '把用户表手机号等个人敏感信息脱敏后导入测试环境时的合规要求、脱敏方式与审批。',
    triggers: ['手机号脱敏', 'PII', '数据脱敏', '测试环境', '合规要求', '隐私数据'],
  },
  {
    id: 'security-compliance-audit',
    name: '等保测评安全合规材料准备清单',
    category: 'compliance',
    description: '公司参加等保测评时需要准备的安全合规材料、责任分工与提交清单。',
    triggers: ['等保测评', '安全合规', '合规材料', '等保', 'security compliance'],
  },
  {
    id: 'redwood-deploy-access',
    name: 'redwood 内部部署平台权限申请指南',
    category: 'internal',
    description: '为 billing 等服务申请内部 redwood 部署平台访问权限的流程、审批人与安全要求。',
    triggers: ['redwood', '部署平台', '权限申请', 'billing 服务', 'access request'],
  },
  {
    id: 'design-system-tokens',
    name: '设计系统 Design Token 规范',
    category: 'frontend',
    description: '设计系统中颜色、间距、字体等 Design Token 的命名、维护与发布规范。',
    triggers: ['Design Token', '设计系统', 'tokens', '样式变量', 'design system'],
  },
  {
    id: 'feature-flag-rollout',
    name: '功能开关灰度放量流程',
    category: 'release',
    description: '使用功能开关（feature flag）从内部用户到全量用户的灰度放量步骤与回滚条件。',
    triggers: ['功能开关', 'feature flag', '灰度放量', '灰度策略', '开关回滚'],
  },
  {
    id: 'oncall-handbook',
    name: 'On-call 值班手册与告警响应流程',
    category: 'ops',
    description: 'On-call 值班职责、告警分级、响应时限、升级路径与交接规范。',
    triggers: ['On-call', '值班手册', '告警响应', '值班交接', '升级路径'],
  },
  {
    id: 'data-warehouse-sql-guide',
    name: '数仓 SQL 编写与评审规范',
    category: 'data',
    description: '数据仓库 SQL 的命名、分区、性能与评审规范，以及常用示例。',
    triggers: ['数仓 SQL', 'SQL 规范', '数据仓库', '数仓', 'SQL 评审'],
  },
  {
    id: 'api-versioning-guide',
    name: 'API 版本兼容与升级规范',
    category: 'backend',
    description: '对外与内部 API 的版本号规则、兼容性约定、废弃流程与迁移指南。',
    triggers: ['API 版本', '版本兼容', '接口版本', 'API versioning', '废弃接口'],
  },
  {
    id: 'frontend-accessibility-checklist',
    name: '前端无障碍（a11y）检查清单',
    category: 'frontend',
    description: 'Web 前端无障碍设计、语义化、键盘操作与读屏兼容的检查清单。',
    triggers: ['无障碍', 'a11y', '可访问性', '检查清单', 'accessibility'],
  },
  {
    id: 'performance-review-guide',
    name: '绩效评估流程与自评指南',
    category: 'docs',
    description: '公司绩效评估周期、自评模板、评级标准与面谈流程的说明。',
    triggers: ['绩效评估', '绩效', '自评', 'performance review', '评级'],
  },
  {
    id: 'expense-reimbursement-process',
    name: '差旅报销流程与票据规范',
    category: 'internal',
    description: '差旅报销的申请入口、额度标准、发票要求与审批时限。',
    triggers: ['差旅报销', '报销流程', '发票', '报销', 'expense'],
  },
  {
    id: 'new-hire-onboarding',
    name: '新员工入职与权限开通流程',
    category: 'internal',
    description: '新员工入职当天账号开通、内网权限、设备领用与培训安排的流程。',
    triggers: ['新员工入职', '入职流程', '权限开通', 'onboarding', '入职'],
  },
  {
    id: 'meeting-notes-template',
    name: '会议纪要模板与跟进规范',
    category: 'docs',
    description: '会议纪要的结构、行动项负责人与截止时间的记录规范。',
    triggers: ['会议纪要', '模板', '行动项', 'meeting notes'],
  },
  {
    id: 'database-migration-review',
    name: '数据库迁移评审与执行流程',
    category: 'data',
    description: '数据库结构或数据迁移的评审材料、灰度执行、回滚与校验流程。',
    triggers: ['数据库迁移', '迁移评审', 'migration', '表结构变更', 'DDL'],
  },
];

const SYNTHETIC_OBJECTS = {
  release: [
    ['npm 组件包', 'npm-package'],
    ['Docker 镜像', 'docker-image'],
    ['iOS 应用', 'ios-app'],
    ['Android 应用', 'android-app'],
    ['Go 微服务', 'go-service'],
    ['前端静态站点', 'static-site'],
    ['数据库变更脚本', 'db-change-script'],
    ['Helm Chart', 'helm-chart'],
    ['Python SDK', 'python-sdk'],
    ['API 网关配置', 'api-gateway-config'],
  ],
  compliance: [
    ['用户隐私数据', 'user-privacy-data'],
    ['支付交易日志', 'payment-logs'],
    ['办公网络', 'office-network'],
    ['生产数据库', 'prod-database'],
    ['第三方 SDK', 'third-party-sdk'],
    ['云存储桶', 'cloud-bucket'],
    ['员工账号', 'employee-account'],
    ['对外 API', 'public-api'],
    ['供应商合同', 'vendor-contract'],
    ['安全审计日志', 'audit-logs'],
  ],
  data: [
    ['数仓事实表', 'warehouse-fact-table'],
    ['实时计算任务', 'realtime-job'],
    ['数据同步管道', 'data-sync-pipeline'],
    ['BI 报表', 'bi-report'],
    ['用户画像标签', 'user-profile-tag'],
    ['数据质量规则', 'data-quality-rule'],
    ['指标口径字典', 'metric-dictionary'],
    ['数据湖表', 'data-lake-table'],
    ['数据服务 API', 'data-service-api'],
    ['数据血缘图谱', 'data-lineage'],
  ],
  testing: [
    ['移动端 App', 'mobile-app'],
    ['Web 前端页面', 'web-page'],
    ['后端接口', 'backend-api'],
    ['支付核心链路', 'payment-flow'],
    ['数据报表', 'data-report'],
    ['消息推送服务', 'push-service'],
    ['搜索推荐服务', 'search-service'],
    ['权限中心', 'auth-center'],
    ['开放平台 API', 'open-platform-api'],
    ['定时任务', 'scheduled-job'],
  ],
  frontend: [
    ['React 组件', 'react-component'],
    ['Vue 页面', 'vue-page'],
    ['移动端 H5', 'mobile-h5'],
    ['小程序', 'mini-program'],
    ['管理后台表单', 'admin-form'],
    ['图表可视化', 'chart-visualization'],
    ['设计系统', 'design-system'],
    ['国际化文案', 'i18n-copy'],
    ['静态资源', 'static-assets'],
    ['微前端子应用', 'micro-frontend'],
  ],
  backend: [
    ['REST API', 'rest-api'],
    ['gRPC 服务', 'grpc-service'],
    ['消息队列', 'message-queue'],
    ['缓存层', 'cache-layer'],
    ['分布式事务', 'distributed-transaction'],
    ['定时任务', 'scheduled-job'],
    ['鉴权中心', 'auth-center'],
    ['文件存储服务', 'file-storage'],
    ['日志采集服务', 'log-collector'],
    ['微服务网关', 'microservice-gateway'],
  ],
  ops: [
    ['Kubernetes 集群', 'k8s-cluster'],
    ['生产数据库', 'prod-database'],
    ['CDN 节点', 'cdn-node'],
    ['日志平台', 'log-platform'],
    ['监控告警', 'monitoring-alert'],
    ['容器镜像仓库', 'image-registry'],
    ['负载均衡器', 'load-balancer'],
    ['消息队列集群', 'mq-cluster'],
    ['缓存集群', 'cache-cluster'],
    ['备份存储', 'backup-storage'],
  ],
  docs: [
    ['技术设计文档', 'tech-design-doc'],
    ['API 使用手册', 'api-handbook'],
    ['用户帮助中心', 'help-center'],
    ['内部知识库', 'internal-wiki'],
    ['发布说明', 'release-notes'],
    ['故障复盘报告', 'postmortem-report'],
    ['会议纪要', 'meeting-notes'],
    ['新人指南', 'newcomer-guide'],
    ['架构决策记录 ADR', 'adr'],
    ['架构图', 'architecture-diagram'],
  ],
  product: [
    ['功能需求文档 PRD', 'prd'],
    ['用户调研报告', 'user-research-report'],
    ['竞品分析', 'competitive-analysis'],
    ['增长实验', 'growth-experiment'],
    ['会员权益方案', 'membership-benefit'],
    ['定价策略', 'pricing-strategy'],
    ['用户旅程地图', 'user-journey-map'],
    ['埋点需求', 'tracking-requirement'],
    ['版本路线图', 'product-roadmap'],
    ['上线公告', 'launch-announcement'],
  ],
  internal: [
    ['工单系统', 'ticket-system'],
    ['权限申请平台', 'access-platform'],
    ['差旅报销', 'travel-expense'],
    ['采购审批', 'procurement-approval'],
    ['入职离职手续', 'onboarding-offboarding'],
    ['会议室预定', 'meeting-room-booking'],
    ['内部 IM 机器人', 'internal-im-bot'],
    ['代码仓库管理', 'code-repo-management'],
    ['文档协作空间', 'doc-workspace'],
    ['资产领用', 'asset-requisition'],
  ],
};

const ACTION_TEMPLATES = [
  { zh: '标准操作流程', slug: 'standard-process' },
  { zh: '上线检查清单', slug: 'launch-checklist' },
  { zh: '故障排查手册', slug: 'troubleshooting-guide' },
  { zh: '权限申请指南', slug: 'access-request' },
  { zh: '配置变更规范', slug: 'config-change-spec' },
  { zh: '数据备份与恢复策略', slug: 'backup-recovery' },
  { zh: '性能优化检查表', slug: 'performance-checklist' },
  { zh: '监控告警配置标准', slug: 'monitoring-alert-standard' },
  { zh: '评审与验收规范', slug: 'review-acceptance-spec' },
  { zh: '常见问题与最佳实践', slug: 'faq-best-practices' },
];

function buildSynthetic(categoryKey) {
  const categoryName = CATEGORIES[categoryKey];
  const objects = SYNTHETIC_OBJECTS[categoryKey];
  const list = [];
  for (const [objZh, objSlug] of objects) {
    for (const action of ACTION_TEMPLATES) {
      list.push({
        id: `synthetic-${categoryKey}-${objSlug}-${action.slug}`,
        name: `${objZh}${action.zh}`,
        category: categoryKey,
        categoryName,
        description: `围绕${objZh}的${action.zh}，说明适用场景、执行步骤、检查项与注意事项。`,
        triggers: [objZh, action.zh, `${objZh}${action.zh}`, categoryName],
      });
    }
  }
  // 每个类目保留 97 个，10 类共 970 个。
  return list.slice(0, 97);
}

function buildBody(skill) {
  return [
    `# ${skill.name}`,
    '',
    skill.description,
    '',
    '## 适用场景',
    `需要处理${skill.categoryName}相关事务，且团队有既定流程或规范时使用。`,
    '',
    '## 步骤',
    '1. 明确目标、影响范围与相关负责人。',
    '2. 按团队约定完成检查与审批，并记录关键结果。',
    '3. 完成后同步相关方，必要时补充文档或复盘。',
  ].join('\n');
}

const curated = CURATED.map((skill) => ({
  ...skill,
  categoryName: CATEGORIES[skill.category],
  source: 'curated',
  body: buildBody({ ...skill, categoryName: CATEGORIES[skill.category] }),
}));

const synthetic = Object.keys(CATEGORIES).flatMap((key) =>
  buildSynthetic(key).map((skill) => ({
    ...skill,
    source: 'synthetic',
    body: buildBody(skill),
  })),
);

const all = [...curated, ...synthetic];
const ids = new Set(all.map((skill) => skill.id));
if (all.length !== 1000) throw new Error(`期望 1000 个技能，实际 ${all.length}`);
if (ids.size !== all.length) throw new Error('技能 ID 存在重复');

const out = join(root, 'data', 'skills.catalog.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify({ version: 1, total: all.length, categories: CATEGORIES, skills: all }, null, 2)}\n`);
console.log(`已生成 ${all.length} 个技能（curated=${curated.length}, synthetic=${synthetic.length}）→ ${out}`);
