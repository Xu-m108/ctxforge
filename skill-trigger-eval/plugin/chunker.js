// SKILL.md 正文分块：先剥离 frontmatter（不读取 name/description），按 Markdown 标题层级切分，
// 再按约 maxTokens 的块大小切分并对超长段落做重叠。纯函数、零依赖。

export function stripFrontmatter(text) {
  const value = String(text ?? '').replace(/\r\n/g, '\n');
  if (!value.startsWith('---\n')) return value;
  const end = value.indexOf('\n---\n', 4);
  if (end === -1) return value;
  return value.slice(end + '\n---\n'.length);
}

// 启发式：约 2 字符 ≈ 1 token（中英文混合场景，仅用于分块与统计，不是精确 tokenizer）。
export function estimateTokens(text) {
  return Math.ceil(String(text ?? '').length / 2);
}

function splitLongText(text, maxChars) {
  if (text.length <= maxChars) return [text];
  const pieces = [];
  // 优先按句子/换行切，再按字符硬切
  const sentences = text.split(/(?<=[。！？!?；;.\n])/).filter((part) => part.length > 0);
  let buffer = '';
  const flushBuffer = () => {
    if (!buffer) return;
    if (buffer.length <= maxChars) {
      pieces.push(buffer);
    } else {
      for (let start = 0; start < buffer.length; start += maxChars) {
        pieces.push(buffer.slice(start, start + maxChars));
      }
    }
    buffer = '';
  };
  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      flushBuffer();
      for (let start = 0; start < sentence.length; start += maxChars) {
        pieces.push(sentence.slice(start, start + maxChars));
      }
      continue;
    }
    if (buffer.length + sentence.length > maxChars) flushBuffer();
    buffer += sentence;
  }
  flushBuffer();
  return pieces;
}

function parseSections(source) {
  const sections = [];
  const headingStack = [];
  let current = { headingPath: [], lines: [] };
  let inFence = false;
  let hasContent = false;

  const flush = () => {
    const content = current.lines.join('\n').trim();
    if (content) {
      sections.push({ heading: current.headingPath.join(' > '), content });
      hasContent = true;
    }
  };

  for (const line of source.split('\n')) {
    const trimmed = line.trim();
    const fenceMatch = /^(```|~~~)/.test(trimmed);
    if (fenceMatch) {
      inFence = !inFence;
      current.lines.push(line);
      continue;
    }
    const headingMatch = inFence ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (headingMatch) {
      flush();
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) headingStack.pop();
      headingStack.push({ level, title });
      current = { headingPath: headingStack.map((item) => item.title), lines: [] };
      continue;
    }
    current.lines.push(line);
  }
  flush();
  return { sections, hasContent };
}

export function chunkBody(body, options = {}) {
  const maxTokens = Math.max(40, Math.trunc(options.maxTokens ?? 400));
  const overlap = Math.min(0.5, Math.max(0, Number(options.overlap ?? 0.15)));
  const minTokens = Math.max(1, Math.trunc(options.minTokens ?? 20));
  const maxChunks = Math.max(1, Math.trunc(options.maxChunks ?? 12));
  const maxChars = maxTokens * 2;
  const overlapChars = Math.floor(maxChars * overlap);

  const source = stripFrontmatter(body).trim();
  if (!source) return [];
  const { sections } = parseSections(source);
  const rawChunks = [];

  for (const section of sections) {
    const prefix = section.heading ? `${section.heading}\n` : '';
    const paragraphs = section.content
      .split(/\n\s*\n/)
      .map((part) => part.trim())
      .filter(Boolean);
    const units = [];
    for (const paragraph of paragraphs) {
      if (estimateTokens(paragraph) <= maxTokens) {
        units.push(paragraph);
      } else {
        for (const piece of splitLongText(paragraph, maxChars)) {
          if (piece.trim()) units.push(piece.trim());
        }
      }
    }
    if (units.length === 0) continue;

    const pushChunk = (bodyText) => {
      const trimmed = bodyText.trim();
      if (!trimmed) return;
      const chunkText = `${prefix}${trimmed}`.trim();
      rawChunks.push({ heading: section.heading || null, text: chunkText, tokens: estimateTokens(chunkText) });
    };

    let current = '';
    let pendingOverlap = '';
    for (const unit of units) {
      if (current) {
        const candidate = `${current}\n\n${unit}`;
        if (estimateTokens(candidate) <= maxTokens) {
          current = candidate;
          continue;
        }
        pushChunk(current);
        pendingOverlap = overlapChars > 0 ? current.slice(-overlapChars) : '';
        current = pendingOverlap ? `${pendingOverlap}\n\n${unit}` : unit;
        if (estimateTokens(current) > maxTokens) current = unit;
      } else {
        current = pendingOverlap ? `${pendingOverlap}\n\n${unit}` : unit;
        if (estimateTokens(current) > maxTokens) current = unit;
      }
    }
    if (current.trim()) pushChunk(current);
  }

  const filtered = rawChunks.filter((chunk) => chunk.tokens >= minTokens);
  return filtered.slice(0, maxChunks);
}
