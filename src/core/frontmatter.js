/**
 * 解析 SKILL.md 的 YAML frontmatter。
 * 只支持技能元数据常用的 YAML 子集：key: value、一层嵌套、布尔/数字/引号/行内数组。
 */
export function parseFrontmatter(source) {
  const text = String(source ?? '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return { data: {}, body: text };

  const end = text.indexOf('\n---', 4);
  if (end === -1) return { data: {}, body: text };

  const header = text.slice(4, end);
  const body = text.slice(end + 4).replace(/^\n+/, '');

  return { data: parseYamlSubset(header), body };
}

function parseYamlSubset(header) {
  const data = {};
  let current = null;

  for (const rawLine of header.split('\n')) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith('#')) continue;

    const indent = rawLine.length - rawLine.trimStart().length;
    const line = rawLine.trim();
    const colon = line.indexOf(':');
    if (colon === -1) continue;

    const key = line.slice(0, colon).trim();
    const rawValue = line.slice(colon + 1).trim();

    if (indent > 0 && current) {
      if (!data[current] || typeof data[current] !== 'object') data[current] = {};
      data[current][key] = parseScalar(rawValue);
      continue;
    }

    current = key;
    if (rawValue === '') {
      data[key] = {};
    } else {
      data[key] = parseScalar(rawValue);
      current = null;
    }
  }

  return data;
}

function parseScalar(raw) {
  if (raw === '') return '';
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === 'null' || raw === '~') return null;

  if (/^\[.*\]$/.test(raw)) {
    return raw
      .slice(1, -1)
      .split(',')
      .map((item) => unquote(item.trim()))
      .filter(Boolean);
  }

  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return unquote(raw);
}

function unquote(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

export function readSkillMeta(filePath, source, idHint) {
  const { data, body } = parseFrontmatter(source);
  const autoinvoke =
    data?.metadata?.['opencode/autoinvoke'] !== false &&
    data?.['disable-model-invocation'] !== true;

  return {
    id: idHint,
    name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : idHint,
    description: typeof data.description === 'string' ? data.description.trim() : '',
    autoinvoke,
    frontmatter: data,
    body,
    path: filePath,
  };
}
