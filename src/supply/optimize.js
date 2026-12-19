import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

/**
 * 在 SKILL.md frontmatter 中设置 metadata.opencode/autoinvoke: false。
 * 保留原有 frontmatter 和正文，只做最小改动。
 */
export function setAutoinvokeFalse(source) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/);

  if (!match) {
    return {
      changed: true,
      content: `---${eol}metadata:${eol}  opencode/autoinvoke: false${eol}---${eol}${eol}${source}`,
      note: '已添加 frontmatter 并设置 autoinvoke:false',
    };
  }

  const header = match[1];
  if (/disable-model-invocation:\s*true/i.test(header)) {
    return { changed: false, content: source, note: '已通过 disable-model-invocation 禁用' };
  }
  if (/opencode\/autoinvoke:\s*false/i.test(header)) {
    return { changed: false, content: source, note: '已是 autoinvoke:false' };
  }

  let nextHeader;
  if (/opencode\/autoinvoke:\s*true/i.test(header)) {
    nextHeader = header.replace(/(opencode\/autoinvoke:\s*)true/i, '$1false');
  } else if (/^metadata:\s*$/m.test(header)) {
    nextHeader = header.replace(/^(metadata:\s*)$/m, `$1${eol}  opencode/autoinvoke: false`);
  } else {
    nextHeader = `${header}${eol}metadata:${eol}  opencode/autoinvoke: false`;
  }

  const content =
    source.slice(0, match.index) +
    `---${eol}${nextHeader}${eol}---` +
    source.slice(match.index + match[0].length);

  return { changed: true, content, note: '已设置 metadata.opencode/autoinvoke:false' };
}

/**
 * 根据审计结果生成瘦身计划。
 * automatic 动作可以通过 applySlimPlan 应用；其余只作为人工建议。
 */
export function buildSlimPlan(report) {
  const actions = [];
  const usageActive = (report.usage?.routes ?? 0) > 0;

  for (const skill of report.skills ?? []) {
    const reasons = [];
    if (skill.autoinvoke && skill.scenarios.length === 0) reasons.push('没有绑定任何场景');
    if (
      skill.autoinvoke &&
      usageActive &&
      (skill.usage?.selected ?? 0) === 0 &&
      (skill.usage?.matched ?? 0) === 0
    ) {
      reasons.push('有使用记录但从未被路由匹配');
    }
    if (reasons.length === 0) continue;

    actions.push({
      id: `hide-skill:${skill.id}`,
      kind: 'hide-skill',
      skill: skill.id,
      target: skill.path,
      automatic: Boolean(skill.path),
      reason: reasons.join('；'),
      description: `将 ${skill.id} 设为 autoinvoke:false，启动时不再展示其描述`,
      estimatedSavings: skill.descriptionTokens ?? 0,
      before: { autoinvoke: true },
      after: { autoinvoke: false },
    });
  }

  for (const conflict of report.conflicts ?? []) {
    actions.push({
      id: `resolve-conflict:${conflict.id}`,
      kind: 'resolve-conflict',
      skill: conflict.id,
      target: conflict.shadowed,
      automatic: false,
      reason: `同名技能冲突：${conflict.kept} 覆盖了 ${conflict.shadowed}`,
      description: `删除或重命名 ${conflict.shadowed}，避免误以为两份技能都在生效`,
      estimatedSavings: 0,
    });
  }

  for (const file of report.instructions ?? []) {
    if (file.tokens <= 2000) continue;
    actions.push({
      id: `trim-instruction:${file.path}`,
      kind: 'trim-instruction',
      target: file.path,
      automatic: false,
      reason: `指令文件约 ${file.tokens} tokens，超过 2000`,
      description: `把 ${file.path} 的细节移到 references/，正文只保留规则`,
      estimatedSavings: file.tokens - 2000,
    });
  }

  if (report.mcp?.probed) {
    for (const server of report.mcp.servers ?? []) {
      if (server.status === 'error') {
        actions.push({
          id: `disable-mcp:${server.name}`,
          kind: 'disable-mcp',
          target: server.name,
          automatic: false,
          reason: `MCP ${server.name} 无法连接：${server.error}`,
          description: `检查或禁用 MCP ${server.name}`,
          estimatedSavings: 0,
        });
      } else if (server.status === 'ok' && server.toolCount === 0) {
        actions.push({
          id: `disable-mcp:${server.name}`,
          kind: 'disable-mcp',
          target: server.name,
          automatic: false,
          reason: `MCP ${server.name} 没有暴露任何工具`,
          description: `在 opencode 配置中禁用未使用的 MCP ${server.name}`,
          estimatedSavings: 0,
        });
      } else if (server.status === 'ok' && server.schemaTokens > 3000) {
        actions.push({
          id: `review-mcp:${server.name}`,
          kind: 'review-mcp',
          target: server.name,
          automatic: false,
          reason: `MCP ${server.name} 的 ${server.toolCount} 个工具 schema 约 ${server.schemaTokens} tokens`,
          description: `确认 ${server.name} 是否必须常驻；不需要时在 opencode.json 中设置 enabled:false`,
          estimatedSavings: server.schemaTokens,
        });
      }
    }
  }

  const automatic = actions.filter((action) => action.automatic);
  const manual = actions.filter((action) => !action.automatic);

  return {
    generatedAt: new Date().toISOString(),
    actions,
    automaticCount: automatic.length,
    manualCount: manual.length,
    estimatedSavings: automatic.reduce((sum, action) => sum + (action.estimatedSavings ?? 0), 0),
    manualSavings: manual.reduce((sum, action) => sum + (action.estimatedSavings ?? 0), 0),
  };
}

