// 读取技能目录中的 SKILL.md + examples.txt。
// examples.txt 每行一条用户场景；空行和以 # 开头的注释行忽略。
// 只读取目录名、SKILL.md 和 examples.txt；不读取 name/description/triggers/tags/category。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

function sha256(text) {
  return `sha256:${createHash('sha256').update(String(text)).digest('hex')}`;
}

export function readExamplesTxt(file) {
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => line.replace(/^[-*•]\s*/, '').replace(/^\d+[.)、]\s*/, '').trim())
    .filter(Boolean);
}

export function loadSkillsFromDirectory(skillsDir) {
  if (!existsSync(skillsDir)) throw new Error(`技能目录不存在: ${skillsDir}`);
  const dirNames = readdirSync(skillsDir)
    .filter((dirName) => statSync(join(skillsDir, dirName)).isDirectory())
    .sort();
  const skills = [];
  const missing = [];
  for (const dirName of dirNames) {
    const dir = join(skillsDir, dirName);
    const skillPath = join(dir, 'SKILL.md');
    if (!existsSync(skillPath)) continue;
    const examplesPath = join(dir, 'examples.txt');
    if (!existsSync(examplesPath)) {
      missing.push(`${dirName}/examples.txt`);
      continue;
    }
    const body = readFileSync(skillPath, 'utf8');
    const examples = readExamplesTxt(examplesPath);
    if (examples.length === 0) {
      missing.push(`${dirName}/examples.txt (empty)`);
      continue;
    }
    skills.push({
      id: dirName,
      body,
      examples,
      examplesSource: 'txt',
      bodyHash: sha256(body),
      examplesHash: sha256(JSON.stringify(examples)),
    });
  }
  if (missing.length > 0) {
    throw new Error(`以下技能缺少有效的 examples.txt: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ` ... 共 ${missing.length} 个` : ''}`);
  }
  if (skills.length === 0) throw new Error(`没有在 ${skillsDir} 下找到包含 SKILL.md + examples.txt 的技能`);
  return { version: 1, source: 'skills-dir', skills };
}
