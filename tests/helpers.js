import { normalizeConfig, DEFAULT_ROUTING } from '../src/core/config.js';

const SKILLS = [
  {
    id: 'page-scanner',
    name: 'Page Structure Scanner',
    description: '扫描页面结构、元素定位与触发的 API，输出 page-map。',
    triggers: ['扫描页面', '页面结构', '页面侦察', '元素定位', 'page map', 'page-map'],
    antiTriggers: ['生成测试代码'],
    scenarios: { testing: 0.8, e2e: 1.0, frontend: 0.4 },
    tokens: 2500,
  },
  {
    id: 'test-case-xmind',
    name: 'Test Case Xmind Generator',
    description: '根据需求文档生成测试点与测试用例，确认后输出 Xmind。',
    triggers: ['测试点', '生成测试点', '写测试点', '测试用例', 'xmind', '评审用例', '根据需求'],
    antiTriggers: ['生成测试代码'],
    scenarios: { testing: 1.0, e2e: 0.7 },
    tokens: 3700,
  },
  {
    id: 'test-code-generator',
    name: 'Test Code Generator',
    description: '按需求目录生成 API / E2E 测试代码与 cases.json。',
    triggers: ['生成测试', '写测试代码', 'tests 目录', 'api 测试', 'e2e 测试代码', 'playwright'],
    antiTriggers: ['不要生成测试代码', '只生成测试点'],
    scenarios: { testing: 0.9, e2e: 1.0 },
    tokens: 3400,
  },
  {
    id: 'test-knowledge-archive',
    name: 'Test Knowledge Archive',
    description: '测试验证完成后归档证据、回写知识库与索引。',
    triggers: ['归档', '知识库', '验证记录', '沉淀测试结果', '测试结果归档'],
    antiTriggers: ['生成测试代码'],
    scenarios: { testing: 0.6, docs: 1.0 },
    tokens: 3200,
  },
];

const SCENARIOS = {
  testing: {
    name: '测试设计与交付',
    keywords: ['测试', '测试点', '测试用例', '用例', '断言', '回归', 'e2e'],
    fileGlobs: ['tests/**', '*.test.js', '*.spec.js'],
    projectSignals: { dependencies: ['@playwright/test', 'vitest', 'jest'] },
    skillWeights: {
      'page-scanner': 0.8,
      'test-case-xmind': 1.0,
      'test-code-generator': 0.9,
      'test-knowledge-archive': 0.6,
    },
  },
  e2e: {
    name: '端到端测试',
    keywords: ['e2e', '端到端', 'playwright', '浏览器', '页面结构', '页面'],
    fileGlobs: ['e2e/**', 'playwright.config.*'],
    projectSignals: { dependencies: ['@playwright/test'] },
    skillWeights: {
      'page-scanner': 1.0,
      'test-case-xmind': 0.7,
      'test-code-generator': 1.0,
    },
  },
  docs: {
    name: '知识归档',
    keywords: ['归档', '知识库', '文档', '沉淀', '验证记录', 'readme'],
    fileGlobs: ['docs/**', 'README.md'],
    skillWeights: { 'test-knowledge-archive': 1.0 },
  },
  frontend: {
    name: '前端页面',
    keywords: ['前端', '页面', '组件', '样式', 'react', 'vue'],
    fileGlobs: ['src/**', 'public/**'],
    skillWeights: { 'page-scanner': 0.4 },
  },
};

const FLOWS = {
  'test-delivery': {
    name: '测试交付流程',
    triggers: ['完整测试交付流程', '测试交付', '从需求到测试'],
    steps: [
      { skill: 'page-scanner', phase: 'recon', required: false, optional: true },
      { skill: 'test-case-xmind', phase: 'design', required: true },
      { skill: 'test-code-generator', phase: 'code', required: true },
      { skill: 'test-knowledge-archive', phase: 'archive', required: true },
    ],
  },
};

export function makeConfig({ routing = {}, skills = SKILLS, scenarios = SCENARIOS, flows = FLOWS } = {}) {
  return normalizeConfig({
    version: 1,
    skills,
    scenarios,
    flows,
    routing: {
      ...DEFAULT_ROUTING,
      ...routing,
      weights: { ...DEFAULT_ROUTING.weights, ...(routing.weights ?? {}) },
      fallback: { ...DEFAULT_ROUTING.fallback, ...(routing.fallback ?? {}) },
    },
  });
}
