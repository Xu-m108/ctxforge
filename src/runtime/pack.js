export function buildContextPack(result) {
  return {
    request: result.request,
    mode: result.mode,
    flow: result.flow
      ? {
          id: result.flow.id,
          name: result.flow.name,
          phase: result.flow.phase,
          current: result.flow.current?.skill ?? null,
          next: result.flow.next?.skill ?? null,
        }
      : null,
    load: (result.selected ?? []).map((item) => ({
      id: item.id,
      name: item.name,
      path: item.path,
      tokens: item.tokens,
      reasons: item.reasons,
    })),
    estimatedTokens: result.estimatedTokens,
    fallback: result.fallback
      ? {
          reason: result.fallback.reason,
          mode: result.fallback.mode,
          candidates: result.fallback.candidates,
          hint: result.fallback.hint,
        }
      : null,
    warnings: result.warnings ?? [],
  };
}

export function formatContextPack(pack) {
  const lines = [];
  lines.push(`Context Pack: ${pack.request}`);
  lines.push(`Mode: ${pack.mode}`);
  if (pack.flow) {
    lines.push(
      `Flow: ${pack.flow.id} (phase: ${pack.flow.phase ?? 'none'}) current=${pack.flow.current ?? 'none'} next=${pack.flow.next ?? 'none'}`,
    );
  }
  if (pack.load.length > 0) {
    lines.push('Load:');
    pack.load.forEach((item, index) => {
      lines.push(
        `  ${index + 1}. ${item.id}  ~${item.tokens} tokens  ${item.path ?? ''}`.trimEnd(),
      );
    });
  } else {
    lines.push('Load: none');
  }
  lines.push(`Estimated: ${pack.estimatedTokens} tokens`);
  if (pack.fallback) {
    lines.push(`Fallback: ${pack.fallback.reason} (${pack.fallback.mode})`);
    lines.push(`  ${pack.fallback.hint}`);
  }
  return lines.join('\n');
}
