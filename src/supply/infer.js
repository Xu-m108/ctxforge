function cleanPhrase(value) {
  let phrase = String(value ?? '')
    .replace(/[`*_#>\[\]()（）]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  phrase = phrase.replace(/^(当用户|当需要|当|在用户|在需要|用于|适用于|针对)\s*/, '');
  phrase = phrase.replace(/(的时候|的情况下|场景下|时)?\s*(使用|调用|触发|生效)$/, '');
  phrase = phrase.replace(/[。.!！?？:：]+$/g, '').trim();
  return phrase;
}

function pushPhrase(output, seen, value, limit) {
  if (output.length >= limit) return;
  const phrase = cleanPhrase(value);
  if (phrase.length < 2 || phrase.length > 30) return;
  const key = phrase.toLowerCase();
  if (seen.has(key)) return;
  seen.add(key);
  output.push(phrase);
}

/**
 * 从技能描述和名称推断初始触发词，供 ctxforge init 生成草稿。
 */
export function inferTriggers(skill, { limit = 10 } = {}) {
  const output = [];
  const seen = new Set();
  const description = String(skill?.description ?? '');

  // 1. 引号 / 反引号里的短语最明确
  for (const match of description.matchAll(/[「“"'‘'`《]([^」”"'’'`》]{2,30})[」”"'’'`》]/g)) {
    pushPhrase(output, seen, match[1], limit);
  }

  // 2. “当用户要求 X 时使用” 里的 X
  let rest = description;
  const clause = description.match(
    /(?:当用户(?:要求|需要|说|提到)?|当需要|在需要|适用于|用于)\s*([^。.!！?\n]+?)\s*(?:时使用|的时候使用|时|的时候|场景下使用|场景下)/,
  );
  if (clause) {
    for (const part of clause[1].split(/[、，,；;/]/)) {
      pushPhrase(output, seen, part, limit);
    }
    rest = description.replace(clause[0], ' ');
  }

  // 3. 其余描述按句/顿号拆分
  for (const sentence of rest.split(/[。.!！?\n；;]/)) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    for (const part of trimmed.split(/[、，,]/)) {
      pushPhrase(output, seen, part, limit);
    }
  }

  // 4. 名称与 ID 变体
  if (skill?.name) pushPhrase(output, seen, skill.name, limit);
  if (skill?.id) pushPhrase(output, seen, String(skill.id).replace(/[-_]+/g, ' '), limit);

  return output;
}

export function inferTriggersFromSkills(skills = []) {
  const result = new Map();
  for (const skill of skills) {
    result.set(skill.id, inferTriggers(skill));
  }
  return result;
}
