export function applyBudget(selected, { maxTokens, requiredIds = [] }) {
  const required = new Set(requiredIds);
  const requiredItems = selected.filter((item) => required.has(item.id));
  const optionalItems = selected
    .filter((item) => !required.has(item.id))
    .sort((a, b) => b.score - a.score);

  const kept = [...requiredItems];
  const dropped = [];
  let estimatedTokens = requiredItems.reduce((sum, item) => sum + (item.tokens ?? 0), 0);

  for (const item of optionalItems) {
    const cost = item.tokens ?? 0;
    if (estimatedTokens + cost <= maxTokens) {
      kept.push(item);
      estimatedTokens += cost;
    } else {
      dropped.push(item);
    }
  }

  kept.sort((a, b) => b.score - a.score);

  return {
    selected: kept,
    dropped,
    estimatedTokens,
    overBudget: estimatedTokens > maxTokens,
  };
}