export async function applySlimPlan(plan, { cwd = process.cwd(), dryRun = false } = {}) {
  const results = [];

  for (const action of plan.actions ?? []) {
    if (!action.automatic) {
      results.push({
        id: action.id,
        status: 'manual',
        target: action.target,
        message: action.description ?? action.reason,
      });
      continue;
    }

    if (action.kind === 'hide-skill') {
      if (!action.target) {
        results.push({
          id: action.id,
          status: 'failed',
          target: action.target,
          message: '技能缺少 path，无法定位 SKILL.md',
        });
        continue;
      }
      const target = resolve(cwd, action.target);
      try {
        const source = await readFile(target, 'utf8');
        const updated = setAutoinvokeFalse(source);
        if (!dryRun && updated.changed) await writeFile(target, updated.content, 'utf8');
        results.push({
          id: action.id,
          status: updated.changed ? (dryRun ? 'would_apply' : 'applied') : 'skipped',
          target,
          message: updated.note,
        });
      } catch (error) {
        results.push({ id: action.id, status: 'failed', target, message: error.message });
      }
      continue;
    }

    results.push({
      id: action.id,
      status: 'skipped',
      target: action.target,
      message: '该动作不支持自动应用',
    });
  }

  return {
    dryRun,
    results,
    applied: results.filter((item) => item.status === 'applied' || item.status === 'would_apply'),
    skipped: results.filter((item) => item.status === 'skipped'),
    manual: results.filter((item) => item.status === 'manual'),
    failed: results.filter((item) => item.status === 'failed'),
  };
}

export function formatSlimPlan(plan) {
  const lines = [];
  lines.push('瘦身计划');
  lines.push('========');
  if (plan.actions.length === 0) {
    lines.push('暂无需要处理的项。');
    return lines.join('\n');
  }

  const automatic = plan.actions.filter((action) => action.automatic);
  const manual = plan.actions.filter((action) => !action.automatic);

  if (automatic.length > 0) {
    lines.push('可自动应用:');
    for (const action of automatic) {
      lines.push(
        `  [auto] ${action.description}（预计节省约 ${action.estimatedSavings} tokens）`,
      );
      lines.push(`         原因: ${action.reason}`);
      lines.push(`         目标: ${action.target}`);
    }
    lines.push('');
  }

  if (manual.length > 0) {
    lines.push('需要人工处理:');
    for (const action of manual) {
      lines.push(`  [manual] ${action.description}`);
      lines.push(`           原因: ${action.reason}`);
      lines.push(`           目标: ${action.target}`);
    }
    lines.push('');
  }

  lines.push(
    `合计: ${automatic.length} 项可自动应用（约 ${plan.estimatedSavings} tokens），${manual.length} 项需人工处理。`,
  );
  lines.push('运行 `ctxforge optimize --apply` 确认后应用自动项。');
  return lines.join('\n');
}

export function formatApplyResult(result) {
  const lines = [];
  lines.push(result.dryRun ? '预览应用结果:' : '已应用:');
  for (const item of result.results) {
    const prefix =
      item.status === 'applied'
        ? '✓'
        : item.status === 'would_apply'
          ? '~'
          : item.status === 'manual'
            ? '[manual]'
            : item.status === 'failed'
              ? '✗'
              : '-';
    lines.push(`  ${prefix} ${item.id}${item.message ? `: ${item.message}` : ''}`);
  }
  lines.push(
    `统计: 应用 ${result.applied.length}，跳过 ${result.skipped.length}，人工 ${result.manual.length}，失败 ${result.failed.length}`,
  );
  return lines.join('\n');
}
