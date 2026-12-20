#!/usr/bin/env node
// 工具调用触发准确率评测器。
// 用法：
//   node eval/run-eval.mjs --variant v1-desc-only [--model opencode-go/deepseek-v4.1-flash-fast]
//   [--cases data/eval-cases.jsonl] [--timeout 120000] [--limit N]
import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildRetriever } from '../plugin/retrieval.js';
import { resolveEmbeddingConfig } from '../scripts/lib/opencode.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MODEL = 'opencode-go/deepseek-v4.1-flash-fast';
const GOAL = 0.8;

function parseArgs(argv) {
  const args = {
    variant: 'v1-desc-only',
    model: DEFAULT_MODEL,
    cases: 'data/eval-cases.jsonl',
    timeout: 120000,
    limit: 0,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--variant') args.variant = value, i += 1;
    else if (key === '--model') args.model = value, i += 1;
    else if (key === '--cases') args.cases = value, i += 1;
    else if (key === '--timeout') args.timeout = Number(value), i += 1;
    else if (key === '--limit') args.limit = Number(value), i += 1;
  }
  return args;
}

function isExecutable(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function resolveOpencodeCli() {
  if (process.env.OPENCODE_CLI && isExecutable(process.env.OPENCODE_CLI)) return process.env.OPENCODE_CLI;
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if (!dir) continue;
    const candidate = join(dir, 'opencode');
    if (isExecutable(candidate)) return candidate;
  }
  const cliRoot = join(homedir(), 'Library', 'Application Support', 'rune-opencode.stable', 'cli');
  if (existsSync(cliRoot)) {
    const versions = readdirSync(cliRoot).sort().reverse();
    for (const version of versions) {
      const candidate = join(cliRoot, version, 'opencode-cli');
      if (isExecutable(candidate)) return candidate;
    }
  }
  const fallback = join(homedir(), 'Library', 'Application Support', 'rune-opencode.stable', 'cli');
  throw new Error(
    `找不到 OpenCode CLI；请通过 OPENCODE_CLI 环境变量指定，或确认 ${fallback} 下存在 opencode-cli`,
  );
}

function readJsonLines(file) {
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split('\n').filter((line) => line.trim());
  const out = [];
  for (const line of lines) {
    try {
      out.push(JSON.parse(line));
    } catch {
      // 忽略半截/损坏行
    }
  }
  return out;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function prepareRunDir(variant) {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const runDir = join(tmpdir(), 'opencode', 'skill-trigger-eval', `${variant.id}-${stamp}-${process.pid}`);
  rmSync(runDir, { recursive: true, force: true });
  mkdirSync(join(runDir, '.opencode', 'plugins', 'skill-trigger'), { recursive: true });
  mkdirSync(join(runDir, '.skill-eval'), { recursive: true });
  cpSync(join(ROOT, 'plugin'), join(runDir, '.opencode', 'plugins', 'skill-trigger'), { recursive: true });
  cpSync(
    join(ROOT, 'data', 'skills.catalog.json'),
    join(runDir, '.skill-eval', 'catalog.json'),
  );
  writeFileSync(join(runDir, '.skill-eval', 'variant.json'), `${JSON.stringify(variant, null, 2)}\n`);
  if (variant.retrieval?.backend === 'vector') {
    const indexSrc = join(ROOT, 'data', 'index');
    const indexDst = join(runDir, '.skill-eval', 'index');
    mkdirSync(indexDst, { recursive: true });
    for (const name of ['meta.json', 'vectors.f32']) {
      const src = join(indexSrc, name);
      if (!existsSync(src)) throw new Error(`向量索引缺失: ${src}`);
      cpSync(src, join(indexDst, name));
    }
    // 仅写入本次评测的隔离运行目录（0600 权限），不进入仓库；正常结束或被清理时删除。
    const ec = resolveEmbeddingConfig();
    const embeddingFile = join(runDir, '.skill-eval', 'embedding.json');
    writeFileSync(
      embeddingFile,
      `${JSON.stringify({ baseUrl: ec.baseUrl, model: ec.model, dimensions: ec.dimensions, apiKey: ec.apiKey })}\n`,
      { mode: 0o600 },
    );
    process.once('exit', () => {
      try {
        rmSync(embeddingFile, { force: true });
      } catch {
        // 忽略退出时清理失败
      }
    });
  }
  return runDir;
}

function runProcess(bin, args, { cwd, timeoutMs }) {
  return new Promise((resolvePromise) => {
    const started = Date.now();
    const child = spawn(bin, args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // 忽略
      }
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolvePromise({ stdout, stderr, code: -1, timedOut, error: String(error?.message ?? error), durationMs: Date.now() - started });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolvePromise({
        stdout,
        stderr,
        code: code ?? -1,
        signal: signal ?? null,
        timedOut,
        error: null,
        durationMs: Date.now() - started,
      });
    });
  });
}

