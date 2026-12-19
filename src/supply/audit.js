import { readFile } from 'node:fs/promises';

import { discoverInstructionFiles, hydrateSkills } from '../core/discover.js';
import { estimateTokens } from '../core/tokens.js';
import { loadUsage, normalizeUsage, summarizeUsage } from '../core/usage.js';
import { normalizeMcpServer, probeMcpServers } from './mcp.js';
import { scanOpencodeSkills } from './opencode.js';

function zeroUsage() {
  return { matched: 0, selected: 0, lastMatchedAt: null, lastSelectedAt: null };
}

export async function auditContext({
  cwd = process.cwd(),
  config = null,
  probeMcp = false,
  mcpTimeoutMs,
  usage = null,
} = {}) {
  const scanned = await scanOpencodeSkills(cwd);
  const opencode = scanned.context;
  const skills = config
    ? await hydrateSkills(config.skills, { cwd })
    : scanned.skills;
  const conflicts = scanned.conflicts;

  const filesFromDiscovery = await discoverInstructionFiles(cwd);
  const uniqueInstructionPaths = [
    ...new Set([...filesFromDiscovery, ...opencode.instructions]),
  ];
  const missingInstructions = [];

  const instructions = [];
  for (const filePath of uniqueInstructionPaths) {
    try {
      const content = await readFile(filePath, 'utf8');
      instructions.push({
        path: filePath,
        tokens: estimateTokens(content),
        bytes: Buffer.byteLength(content),
      });
    } catch {
      missingInstructions.push(filePath);
    }
  }

  const usageData = usage ? normalizeUsage(usage) : await loadUsage(cwd);

  const skillRows = skills.map((skill) => {
    const entry = usageData.skills[skill.id] ?? zeroUsage();
    return {
      id: skill.id,
      name: skill.name,
      bodyTokens: skill.tokens || estimateTokens(skill.body),
      descriptionTokens: skill.descriptionTokens || estimateTokens(skill.description),
      autoinvoke: skill.autoinvoke !== false,
      scenarios: Object.keys(skill.scenarios ?? {}),
      hasTriggers: (skill.triggers ?? []).length > 0,
      path: skill.path,
      usage: {
        matched: entry.matched,
        selected: entry.selected,
        lastMatchedAt: entry.lastMatchedAt,
        lastSelectedAt: entry.lastSelectedAt,
      },
    };
  });

  const rawServers = opencode.mcpServers ?? {};
  const probes = probeMcp
    ? await probeMcpServers(rawServers, { timeoutMs: mcpTimeoutMs })
    : [];
  const probeByName = new Map(probes.map((probe) => [probe.name, probe]));

  const mcpServers = Object.entries(rawServers).map(([name, raw]) => {
    const server = normalizeMcpServer(name, raw);
    const probe = probeByName.get(name);
    return {
      name,
      type: server.type,
      enabled: server.enabled,
      url: server.url,
      command: server.command,
      status: probe?.status ?? 'not_probed',
      toolCount: probe?.toolCount ?? 0,
      schemaTokens: probe?.schemaTokens ?? 0,
      error: probe?.error ?? null,
      durationMs: probe?.durationMs ?? 0,
    };
  });

  const usageSummary = summarizeUsage(usageData, {
    skills: skillRows.map((skill) => skill.id),
  });

  const totals = {
    skillCount: skillRows.length,
    autoinvokeCount: skillRows.filter((skill) => skill.autoinvoke).length,
    skillBodies: skillRows.reduce((sum, skill) => sum + skill.bodyTokens, 0),
    skillDescriptions: skillRows
      .filter((skill) => skill.autoinvoke)
      .reduce((sum, skill) => sum + skill.descriptionTokens, 0),
    instructions: instructions.reduce((sum, file) => sum + file.tokens, 0),
    mcpServers: mcpServers.length,
    mcpTools: mcpServers.reduce((sum, server) => sum + server.toolCount, 0),
    mcpToolTokens: mcpServers.reduce((sum, server) => sum + server.schemaTokens, 0),
    conflicts: conflicts.length,
  };

  totals.startupEstimate =
    totals.skillDescriptions + totals.instructions + totals.mcpToolTokens;

  const recommendations = [];
  for (const skill of skillRows) {
    if (skill.bodyTokens > 4000) {
      recommendations.push({
        severity: 'warn',
        skill: skill.id,
        message: `正文约 ${skill.bodyTokens} tokens，建议把示例和模板移到 references/，正文只留流程与规则。`,
      });
    }
    if (skill.descriptionTokens > 120) {
      recommendations.push({
        severity: 'warn',
        skill: skill.id,
        message: `描述约 ${skill.descriptionTokens} tokens，建议改写成“当用户要求…时使用”的触发条件。`,
      });
    }
    if (skill.autoinvoke && skill.scenarios.length === 0) {
      recommendations.push({
        severity: 'info',
        skill: skill.id,
        message: '没有绑定任何场景，可考虑 autoinvoke: false 或补充场景映射。',
      });
    }
    if (!skill.hasTriggers) {
      recommendations.push({
        severity: 'info',
        skill: skill.id,
        message: '没有配置 triggers，关键词召回会退化到名称/描述。',
      });
    }
    if (usageSummary.routes > 0 && skill.usage.selected === 0) {
      recommendations.push({
        severity: 'info',
        skill: skill.id,
        message: '有使用记录以来从未被路由选中，可考虑 autoinvoke: false 或归档。',
      });
    }
  }

  for (const conflict of conflicts) {
    recommendations.push({
      severity: 'warn',
      skill: conflict.id,
      message: `同名技能冲突：保留 ${conflict.kept}，忽略 ${conflict.shadowed}。`,
    });
  }

  for (const file of instructions) {
    if (file.tokens > 2000) {
      recommendations.push({
        severity: 'warn',
        message: `指令文件 ${file.path} 约 ${file.tokens} tokens，建议只保留规则，细节移到 references/ 按需读取。`,
      });
    }
  }

  for (const filePath of missingInstructions) {
    recommendations.push({
      severity: 'info',
      message: `指令文件不存在或未匹配到文件: ${filePath}，已跳过。`,
    });
  }

  for (const entry of opencode.instructionEntries ?? []) {
    if (entry.resolved.length === 0) {
      recommendations.push({
        severity: 'info',
        message: `指令条目 ${entry.entry}（来自 ${entry.configPath}）没有匹配到任何文件。`,
      });
    }
  }

  if (probeMcp) {
    for (const server of mcpServers) {
      if (server.status === 'error') {
        recommendations.push({
          severity: 'warn',
          message: `MCP ${server.name} 连接失败：${server.error}。检查配置或禁用该 server。`,
        });
      } else if (server.status === 'ok' && server.schemaTokens > 3000) {
        recommendations.push({
          severity: 'warn',
          message: `MCP ${server.name} 的 ${server.toolCount} 个工具 schema 约 ${server.schemaTokens} tokens，建议确认是否常驻。`,
        });
      } else if (server.status === 'ok' && server.toolCount === 0) {
        recommendations.push({
          severity: 'info',
          message: `MCP ${server.name} 没有暴露任何工具，可考虑禁用。`,
        });
      }
    }
  } else if (mcpServers.length > 0) {
    recommendations.push({
      severity: 'info',
      message: 'MCP 工具 schema 未探测；运行 `ctxforge audit --probe-mcp` 可估算真实占用。',
    });
  }

  if (mcpServers.length > 3) {
    recommendations.push({
      severity: 'info',
      message: `配置了 ${mcpServers.length} 个 MCP server，建议确认是否都需要常驻；工具 schema 往往比技能描述更大。`,
    });
  }

  if (skillRows.length > 20) {
    recommendations.push({
      severity: 'info',
      message: `技能数量为 ${skillRows.length}，建议启用向量召回并做分层路由。`,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    cwd,
    totals,
    skills: skillRows,
    instructions,
    missingInstructions,
    conflicts,
    usage: usageSummary,
    mcp: { probed: Boolean(probeMcp), servers: mcpServers },
    recommendations,
  };
}

export function formatAudit(report) {
  const lines = [];
  lines.push('Context Audit');
  lines.push('=============');
  lines.push(`目录: ${report.cwd}`);
  lines.push('');
  lines.push('启动常驻估算（不含系统提示、内置工具 schema、历史）:');
  lines.push(`  技能描述（autoinvoke）: ${report.totals.skillDescriptions} tokens`);
  lines.push(`  指令文件:              ${report.totals.instructions} tokens`);
  if (report.mcp?.probed) {
    lines.push(
      `  MCP 工具 schema:       ${report.totals.mcpToolTokens} tokens / ${report.totals.mcpTools} 个工具`,
    );
  }
  lines.push(`  合计:                  ${report.totals.startupEstimate} tokens`);
  if (!report.mcp?.probed && report.totals.mcpServers > 0) {
    lines.push('  （MCP 工具 schema 未探测，使用 --probe-mcp 估算）');
  }
  lines.push('');
  lines.push('全部技能正文（按需加载，不代表启动时全部进入上下文）:');
  lines.push(`  ${report.totals.skillBodies} tokens / ${report.totals.skillCount} 个技能`);
  lines.push('');

  if (report.skills.length > 0) {
    lines.push('技能明细:');
    for (const skill of report.skills) {
      const flags = [
        skill.autoinvoke ? 'autoinvoke' : 'hidden',
        skill.scenarios.length > 0 ? `scenarios:${skill.scenarios.join(',')}` : 'no-scenario',
      ].join(' | ');
      const usage =
        report.usage?.routes > 0
          ? ` | 选中 ${skill.usage?.selected ?? 0}/${skill.usage?.matched ?? 0} 次`
          : '';
      lines.push(
        `  - ${skill.id}: 正文 ${skill.bodyTokens} tokens, 描述 ${skill.descriptionTokens} tokens, ${flags}${usage}`,
      );
    }
    lines.push('');
  }

  if (report.conflicts?.length > 0) {
    lines.push('同名技能冲突:');
    for (const conflict of report.conflicts) {
      lines.push(`  - ${conflict.id}: 保留 ${conflict.kept}，忽略 ${conflict.shadowed}`);
    }
    lines.push('');
  }

  if (report.instructions.length > 0) {
    lines.push('指令文件:');
    for (const file of report.instructions) {
      lines.push(`  - ${file.path}: ${file.tokens} tokens`);
    }
    lines.push('');
  }

  if (report.mcp.servers.length > 0) {
    lines.push('MCP server:');
    for (const server of report.mcp.servers) {
      let detail = server.type;
      if (server.status === 'ok') {
        detail += `, ${server.toolCount} tools, ~${server.schemaTokens} tokens`;
      } else if (server.status === 'error') {
        detail += `, 连接失败: ${server.error}`;
      } else if (server.status === 'skipped') {
        detail += ', 已禁用';
      } else {
        detail += ', 工具 schema 未探测';
      }
      lines.push(`  - ${server.name} (${detail})`);
    }
    lines.push('');
  }

  if (report.usage?.routes > 0) {
    lines.push(
      `使用记录: ${report.usage.routes} 次路由, ${report.usage.fallbacks} 次回退, 最近更新 ${report.usage.updatedAt ?? '-'}`,
    );
    const usedRows = report.usage.skills.filter((row) => row.matched > 0 || row.selected > 0);
    for (const row of usedRows) {
      lines.push(
        `  - ${row.id}: 选中 ${row.selected} 次, 进入候选 ${row.matched} 次, 最近选中 ${row.lastSelectedAt ?? '-'}`,
      );
    }
    if (report.usage.unusedSkills.length > 0) {
      lines.push(`  - 未使用: ${report.usage.unusedSkills.join(', ')}`);
    }
    lines.push('');
  }

  if (report.recommendations.length > 0) {
    lines.push('建议:');
    for (const item of report.recommendations) {
      const prefix = item.severity === 'warn' ? '[!]' : '[i]';
      lines.push(`  ${prefix} ${item.skill ? `${item.skill}: ` : ''}${item.message}`);
    }
  } else {
    lines.push('建议: 暂无');
  }

  return lines.join('\n');
}
