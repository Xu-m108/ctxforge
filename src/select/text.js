const CJK_SEQUENCE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;
const ASCII_WORD = /[a-z0-9][a-z0-9._+#-]*/g;

const STOPWORDS = new Set([
  '帮我', '请', '一下', '一个', '怎么', '如何', '可以', '需要', '现在', '然后',
  '以及', '这个', '那个', '这些', '那些', '我的', '你的', '我们', '他们',
  'the', 'a', 'an', 'to', 'of', 'and', 'for', 'with', 'is', 'are', 'i', 'you',
  'please', 'help', 'me', 'my', 'this', 'that', 'it', 'in', 'on', 'at',
]);

/**
 * 中文按 bigram 切分，英文按词切分。bigram 比单字更能区分“天气”和“页面”。
 */
export function tokenize(text) {
  const normalized = String(text ?? '')
    .toLowerCase()
    .normalize('NFKC');
  const tokens = [];

  for (const match of normalized.matchAll(ASCII_WORD)) {
    if (!STOPWORDS.has(match[0])) tokens.push(match[0]);
  }

  for (const match of normalized.matchAll(CJK_SEQUENCE)) {
    const chars = [...match[0]];
    if (chars.length === 1) {
      if (!STOPWORDS.has(chars[0])) tokens.push(chars[0]);
      continue;
    }
    for (let index = 0; index < chars.length - 1; index += 1) {
      const token = chars[index] + chars[index + 1];
      if (!STOPWORDS.has(token)) tokens.push(token);
    }
  }

  return tokens;
}

export function uniqueTokens(text) {
  return [...new Set(tokenize(text))];
}

export function tokenSet(text) {
  return new Set(tokenize(text));
}

export function coverage(queryTokens, referenceTokens) {
  if (queryTokens.length === 0) return 0;
  const reference = referenceTokens instanceof Set ? referenceTokens : new Set(referenceTokens);
  let hits = 0;
  for (const token of queryTokens) {
    if (reference.has(token)) hits += 1;
  }
  return hits / queryTokens.length;
}

export function normalizeText(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
}

export function includesPhrase(text, phrase) {
  const haystack = normalizeText(text);
  const needle = normalizeText(phrase);
  if (!needle) return false;
  return haystack.includes(needle);
}

export function matchAnyPhrase(text, phrases) {
  return (phrases ?? []).filter((phrase) => includesPhrase(text, phrase));
}

const NEGATION_BEFORE = /(不要|别用|不要用|别|不用|不需要|无需|勿|not|don't|do not|never)\s*$/;
const NEGATION_START = /^(不要|别用|不要用|别|不用|不需要|无需|勿|not|don't|do not|never)/;

/**
 * 反触发词匹配：忽略被否定的短语。
 * 例如“不要生成测试代码”不会命中反触发词“生成测试代码”，
 * 但会命中反触发词“不要生成测试代码”。
 */
export function matchAntiTriggers(text, phrases = []) {
  const haystack = normalizeText(text);
  const matched = [];

  for (const phrase of phrases) {
    const needle = normalizeText(phrase);
    if (!needle) continue;
    const phraseIsNegative = NEGATION_START.test(needle);
    let index = haystack.indexOf(needle);

    while (index !== -1) {
      const before = haystack.slice(Math.max(0, index - 10), index);
      if (phraseIsNegative || !NEGATION_BEFORE.test(before)) {
        matched.push(phrase);
        break;
      }
      index = haystack.indexOf(needle, index + 1);
    }
  }

  return matched;
}

export function createBm25(docs) {
  const docTokens = new Map();
  const documentFrequency = new Map();
  let totalLength = 0;

  for (const doc of docs) {
    const tokens = tokenize(doc.text);
    docTokens.set(doc.id, tokens);
    totalLength += tokens.length;
    for (const term of new Set(tokens)) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }

  const documentCount = docs.length;
  const averageLength = documentCount > 0 ? totalLength / documentCount : 1;
  const k1 = 1.2;
  const b = 0.75;

  return {
    score(query) {
      const queryTokens = uniqueTokens(query);
      const scores = new Map();

      for (const doc of docs) {
        const tokens = docTokens.get(doc.id) ?? [];
        const termFrequency = new Map();
        for (const token of tokens) {
          termFrequency.set(token, (termFrequency.get(token) ?? 0) + 1);
        }

        let score = 0;
        for (const term of queryTokens) {
          const frequency = termFrequency.get(term) ?? 0;
          if (frequency === 0) continue;
          const df = documentFrequency.get(term) ?? 0;
          const idf = Math.log(1 + (documentCount - df + 0.5) / (df + 0.5));
          const denominator =
            frequency + k1 * (1 - b + (b * tokens.length) / (averageLength || 1));
          score += (idf * (frequency * (k1 + 1))) / denominator;
        }
        scores.set(doc.id, score);
      }

      return scores;
    },
  };
}

export function normalizeScores(scores) {
  const values = [...scores.values()];
  if (values.length === 0) return new Map();
  const min = Math.min(...values);
  const max = Math.max(...values);
  const result = new Map();

  for (const [key, value] of scores) {
    if (max === min) {
      result.set(key, max > 0 ? 1 : 0);
    } else {
      result.set(key, (value - min) / (max - min));
    }
  }

  return result;
}

export function rankScores(scores) {
  const ranked = [...scores.entries()]
    .filter(([, score]) => score > 0)
    .sort((a, b) => b[1] - a[1]);
  const ranks = new Map();
  ranked.forEach(([key], index) => ranks.set(key, index + 1));
  return ranks;
}

export function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, value));
}