function parseOpencodeOutput(stdout) {
  const events = [];
  let parseErrors = 0;
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      parseErrors += 1;
    }
  }
  let sessionID = null;
  const toolEvents = [];
  const texts = [];
  let tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
  let cost = 0;
  for (const event of events) {
    if (!sessionID && event.sessionID) sessionID = event.sessionID;
    const part = event.part ?? {};
    if (event.type === 'tool_use') {
      toolEvents.push({ tool: part.tool ?? null, input: part.state?.input ?? null, status: part.state?.status ?? null });
    } else if (event.type === 'text') {
      if (typeof part.text === 'string') texts.push(part.text);
    } else if (event.type === 'step_finish') {
      const t = part.tokens ?? {};
      tokens.input += Number(t.input ?? 0);
      tokens.output += Number(t.output ?? 0);
      tokens.reasoning += Number(t.reasoning ?? 0);
      tokens.cacheRead += Number(t.cache?.read ?? 0);
      tokens.cacheWrite += Number(t.cache?.write ?? 0);
      cost += Number(part.cost ?? 0);
    }
  }
  return { events, parseErrors, sessionID, toolEvents, text: texts.join('\n'), tokens, cost };
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function average(values) {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function round(value, digits = 3) {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function computeSummary(cases, variant, model, cliVersion, runDir, casesFile) {
  const total = cases.length;
  const tp = cases.filter((c) => c.expect === 'call' && c.actualCalled).length;
  const fn = cases.filter((c) => c.expect === 'call' && !c.actualCalled).length;
  const tn = cases.filter((c) => c.expect === 'no_call' && !c.actualCalled).length;
  const fp = cases.filter((c) => c.expect === 'no_call' && c.actualCalled).length;
  const accuracy = total > 0 ? (tp + tn) / total : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : null;
  const specificity = tn + fp > 0 ? tn / (tn + fp) : null;
  const precision = tp + fp > 0 ? tp / (tp + fp) : null;
  const f1 = precision !== null && recall !== null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : null;

  const byCategory = {};
  for (const item of cases) {
    const key = `${item.expect}:${item.category}`;
    if (!byCategory[key]) {
      byCategory[key] = { expect: item.expect, category: item.category, total: 0, correct: 0 };
    }
    byCategory[key].total += 1;
    if (item.correct) byCategory[key].correct += 1;
  }
  for (const entry of Object.values(byCategory)) entry.accuracy = round(entry.correct / entry.total, 3);

  const called = cases.filter((c) => c.actualCalled);
  const modeCounts = {};
  let totalToolCalls = 0;
  let loadedInCalledPositives = 0;
  let calledPositives = 0;
  let noQueryErrors = 0;
  for (const item of cases) {
    if (item.expect === 'call' && item.actualCalled) calledPositives += 1;
    let loadedHere = false;
    for (const call of item.pluginCalls ?? []) {
      totalToolCalls += 1;
      modeCounts[call.mode] = (modeCounts[call.mode] ?? 0) + 1;
      if (call.mode === 'load' && call.found) loadedHere = true;
      if (call.error === 'empty_query') noQueryErrors += 1;
    }
    if (loadedHere) loadedInCalledPositives += 1;
  }

  const durations = cases.map((c) => c.durationMs ?? 0);
  const tokens = cases.reduce(
    (acc, item) => {
      const t = item.tokens ?? {};
      acc.input += t.input ?? 0;
      acc.output += t.output ?? 0;
      acc.reasoning += t.reasoning ?? 0;
      acc.cacheRead += t.cacheRead ?? 0;
      acc.cacheWrite += t.cacheWrite ?? 0;
      acc.cost += item.cost ?? 0;
      return acc;
    },
    { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
  );

  const errors = cases
    .filter((c) => c.timedOut || c.exitCode !== 0 || c.parseErrors > 0)
    .map((c) => ({ id: c.id, timedOut: Boolean(c.timedOut), exitCode: c.exitCode, parseErrors: c.parseErrors ?? 0 }));

  return {
    generatedAt: new Date().toISOString(),
    variant: { id: variant.id, label: variant.label ?? variant.id, notes: variant.notes ?? '', systemPolicy: variant.systemPolicy ?? null },
    model,
    opencodeVersion: cliVersion,
    casesFile,
    runDir,
    metrics: {
      total,
      tp,
      fn,
      tn,
      fp,
      accuracy: round(accuracy, 4),
      recall: round(recall, 4),
      specificity: round(specificity, 4),
      precision: round(precision, 4),
      f1: round(f1, 4),
      goalThreshold: GOAL,
      goalMet: accuracy >= GOAL,
    },
    byCategory,
    callBehavior: {
      calledSessions: called.length,
      totalToolCalls,
      averageCallsPerCalledSession: called.length > 0 ? round(totalToolCalls / called.length, 2) : 0,
      modeCounts,
      calledPositives,
      loadedInCalledPositives,
      searchToLoadRate: calledPositives > 0 ? round(loadedInCalledPositives / calledPositives, 3) : null,
      noQueryErrors,
    },
    performance: {
      totalDurationMs: durations.reduce((sum, d) => sum + d, 0),
      averageDurationMs: round(average(durations), 0),
      medianDurationMs: round(median(durations), 0),
      maxDurationMs: Math.max(...durations, 0),
      tokens,
      errors,
    },
  };
}

function evaluateOfflineRetrieval(cases) {
  const catalog = readJson(join(ROOT, 'data', 'skills.catalog.json'));
  const retriever = buildRetriever(catalog.skills);
  const positives = cases.filter((c) => c.expect === 'call');
  const rows = [];
  for (const item of positives) {
    const hits = retriever.search(item.prompt, { limit: 5 });
    const expected = item.expectedSkillIds ?? [];
    const hitIds = hits.map((hit) => hit.id);
    const matched = expected.filter((id) => hitIds.includes(id));
    rows.push({
      id: item.id,
      expected,
      top5: hitIds.slice(0, 3),
      match: matched.length > 0,
      rank: expected.length > 0 ? Math.min(...expected.map((id) => { const idx = hitIds.indexOf(id); return idx === -1 ? Infinity : idx + 1; })) : null,
    });
  }
  const hitCount = rows.filter((row) => row.match).length;
  return {
    metric: 'offline retrieval recall@5（用评估提示原文直接检索，BM25 + 离线哈希向量）',
    total: positives.length,
    hits: hitCount,
    recallAt5: positives.length > 0 ? round(hitCount / positives.length, 4) : null,
    rows,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const variantPath = join(ROOT, 'variants', `${args.variant}.json`);
  if (!existsSync(variantPath)) throw new Error(`找不到变体配置: ${variantPath}`);
  const variant = readJson(variantPath);
  const casesPath = resolve(ROOT, args.cases);
  let rawCases = readFileSync(casesPath, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
  if (args.limit > 0) rawCases = rawCases.slice(0, args.limit);

  const ocBin = resolveOpencodeCli();
  const versionResult = await runProcess(ocBin, ['--version'], { cwd: ROOT, timeoutMs: 30000 });
  const cliVersion = versionResult.stdout.trim() || 'unknown';

  const runDir = prepareRunDir(variant);
  const toolLogPath = join(runDir, '.skill-eval', 'tool-calls.jsonl');
  const contextLogPath = join(runDir, '.skill-eval', 'context.jsonl');
  const outDir = join(ROOT, 'results', variant.id);
  mkdirSync(outDir, { recursive: true });
  const rawOutPath = join(outDir, 'cases.jsonl');
  const logLines = [];

  const log = (line) => {
    console.log(line);
    logLines.push(line);
  };
  log(`[eval] variant=${variant.id} model=${args.model} opencode=${cliVersion}`);
  log(`[eval] cases=${rawCases.length} runDir=${runDir}`);
  log(`[eval] cli=${ocBin}`);

  writeFileSync(rawOutPath, '');
  const results = [];
  let processed = 0;

  for (const item of rawCases) {
    processed += 1;
    const beforeCount = readJsonLines(toolLogPath).length;
    const result = await runProcess(
      ocBin,
      ['run', '--format', 'json', '--archived', '-m', args.model, item.prompt],
      { cwd: runDir, timeoutMs: args.timeout },
    );
    const parsed = parseOpencodeOutput(result.stdout);
    const allToolLogs = readJsonLines(toolLogPath);
    let newLogs = allToolLogs.slice(beforeCount);
    if (parsed.sessionID) {
      newLogs = newLogs.filter((entry) => !entry.sessionID || entry.sessionID === parsed.sessionID);
    }
    const pluginCalls = newLogs.map((entry) => ({
      at: entry.at ?? null,
      mode: entry.mode ?? null,
      query: entry.query ?? null,
      resultIds: Array.isArray(entry.resultIds) ? entry.resultIds.slice(0, 5) : [],
      resultCount: entry.resultCount ?? null,
      topScore: entry.topScore ?? null,
      skillId: entry.skillId ?? null,
      found: entry.found ?? null,
      tokens: entry.tokens ?? null,
      error: entry.error ?? null,
      unknownKeys: entry.unknownKeys ?? [],
      input: entry.input ?? null,
      backend: entry.backend ?? null,
      embeddingMs: entry.embeddingMs ?? null,
      similarityMs: entry.similarityMs ?? null,
      topComponents: entry.topComponents ?? null,
      matchedExample: entry.matchedExample ?? null,
      matchedBody: entry.matchedBody ?? null,
      belowFloor: entry.belowFloor ?? null,
    }));
    const directSkillsCalls = parsed.toolEvents.filter((event) => event.tool === variant.toolName);
    const actualCalled = pluginCalls.length > 0 || directSkillsCalls.length > 0;
    // 正常情况下插件日志与 wire 层 tool_use 事件数量一致；不一致时记录下来便于排查。
    const logMismatch = pluginCalls.length !== directSkillsCalls.length;
    const correct = item.expect === 'call' ? actualCalled : !actualCalled;
    const resultType = item.expect === 'call' ? (actualCalled ? 'TP' : 'FN') : (actualCalled ? 'FP' : 'TN');

    const record = {
      id: item.id,
      expect: item.expect,
      category: item.category,
      prompt: item.prompt,
      expectedSkillIds: item.expectedSkillIds ?? null,
      actualCalled,
      correct,
      resultType,
      sessionID: parsed.sessionID,
      pluginCalls,
      directToolEvents: directSkillsCalls.map((event) => ({ tool: event.tool, input: event.input, status: event.status })),
      otherToolNames: [...new Set(parsed.toolEvents.map((event) => event.tool).filter((name) => name && name !== variant.toolName))],
      logMismatch,
      timedOut: result.timedOut,
      exitCode: result.code,
      error: result.error,
      parseErrors: parsed.parseErrors,
      durationMs: result.durationMs,
      tokens: parsed.tokens,
      cost: parsed.cost,
      assistantText: parsed.text.slice(0, 6000),
      stderrTail: result.stderr.trim().slice(-500),
    };
    results.push(record);
    writeFileSync(rawOutPath, `${results.map((entry) => JSON.stringify(entry)).join('\n')}\n`);

    const callSummary = pluginCalls.length
      ? pluginCalls.map((call) => `${call.mode}${call.resultCount !== null && call.resultCount !== undefined ? `:${call.resultCount}` : ''}`).join(',')
      : '-';
    log(
      `[${processed}/${rawCases.length}] ${record.id} ${record.expect.padEnd(7)} → ${String(actualCalled).padEnd(5)} ${record.correct ? '✓' : '✗'} ${resultType} calls=${callSummary} ${(result.durationMs / 1000).toFixed(1)}s`,
    );
  }

  const summary = computeSummary(results, variant, args.model, cliVersion, runDir, args.cases);
  summary.retrieval = evaluateOfflineRetrieval(results);
  const contextLogs = readJsonLines(contextLogPath);
  summary.contextDiagnostics = {
    sessionsLogged: contextLogs.length,
    allHaveSkillsTool: contextLogs.length > 0 && contextLogs.every((entry) => entry.hasSkillsTool),
    systemPolicyInjected: variant.systemPolicy
      ? contextLogs.length > 0 && contextLogs.every((entry) => entry.systemPolicyInjected === true)
      : null,
    availableSkillsEntries: contextLogs.length > 0 ? [...new Set(contextLogs.map((entry) => entry.availableSkillsEntries))] : [],
    availableSkillIds: [...new Set(contextLogs.flatMap((entry) => entry.availableSkillIds ?? []))],
    toolDescriptionLengths: [...new Set(contextLogs.map((entry) => entry.toolDescriptionLength))],
    toolCounts: [...new Set(contextLogs.map((entry) => entry.toolCount))],
    missingDerivedQuerySessions: contextLogs.filter((entry) => !entry.lastUserText).length,
  };
  writeFileSync(join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(join(outDir, 'eval.log'), `${logLines.join('\n')}\n`);
  cpSync(toolLogPath, join(outDir, 'tool-calls.jsonl'));
  if (existsSync(contextLogPath)) cpSync(contextLogPath, join(outDir, 'context.jsonl'));
  // 清理临时运行目录里的 embedding 凭证文件
  rmSync(join(runDir, '.skill-eval', 'embedding.json'), { force: true });

  log('');
  log(`[eval] done: accuracy=${summary.metrics.accuracy} (${summary.metrics.tp + summary.metrics.tn}/${summary.metrics.total}) goal>=${GOAL} met=${summary.metrics.goalMet}`);
  log(`[eval] recall(should-call)=${summary.metrics.recall} specificity(no-call)=${summary.metrics.specificity} precision=${summary.metrics.precision}`);
  log(`[eval] TP=${summary.metrics.tp} FN=${summary.metrics.fn} TN=${summary.metrics.tn} FP=${summary.metrics.fp}`);
  log(`[eval] summary: ${join(outDir, 'summary.json')}`);
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((error) => {
    console.error(`[eval] 失败: ${error?.stack ?? error}`);
    process.exitCode = 1;
  });
}
