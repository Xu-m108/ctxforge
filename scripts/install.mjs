#!/usr/bin/env node
// ctxforge 安装器：把插件装进某个项目，生成配置，校验/准备索引。
// 用法：node scripts/install.mjs --project /path/to/project --skills-dir /path/to/skills
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_SOURCE = join(ROOT, 'skill-trigger-eval', 'plugin');
const INDEX_BUILDER = join(ROOT, 'skill-trigger-eval', 'scripts', 'build-vector-index.mjs');
const CONFIG_NAME = 'ctxforge.plugin.json';

export function parseArgs(argv) {
  const args = {
    project: process.cwd(),
    skillsDir: null,
    indexDir: null,
    pluginSource: PLUGIN_SOURCE,
    name: 'ctxforge',
    mode: 'link',
    minScore: 0.35,
    embeddingUrl: 'http://127.0.0.1:8766/v1',
    embeddingModel: 'Qwen3-Embedding-0.6B',
    embeddingDims: 1024,
    buildIndex: false,
    downloadIndex: null,
    indexSha256: null,
    hideNative: false,
    check: false,
    dryRun: false,
    force: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    switch (key) {
      case '--project': args.project = value; i += 1; break;
      case '--skills-dir': args.skillsDir = value; i += 1; break;
      case '--index-dir': args.indexDir = value; i += 1; break;
      case '--plugin-source': args.pluginSource = value; i += 1; break;
      case '--name': args.name = value; i += 1; break;
      case '--mode': args.mode = value; i += 1; break;
      case '--min-score': args.minScore = Number(value); i += 1; break;
      case '--embedding-url': args.embeddingUrl = value; i += 1; break;
      case '--embedding-model': args.embeddingModel = value; i += 1; break;
      case '--embedding-dims': args.embeddingDims = Number(value); i += 1; break;
      case '--build-index': args.buildIndex = true; break;
      case '--download-index': args.downloadIndex = value; i += 1; break;
      case '--index-sha256': args.indexSha256 = value; i += 1; break;
      case '--hide-native': args.hideNative = true; break;
      case '--check': args.check = true; break;
      case '--dry-run': args.dryRun = true; break;
      case '--force': args.force = true; break;
      case '--help': args.help = true; break;
      default:
        throw new Error(`未知参数：${key}`);
    }
  }
  return args;
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

export function listSkills(skillsDir) {
  if (!existsSync(skillsDir)) throw new Error(`技能目录不存在：${skillsDir}`);
  return readdirSync(skillsDir)
    .filter((name) => {
      const dir = join(skillsDir, name);
      try {
        return statSync(dir).isDirectory() && existsSync(join(dir, 'SKILL.md'));
      } catch {
        return false;
      }
    })
    .sort();
}

export function readIndex(indexDir) {
  const metaPath = join(indexDir, 'meta.json');
  const vectorsPath = join(indexDir, 'vectors.f32');
  if (!existsSync(metaPath) || !existsSync(vectorsPath)) return null;
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  return {
    meta,
    vectorsPath,
    vectorsBytes: statSync(vectorsPath).size,
    entries: Array.isArray(meta.entries) ? meta.entries.length : 0,
    dim: Number(meta.dim ?? meta.dimensions ?? 0),
    mode: String(meta.mode ?? ''),
  };
}

export function validateIndex(index, dims) {
  const problems = [];
  if (!index) return ['缺少 meta.json 或 vectors.f32'];
  if (!Number.isFinite(index.dim) || index.dim <= 0) problems.push('meta.json 缺少有效 dim');
  if (Number.isFinite(dims) && index.dim !== dims) problems.push(`索引维度 ${index.dim} 与配置 ${dims} 不一致`);
  if (index.entries <= 0) problems.push('索引没有任何条目');
  if (index.vectorsBytes !== index.entries * index.dim * 4) {
    problems.push(`vectors.f32 大小 ${index.vectorsBytes} 与 ${index.entries} × ${index.dim} × 4 不一致`);
  }
  if (index.mode && index.mode !== 'examples-only') problems.push(`索引模式为 ${index.mode}，期望 examples-only`);
  return problems;
}

function ensurePlugin(target, source, { mode, force, dryRun }) {
  const exists = existsSync(target) || (() => {
    try { lstatSync(target); return true; } catch { return false; }
  })();
  if (exists && !force) return { action: 'kept', target };
  if (dryRun) return { action: exists ? 'replace' : 'create', target };
  if (exists) rmSync(target, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  if (mode === 'copy') {
    cpSync(source, target, { recursive: true });
    return { action: exists ? 'replaced-copy' : 'copied', target };
  }
  try {
    symlinkSync(source, target, 'dir');
    return { action: exists ? 'replaced-link' : 'linked', target };
  } catch {
    cpSync(source, target, { recursive: true });
    return { action: exists ? 'replaced-copy' : 'copied', target };
  }
}

export function hideNativeSkills(skillsDir, { dryRun = false } = {}) {
  const changed = [];
  const skipped = [];
  for (const id of listSkills(skillsDir)) {
    const file = join(skillsDir, id, 'SKILL.md');
    const text = readFileSync(file, 'utf8');
    const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
    if (!match) { skipped.push(`${id}: no-frontmatter`); continue; }
    if (/opencode\/autoinvoke\s*:/.test(match[1])) { skipped.push(`${id}: already`); continue; }
    let front = match[1];
    if (/^metadata\s*:\s*$/m.test(front)) {
      front = front.replace(/^(metadata\s*:\s*)$/m, '$1\n  opencode/autoinvoke: false');
    } else {
      front = `${front}\nmetadata:\n  opencode/autoinvoke: false`;
    }
    const next = `---\n${front}\n---\n${text.slice(match[0].length)}`;
    if (!dryRun) {
      writeFileSync(file, next);
      // 与仓库约定保持一致：meta.json 的 bodyHash 覆盖整个 SKILL.md。
      const metaPath = join(skillsDir, id, 'meta.json');
      if (existsSync(metaPath)) {
        try {
          const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
          meta.bodyHash = `sha256:${sha256(next)}`;
          writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
        } catch {
          // meta.json 损坏时只改 SKILL.md，不阻塞安装
        }
      }
    }
    changed.push(id);
  }
  return { changed, skipped };
}

async function downloadIndex(url, indexDir, sha256Expected) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`下载索引失败：HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  const actual = sha256(buffer);
  if (sha256Expected && actual !== sha256Expected) {
    throw new Error(`索引校验失败：期望 ${sha256Expected}，实际 ${actual}`);
  }
  const zipPath = join(dirname(indexDir), `ctxforge-index-${Date.now()}.zip`);
  mkdirSync(dirname(zipPath), { recursive: true });
  writeFileSync(zipPath, buffer);
  mkdirSync(indexDir, { recursive: true });
  const unzip = spawnSync('unzip', ['-o', '-q', zipPath, '-d', indexDir], { encoding: 'utf8' });
  rmSync(zipPath, { force: true });
  if (unzip.status !== 0) throw new Error(`解压索引失败：${unzip.stderr || unzip.stdout}`);
  return actual;
}

function buildIndex(args) {
  const env = {
    ...process.env,
    EMBEDDING_BASE_URL: args.embeddingUrl,
    EMBEDDING_MODEL: args.embeddingModel,
    EMBEDDING_DIMENSIONS: String(args.embeddingDims),
  };
  const result = spawnSync(
    process.execPath,
    [INDEX_BUILDER, '--skills-dir', args.skillsDir, '--out', args.indexDir, '--examples-only', '--force'],
    { stdio: 'inherit', env },
  );
  if (result.status !== 0) throw new Error(`构建索引失败（退出码 ${result.status}）`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`用法：node scripts/install.mjs --skills-dir <目录> [选项]

必填：
  --skills-dir <dir>        技能目录（每个技能一个子目录，含 SKILL.md）
  --project <dir>           安装到哪个项目，默认当前目录

索引（三选一）：
  --build-index             用本地 embedding 服务现场构建索引
  --download-index <url>    下载索引 zip（可配 --index-sha256）
  （都不传）                要求 --index-dir 已存在且有效

其他：
  --index-dir <dir>         索引目录，默认 <project>/.ctxforge/index
  --mode <link|copy>        插件安装方式，默认 link
  --name <name>             插件目录名，默认 ctxforge
  --min-score <n>           低分保险线，默认 0.35
  --embedding-url <url>     默认 http://127.0.0.1:8766/v1
  --embedding-model <name>  默认 Qwen3-Embedding-0.6B
  --embedding-dims <n>      默认 1024
  --hide-native             给技能 frontmatter 加 autoinvoke: false
  --check                   只校验，不写入
  --dry-run                 只打印将执行的动作
  --force                   覆盖已有插件与配置`);
    return;
  }

  const project = resolve(args.project);
  const skillsDir = resolve(args.skillsDir ?? join(project, 'skills'));
  const indexDir = resolve(args.indexDir ?? join(project, '.ctxforge', 'index'));
  const pluginTarget = join(project, '.opencode', 'plugins', args.name);
  const configPath = join(project, CONFIG_NAME);

  if (!existsSync(project)) throw new Error(`项目目录不存在：${project}`);
  const skills = listSkills(skillsDir);
  if (skills.length === 0) throw new Error(`技能目录里没有找到含 SKILL.md 的子目录：${skillsDir}`);

  console.log(`[install] 项目：${project}`);
  console.log(`[install] 技能：${skills.length} 个（${skillsDir}）`);
  console.log(`[install] 索引：${indexDir}`);

  if (args.check) {
    const problems = [];
    let index = readIndex(indexDir);
    problems.push(...validateIndex(index, args.embeddingDims));
    if (!existsSync(pluginTarget)) problems.push(`插件未安装：${pluginTarget}`);
    if (!existsSync(configPath)) problems.push(`配置不存在：${configPath}`);
    if (problems.length > 0) {
      for (const problem of problems) console.error(`  ✗ ${problem}`);
      process.exitCode = 1;
      return;
    }
    console.log(`  ✓ 插件、配置与索引均有效（${index.entries} 条，${index.dim} 维）`);
    return;
  }

  let index = readIndex(indexDir);
  if (!index) {
    if (args.downloadIndex) {
      console.log('[install] 下载索引…');
      if (args.dryRun) console.log('  （dry-run 跳过下载）');
      else {
        await downloadIndex(args.downloadIndex, indexDir, args.indexSha256);
        index = readIndex(indexDir);
      }
    } else if (args.buildIndex) {
      console.log('[install] 构建索引…');
      if (args.dryRun) console.log('  （dry-run 跳过构建）');
      else {
        buildIndex({ ...args, skillsDir, indexDir });
        index = readIndex(indexDir);
      }
    } else {
      throw new Error(`索引不存在或缺少文件：${indexDir}\n请加 --build-index，或用 --download-index <url> 指定索引包。`);
    }
  }
  if (index) {
    const problems = validateIndex(index, args.embeddingDims);
    if (problems.length > 0) throw new Error(`索引无效：${problems.join('；')}`);
    console.log(`[install] 索引有效：${index.entries} 条，${index.dim} 维，模式 ${index.mode || 'unknown'}`);
  }

  const plugin = ensurePlugin(pluginTarget, resolve(args.pluginSource), args);
  console.log(`[install] 插件：${plugin.action} → ${pluginTarget}`);

  if (existsSync(configPath) && !args.force) {
    console.log(`[install] 配置已存在，保留：${configPath}（用 --force 覆盖）`);
  } else {
    const config = {
      skillsDir,
      indexDir,
      minScore: args.minScore,
      embedding: {
        baseUrl: args.embeddingUrl,
        model: args.embeddingModel,
        dimensions: args.embeddingDims,
      },
    };
    if (args.dryRun) {
      console.log(`[install] 将写入配置：${configPath}`);
    } else {
      writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
      console.log(`[install] 配置已写入：${configPath}`);
    }
  }

  if (args.hideNative) {
    const result = hideNativeSkills(skillsDir, { dryRun: args.dryRun });
    console.log(`[install] 隐藏原生列表：修改 ${result.changed.length} 个，跳过 ${result.skipped.length} 个`);
  }

  console.log('');
  console.log('下一步：');
  console.log('  1. 启动 embedding 服务（或使用远程 OpenAI 兼容接口）');
  console.log('  2. 重启 OpenCode（或新开一个会话）');
  console.log('  3. 发一条涉及本环境流程/内部系统的请求，确认出现 skills 工具调用');
  console.log(`  4. 只校验：node scripts/install.mjs --project ${project} --skills-dir ${skillsDir} --check`);
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`[install] 失败：${error?.message ?? error}`);
    process.exitCode = 1;
  });
}
