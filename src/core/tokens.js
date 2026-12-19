const CJK_RANGES = [
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xf900, 0xfaff],
  [0x3040, 0x30ff],
  [0xac00, 0xd7af],
  [0x20000, 0x2a6df],
];

function isCjk(codePoint) {
  return CJK_RANGES.some(([start, end]) => codePoint >= start && codePoint <= end);
}

/**
 * 轻量 token 估算，不依赖外部 tokenizer。
 * 中文约 1.5 字/token，拉丁字符约 4 字符/token，其他约 3 字符/token。
 */
export function estimateTokens(text) {
  if (!text) return 0;
  const value = String(text);
  let cjk = 0;
  let ascii = 0;
  let other = 0;

  for (const char of value) {
    const code = char.codePointAt(0);
    if (isCjk(code)) cjk += 1;
    else if (code < 0x80) ascii += 1;
    else other += 1;
  }

  return Math.ceil(cjk / 1.5 + ascii / 4 + other / 3);
}

export function estimateJsonTokens(value) {
  return estimateTokens(JSON.stringify(value));
}

export function formatTokens(tokens) {
  const value = Number(tokens) || 0;
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}K`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}
