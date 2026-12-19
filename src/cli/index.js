import { existsSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { relative, resolve } from 'node:path';

import {
  DEFAULT_ROUTING,
  loadConfig,
  normalizeConfig,
  parseConfigText,
  validateConfig,
} from '../core/config.js';
import { hydrateSkills } from '../core/discover.js';
import { formatTokens } from '../core/tokens.js';
import {
  loadUsage,
  recordRouteUsage,
  saveUsage,
  skillUsageScores,
  summarizeUsage,
  usageFilePath,
} from '../core/usage.js';
import { createRouter } from '../select/router.js';
import { buildContextPack, formatContextPack } from '../runtime/pack.js';
import { auditContext, formatAudit } from '../supply/audit.js';
import { inferTriggers } from '../supply/infer.js';
import { formatMcpProbe, probeMcpServers } from '../supply/mcp.js';
import {
  applySlimPlan,
  buildSlimPlan,
  formatApplyResult,
  formatSlimPlan,
} from '../supply/optimize.js';
import { scanOpencodeSkills, loadOpencodeContext } from '../supply/opencode.js';

const PACKAGE_ROOT = new URL('../../', import.meta.url);

async function packageVersion() {
  const packageJson = JSON.parse(await readFile(new URL('package.json', PACKAGE_ROOT), 'utf8'));
  return packageJson.version;
}

function findConfigPath(cwd) {
  return ['ctxforge.config.json', '.ctxforge/config.json']
    .map((name) => resolve(cwd, name))
    .find((filePath) => existsSync(filePath));
}

async function resolveConfig(values, cwd) {
  const configPath = values.config ? resolve(cwd, values.config) : findConfigPath(cwd);
  if (!configPath) {
    throw new Error('找不到配置文件，请先运行 `ctxforge init` 或使用 --config 指定');
  }
  return loadConfig(configPath);
}

function formatScenarioList(scenarios) {
  if (!scenarios || scenarios.length === 0) return 'none';
  return scenarios
    .map((scenario) => `${scenario.id}(${scenario.score.toFixed(2)})`)
    .join(', ');
}

export function formatRoute(result) {
  const lines = [];
  lines.push(`Request: ${result.request}`);
  lines.push(`Mode: ${result.mode}`);

  if (result.scenarios?.length > 0) {
    lines.push(`Scenarios: ${formatScenarioList(result.scenarios)}`);
  }

  if (result.flow) {
    const flow = result.flow;
    lines.push(
      `Flow: ${flow.id}${flow.phase ? ` (phase: ${flow.phase})` : ''}` +
        ` current=${flow.current?.skill ?? 'none'}` +
        ` next=${flow.next?.skill ?? 'none'}`,
    );
  }

  if (result.selected?.length > 0) {
    lines.push('Selected:');
    result.selected.forEach((item, index) => {
      lines.push(
        `  ${index + 1}. ${item.id}  score=${item.score.toFixed(2)}  ~${formatTokens(item.tokens)} tokens`,
      );
      if (item.reasons?.length > 0) lines.push(`     ${item.reasons.join(', ')}`);
    });
  } else {
    lines.push('Selected: none');
  }

  lines.push(`Estimated: ${formatTokens(result.estimatedTokens)} tokens`);

  if (result.candidates?.length > 0 && result.selected.length === 0) {
    lines.push('Candidates:');
    for (const candidate of result.candidates.slice(0, 5)) {
      lines.push(`  - ${candidate.id}  score=${candidate.score.toFixed(2)}`);
    }
  }

  if (result.fallback) {
    lines.push(`Fallback: ${result.fallback.reason} (${result.fallback.mode})`);
    lines.push(`  ${result.fallback.hint}`);
  }

  if (result.cached) lines.push('Cached: yes');
  if (result.warnings?.length > 0) {
    lines.push('Warnings:');
    for (const warning of result.warnings) lines.push(`  - ${warning}`);
  }

  return lines.join('\n');
}

async function commandScan(values, cwd) {
  let skills;
  let conflicts = [];

  if (values.config) {
    skills = (await loadConfig(resolve(cwd, values.config))).skills;
  } else {
    const scanned = await scanOpencodeSkills(cwd);
    skills = scanned.skills;
    conflicts = scanned.conflicts;
  }
  const hydrated = await hydrateSkills(skills, { cwd });

  if (values.json) {
    console.log(
      JSON.stringify(
        {
          skills: hydrated.map((skill) => ({
            id: skill.id,
            name: skill.name,
            description: skill.description,
            tokens: skill.tokens,
            autoinvoke: skill.autoinvoke !== false,
            path: skill.path,
          })),
          conflicts,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`发现 ${hydrated.length} 个技能:`);
  for (const skill of hydrated) {
    console.log(
      `  ${skill.id.padEnd(28)} ${String(skill.tokens).padStart(6)} tokens  ${
        skill.autoinvoke === false ? 'hidden' : 'autoinvoke'
      }  ${skill.path}`,
    );
  }
  if (conflicts.length > 0) {
    console.log(`\n同名技能冲突 (${conflicts.length}):`);
    for (const conflict of conflicts) {
      console.log(`  - ${conflict.id}: 保留 ${conflict.kept}，忽略 ${conflict.shadowed}`);
    }
  }
}

async function resolveOptionalConfig(values, cwd) {
  const configPath = values.config ? resolve(cwd, values.config) : findConfigPath(cwd);
  if (!configPath) return null;
  return loadConfig(configPath);
}

function parseTimeoutMs(value) {
  if (value === undefined) return undefined;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error('--timeout 需要是正数（秒）');
  }
  return Math.round(seconds * 1000);
}

async function commandAudit(values, cwd) {
  const config = await resolveOptionalConfig(values, cwd);
  const report = await auditContext({
    cwd,
    config,
    probeMcp: Boolean(values['probe-mcp']),
    mcpTimeoutMs: parseTimeoutMs(values.timeout),
  });

  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(formatAudit(report));
}

async function commandMcp(values, cwd) {
  const context = await loadOpencodeContext(cwd);
  const probes = await probeMcpServers(context.mcpServers, {
    timeoutMs: parseTimeoutMs(values.timeout),
  });

  if (values.json) {
    console.log(JSON.stringify({ cwd, servers: probes }, null, 2));
    return;
  }

  if (probes.length === 0) {
    console.log('没有在 opencode 配置中发现 MCP server。');
    return;
  }

  console.log('MCP 探测');
  console.log('========');
  for (const probe of probes) {
    console.log(`  - ${formatMcpProbe(probe)}`);
    if (probe.status === 'ok' && probe.tools.length > 0) {
      const top = [...probe.tools].sort((a, b) => b.tokens - a.tokens).slice(0, 5);
      for (const tool of top) console.log(`      ${tool.name}: ~${tool.tokens} tokens`);
    }
  }

  const totalTools = probes.reduce((sum, probe) => sum + probe.toolCount, 0);
  const totalTokens = probes.reduce((sum, probe) => sum + probe.schemaTokens, 0);
  console.log(`\n合计: ${probes.length} 个 server, ${totalTools} 个工具, ~${totalTokens} tokens`);
}

async function commandUsage(values, cwd) {
  const filePath = usageFilePath(cwd);
  if (values.reset) {
    try {
      await unlink(filePath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (values.json) {
      console.log(JSON.stringify({ reset: true, path: filePath }, null, 2));
    } else {
      console.log(`已清空使用记录: ${filePath}`);
    }
    return;
  }

  const config = await resolveOptionalConfig(values, cwd);
  const usage = await loadUsage(cwd);
  const summary = summarizeUsage(usage, {
    skills: config ? config.skills.map((skill) => skill.id) : [],
  });

  if (values.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  if (summary.routes === 0) {
    console.log('还没有使用记录。运行 `ctxforge route --record "..."` 开始记录。');
    return;
  }

  console.log(`使用记录 (${filePath})`);
  console.log(`路由 ${summary.routes} 次，回退 ${summary.fallbacks} 次，最近更新 ${summary.updatedAt ?? '-'}`);
  for (const row of summary.skills) {
    console.log(
      `  - ${row.id.padEnd(28)} 选中 ${String(row.selected).padStart(3)} 次  候选 ${String(row.matched).padStart(3)} 次  最近选中 ${row.lastSelectedAt ?? '-'}`,
    );
  }
  if (summary.unusedSkills.length > 0) {
    console.log(`  未使用: ${summary.unusedSkills.join(', ')}`);
  }
}

async function confirmAction(question, values) {
  if (values.yes) return true;
  if (!process.stdin.isTTY) {
    throw new Error('非交互环境请加 --yes 确认应用');
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(question);
    return /^(y|yes)$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function commandOptimize(values, cwd) {
  const config = await resolveOptionalConfig(values, cwd);
  const report = await auditContext({
    cwd,
    config,
    probeMcp: Boolean(values['probe-mcp']),
    mcpTimeoutMs: parseTimeoutMs(values.timeout),
  });
  const plan = buildSlimPlan(report);

  if (!values.apply) {
    if (values.json) {
      console.log(JSON.stringify(plan, null, 2));
    } else {
      console.log(formatSlimPlan(plan));
    }
    return;
  }

  const automatic = plan.actions.filter((action) => action.automatic);
  if (automatic.length === 0) {
    if (values.json) {
      console.log(JSON.stringify({ plan, apply: null }, null, 2));
    } else {
      console.log(formatSlimPlan(plan));
      console.log('\n没有可自动应用的动作。');
    }
    return;
  }

  if (!values.json) {
    console.log(formatSlimPlan(plan));
    console.log('');
  }

  const confirmed = await confirmAction(
    `将对 ${automatic.length} 项自动动作写入文件，确认应用? (y/N) `,
    values,
  );
  if (!confirmed) {
    if (values.json) {
      console.log(JSON.stringify({ plan, apply: { cancelled: true } }, null, 2));
    } else {
      console.log('已取消，未修改任何文件。');
    }
    return;
  }

  const result = await applySlimPlan(plan, { cwd });
  if (values.json) {
    console.log(JSON.stringify({ plan, apply: result }, null, 2));
  } else {
    console.log(formatApplyResult(result));
  }
}

async function commandRoute(values, cwd, command = 'route') {
  const request = values._.join(' ').trim();
  if (!request) throw new Error('请提供请求文本，例如: ctxforge route "扫描页面结构"');

  const config = await resolveConfig(values, cwd);
  const router = await createRouter(config, {
    cwd,
    vector: values.vector === 'hash' ? 'hash' : undefined,
  });

  const files = values.file ?? [];
  const usage = values.record ? await loadUsage(cwd) : null;
  const result = await router.route(request, {
    sessionId: values.session,
    phase: values.phase,
    flowId: values.flow,
    force: values.force,
    files,
    usage: usage ? skillUsageScores(usage) : undefined,
    projectSignals: {
      dependencies: values.dep ?? [],
      files,
    },
  });

  if (usage) {
    const nextUsage = recordRouteUsage(usage, result);
    await saveUsage(nextUsage, cwd);
  }

  if (values.json) {
    const output = command === 'plan' ? buildContextPack(result) : result;
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(command === 'plan' ? formatContextPack(buildContextPack(result)) : formatRoute(result));
}

async function commandValidate(values, cwd) {
  const configPath = values.config ? resolve(cwd, values.config) : findConfigPath(cwd);
  if (!configPath) throw new Error('找不到配置文件');

  const config = normalizeConfig(parseConfigText(await readFile(configPath, 'utf8')));
  const validation = validateConfig(config);

  console.log(`配置: ${configPath}`);
  console.log(`技能: ${config.skills.length}, 场景: ${Object.keys(config.scenarios).length}, 流程: ${Object.keys(config.flows).length}`);
  if (validation.errors.length > 0) {
    console.log('\n错误:');
    for (const error of validation.errors) console.log(`  - ${error}`);
  }
  if (validation.warnings.length > 0) {
    console.log('\n警告:');
    for (const warning of validation.warnings) console.log(`  - ${warning}`);
  }
  if (validation.valid) console.log('\n配置有效');

  if (!validation.valid) process.exitCode = 1;
}

async function commandInit(values, cwd) {
  const target = resolve(cwd, values.output ?? 'ctxforge.config.json');
  if (!values.force) {
    try {
      await readFile(target, 'utf8');
      throw new Error(`${target} 已存在，使用 --force 覆盖`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  const scanned = await scanOpencodeSkills(cwd);
  const skills = scanned.skills;
  const config = {
    version: 1,
    skills: skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      path: relative(cwd, skill.path),
      tokens: skill.tokens,
      triggers: inferTriggers(skill),
      antiTriggers: [],
      scenarios: {},
      autoinvoke: skill.autoinvoke !== false,
    })),
    scenarios: {},
    flows: {},
    routing: structuredClone(DEFAULT_ROUTING),
  };

  await writeFile(target, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  console.log(`已生成 ${target}`);
  console.log(`发现 ${skills.length} 个技能，已根据描述/名称推断初始触发词。`);
  if (scanned.conflicts.length > 0) {
    console.log(`\n同名技能冲突 (${scanned.conflicts.length}):`);
    for (const conflict of scanned.conflicts) {
      console.log(`  - ${conflict.id}: 保留 ${conflict.kept}，忽略 ${conflict.shadowed}`);
    }
  }
  console.log('下一步:');
  console.log('  1. 检查并补充每个技能的 triggers 和 scenarios');
  console.log('  2. 定义 scenarios 的关键词、文件 glob 和技能权重');
  console.log('  3. 用 flows 固定关键流程的技能顺序');
  console.log('  4. 运行 `ctxforge validate` 和 `ctxforge route "你的请求"` 验证');
}

async function commandDemo(values, cwd) {
  const configPath = new URL('examples/ctxforge.config.json', PACKAGE_ROOT);
  const config = await loadConfig(configPath);
  const workspaceRoot = resolve(fileURLToPath(PACKAGE_ROOT), '..');
  const router = await createRouter(config, {
    cwd: workspaceRoot,
    vector: values.vector === 'hash' ? 'hash' : undefined,
  });

  const cases = [
    { request: '帮我扫描页面结构，输出 page-map' },
    { request: '根据需求生成测试点' },
    { request: '写 e2e 测试代码' },
    { request: '把这次验证归档到知识库' },
    { request: '走完整测试交付流程', context: { phase: 'design' } },
    { request: '今天天气怎么样' },
  ];

  for (const item of cases) {
    const result = await router.route(item.request, item.context ?? {});
    console.log(formatRoute(result));
    console.log('');
  }
}

function printHelp() {
  console.log(`ctxforge - 分层上下文路由与裁剪

用法:
  ctxforge scan [--dir <目录>] [--json]
  ctxforge audit [--dir <目录>] [--config <文件>] [--probe-mcp] [--timeout <秒>] [--json]
  ctxforge mcp [--dir <目录>] [--timeout <秒>] [--json]
  ctxforge optimize [--dir <目录>] [--config <文件>] [--probe-mcp] [--apply [--yes]] [--json]
  ctxforge usage [--dir <目录>] [--reset] [--json]
  ctxforge route "<请求>" [--config <文件>] [--session <id>] [--phase <阶段>] [--flow <id>] [--vector hash] [--record] [--json]
  ctxforge plan "<请求>" [--config <文件>] [--phase <阶段>] [--flow <id>] [--record] [--json]
  ctxforge validate [--config <文件>]
  ctxforge init [--dir <目录>] [--output <文件>] [--force]
  ctxforge demo

命令:
  scan       扫描技能，列出正文 token、是否 autoinvoke 与同名冲突
  audit      估算启动常驻上下文，给出瘦身建议
  mcp        连接 MCP server，统计真实工具数量与 schema token
  optimize   生成瘦身计划，确认后应用可自动处理项（如关闭 autoinvoke）
  usage      查看或清空技能使用记录
  route      为一条请求选择技能、流程或回退候选
  plan       输出本次请求的 Context Pack（要加载的技能与路径）
  validate   校验配置文件
  init       生成 ctxforge.config.json 草稿（自动推断初始触发词）
  demo       用示例配置跑一组路由

选项:
  --config <文件>   指定配置，默认查找 ctxforge.config.json
  --session <id>    启用会话内路由稳定（同阶段复用结果）
  --phase <阶段>    当前任务阶段，用于固定流程和场景加权
  --flow <id>       指定固定流程 ID
  --vector hash     启用离线哈希向量（演示用，非真正语义）
  --file <路径>     提供当前相关文件，可重复
  --dep <依赖>      提供项目依赖信号，可重复
  --probe-mcp       连接 MCP server 探测真实工具 schema 占用
  --timeout <秒>    MCP 探测超时，默认 5 秒
  --apply           应用瘦身计划中的自动动作
  --yes             跳过交互确认
  --record          记录本次路由用于使用频率与未使用分析
  --reset           清空使用记录
  --force           强制重新路由或覆盖文件
  --json            输出 JSON
`);
}

export async function main(argv = []) {
  const command = argv[0];

  if (!command || command === '--help' || command === '-h' || command === 'help') {
    printHelp();
    return;
  }

  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(await packageVersion());
    return;
  }

  const rest = argv.slice(1);
  const commonOptions = {
    dir: { type: 'string' },
    config: { type: 'string' },
    json: { type: 'boolean' },
    help: { type: 'boolean' },
  };

  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      ...commonOptions,
      session: { type: 'string' },
      phase: { type: 'string' },
      flow: { type: 'string' },
      vector: { type: 'string' },
      force: { type: 'boolean' },
      'probe-mcp': { type: 'boolean' },
      timeout: { type: 'string' },
      apply: { type: 'boolean' },
      yes: { type: 'boolean' },
      record: { type: 'boolean' },
      reset: { type: 'boolean' },
      file: { type: 'string', multiple: true },
      dep: { type: 'string', multiple: true },
      output: { type: 'string' },
    },
  });

  if (values.help) {
    printHelp();
    return;
  }

  const cwd = values.dir ? resolve(process.cwd(), values.dir) : process.cwd();
  values._ = positionals;

  switch (command) {
    case 'scan':
      await commandScan(values, cwd);
      break;
    case 'audit':
      await commandAudit(values, cwd);
      break;
    case 'mcp':
      await commandMcp(values, cwd);
      break;
    case 'optimize':
      await commandOptimize(values, cwd);
      break;
    case 'usage':
      await commandUsage(values, cwd);
      break;
    case 'route':
    case 'plan':
      await commandRoute(values, cwd, command);
      break;
    case 'validate':
      await commandValidate(values, cwd);
      break;
    case 'init':
      await commandInit(values, cwd);
      break;
    case 'demo':
      await commandDemo(values, cwd);
      break;
    default:
      throw new Error(`未知命令: ${command}。运行 ctxforge --help 查看用法`);
  }
}
