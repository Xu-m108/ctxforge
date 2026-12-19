import { readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

export function normalizePath(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
}

export function globToRegex(glob) {
  const pattern = normalizePath(glob);
  let regex = '';

  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1;
        if (pattern[index + 1] === '/') {
          index += 1;
          regex += '(?:.*/)?';
        } else {
          regex += '.*';
        }
      } else {
        regex += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      regex += '[^/]';
      continue;
    }
    if ('\\^$+.|()[]{}'.includes(char)) {
      regex += `\\${char}`;
      continue;
    }
    regex += char;
  }

  return new RegExp(`^${regex}$`);
}

export function matchesGlob(filePath, glob) {
  return globToRegex(glob).test(normalizePath(filePath));
}

export function hasGlobMagic(value) {
  return /[*?[\]{}]/.test(String(value ?? ''));
}

async function walkFiles(directory, base, output, depth = 0) {
  if (depth > 8 || output.length >= 500) return;

  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(fullPath, base, output, depth + 1);
    } else if (entry.isFile()) {
      output.push(normalizePath(relative(base, fullPath)));
    }
  }
}

/**
 * 展开一个 glob。相对路径按 cwd 解析，绝对路径直接按绝对路径展开。
 * 没有通配符时直接返回解析后的路径。
 */
export async function expandGlob(entry, cwd = process.cwd()) {
  const normalized = normalizePath(entry);
  if (!hasGlobMagic(normalized)) return [resolve(cwd, normalized)];

  const magicIndex = normalized.search(/[*?[\]{}]/);
  const slashIndex = normalized.lastIndexOf('/', magicIndex);
  const basePattern = slashIndex === -1 ? '' : normalized.slice(0, slashIndex);
  const isAbsolute = normalized.startsWith('/');
  const baseDir = isAbsolute ? resolve(basePattern || '/') : resolve(cwd, basePattern || '.');
  const remainder = basePattern ? normalized.slice(basePattern.length + 1) : normalized;

  const files = [];
  await walkFiles(baseDir, baseDir, files);

  return files
    .filter((file) => matchesGlob(file, remainder))
    .map((file) => resolve(baseDir, file));
}
