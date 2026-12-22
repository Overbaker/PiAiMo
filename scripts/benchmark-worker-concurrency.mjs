#!/usr/bin/env node
// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Worker concurrency benchmark (openspec/changes/aimo-continuation-integrity, design D7, tasks 6.2-6.4).
//
// Offline only: reads a copy of an AiMo cloud SQLite database read-only and never contacts a service.
//
//   node scripts/benchmark-worker-concurrency.mjs analyze --db <aimo.sqlite> \
//     --pair "mic-plan:4=<runId>,6=<runId>" --pair "layout:4=<runId>,6=<runId>" \
//     --out openspec/changes/aimo-continuation-integrity/BENCHMARK.md [--transcripts <dir>] [--json]
//   node scripts/benchmark-worker-concurrency.mjs plan
//
// Decision rule (D7 / 6.4): keep perRun 6 only if at least two matched end-to-end comparisons show equal or
// shorter completion time with no additional failed run; any slower pair or any additional failed run
// reverts to 4. Fewer than two qualifying pairs is insufficient evidence and also reverts to 4.
//
// Per run it reports: wall clock accepted -> first `run.finished` event, outcome, parent model turns, worker
// count, max concurrently running workers (overlap of worker_task startedAt/finishedAt), summed worker time,
// parent tokens (run.metrics.tokens), worker tokens (worker_task.usage), prefix breaks (retained request
// fingerprints with firstChangedIndex), compactions (only with --transcripts), invalid tool calls.
// Prompts, tool arguments and transcript bodies are never printed; intent text is compared by hash only.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SECTION_START = '<!-- worker-concurrency-benchmark:start -->';
export const SECTION_END = '<!-- worker-concurrency-benchmark:end -->';
const TERMINAL_TASK_STATES = new Set(['succeeded', 'failed', 'cancelled', 'timed_out', 'interrupted']);

const num = value => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const time = value => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') { const parsed = Date.parse(value); return Number.isFinite(parsed) ? parsed : undefined; }
  return undefined;
};
const hash = value => value === undefined ? undefined : createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);
const parse = text => { try { return JSON.parse(text); } catch { return undefined; } };

/**
 * Maximum number of intervals open at the same instant. Intervals are half-open [start, end): a worker that
 * finishes at the same millisecond another starts does not overlap it. Intervals without a start are ignored;
 * an interval without an end stays open until `openEnd` (or forever when that is unknown).
 */
export function maxConcurrency(intervals, openEnd) {
  const points = [];
  for (const { start, end } of intervals) {
    if (start === undefined) continue;
    const stop = end ?? openEnd ?? Number.POSITIVE_INFINITY;
    if (stop <= start) continue;
    points.push([start, 1], [stop, -1]);
  }
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let open = 0, peak = 0;
  for (const [, delta] of points) { open += delta; peak = Math.max(peak, open); }
  return peak;
}

/** Mirrors `requestCoverage()` in apps/cloud/src/workflow-metrics.ts: breaks are evidence, absence is only proof with complete coverage. */
export function prefixBreaks(metrics) {
  const stored = metrics?.requestCoverage?.prefixBreaks;
  const requests = Array.isArray(metrics?.requests) ? metrics.requests : undefined;
  const breaks = (requests ?? []).filter(request => num(request?.firstChangedIndex) !== undefined);
  if (num(stored) !== undefined) return { count: stored, firstIndex: breaks[0]?.firstChangedIndex };
  if (breaks.length) return { count: breaks.length, firstIndex: breaks[0].firstChangedIndex };
  const coverage = metrics?.requestCoverage;
  const expected = num(coverage?.expected) ?? num(metrics?.modelTurns);
  const observed = num(coverage?.observed) ?? requests?.length;
  const complete = expected !== undefined && expected > 0 && observed !== undefined && observed >= expected && (requests?.length ?? 0) >= expected
    && !(coverage?.dropped > 0) && !(coverage?.unsupported > 0) && !(coverage?.failed > 0);
  return { count: complete ? 0 : undefined };
}

/** Counts transcript entries of type `compaction` inside [from, to]; undefined when the transcript is not available. */
export function countCompactions(transcriptPath, from, to) {
  if (!transcriptPath || !existsSync(transcriptPath) || from === undefined) return undefined;
  let count = 0;
  for (const line of readFileSync(transcriptPath, 'utf8').split('\n')) {
    if (!line.includes('"compaction"')) continue;
    const entry = parse(line);
    if (entry?.type !== 'compaction') continue;
    const at = time(entry.timestamp);
    if (at !== undefined && at >= from && (to === undefined || at <= to)) count++;
  }
  return count;
}

export function openDatabase(path) { return new DatabaseSync(resolve(path), { readOnly: true }); }

function record(db, bucket, id) {
  const row = db.prepare('SELECT data FROM records WHERE bucket=? AND id=?').get(bucket, id);
  return row ? parse(row.data) : undefined;
}

/** Everything the benchmark needs about one run; unknown values stay undefined. */
export function analyzeRun(db, runId, { transcripts } = {}) {
  const stored = record(db, 'run', runId);
  if (!stored?.run) return { runId, missing: true };
  const { run, metrics = {}, projectId } = stored;
  const acceptedAt = time(run.acceptedAt);
  const finishedEvent = db.prepare("SELECT data FROM events WHERE conversation_id=? AND json_extract(data,'$.runId')=? AND json_extract(data,'$.type')='run.finished' ORDER BY sequence LIMIT 1")
    .get(run.conversationId ?? '', runId);
  const finishedAt = run.phase === 'terminal' && finishedEvent ? time(parse(finishedEvent.data)?.occurredAt) : undefined;
  const durationMs = acceptedAt !== undefined && finishedAt !== undefined ? finishedAt - acceptedAt : undefined;
  const outcome = run.phase === 'terminal' ? (run.outcome ?? 'unknown') : (run.phase ?? 'unknown');

  const tasks = db.prepare("SELECT data FROM records WHERE bucket='worker_task' AND json_extract(data,'$.scope.runId')=? ORDER BY rowid").all(runId)
    .map(row => parse(row.data)).filter(Boolean);
  const intervals = tasks.map(task => ({ start: num(task.startedAt), end: num(task.finishedAt) }));
  let workerMs = 0, workerTimeKnown = true;
  for (const [index, { start, end }] of intervals.entries()) {
    if (start === undefined) continue;
    if (end === undefined || !TERMINAL_TASK_STATES.has(tasks[index].state)) { workerTimeKnown = false; continue; }
    workerMs += end - start;
  }
  const usage = tasks.reduce((sum, task) => {
    for (const key of ['input', 'cacheRead', 'output']) {
      const value = num(task.usage?.[key]);
      if (value === undefined) sum[key + 'Known'] = false; else sum[key] += value;
    }
    return sum;
  }, { input: 0, cacheRead: 0, output: 0, inputKnown: true, cacheReadKnown: true, outputKnown: true });

  const conversation = run.conversationId ? record(db, 'conversation', run.conversationId) : undefined;
  const transcript = transcripts && run.conversationId
    ? join(transcripts, conversation?.transcriptPath ? basename(conversation.transcriptPath) : run.conversationId + '.jsonl') : undefined;
  const policy = record(db, 'worker_policy_snapshot', runId);
  const lastSnapshot = Array.isArray(policy?.snapshots) ? policy.snapshots.at(-1) : undefined;
  const tokens = metrics.tokens;
  const breaks = prefixBreaks(metrics);
  return {
    runId, projectId, conversationId: run.conversationId, acceptedAt: run.acceptedAt,
    finishedAt: finishedAt === undefined ? undefined : new Date(finishedAt).toISOString(),
    durationMs, outcome, failed: run.phase === 'terminal' ? run.outcome !== 'succeeded' : undefined,
    modelTurns: num(metrics.modelTurns), invalidToolCalls: num(metrics.invalidToolCalls),
    inputWaitMs: num(metrics.timings?.inputWait?.totalMs),
    tokens: { input: num(tokens?.input), cacheRead: num(tokens?.cacheRead), output: num(tokens?.output) },
    workerCount: tasks.length,
    workerFailed: tasks.filter(task => TERMINAL_TASK_STATES.has(task.state) && task.state !== 'succeeded').length,
    maxConcurrentWorkers: tasks.length ? maxConcurrency(intervals, finishedAt) : 0,
    workerTimeMs: workerTimeKnown ? workerMs : undefined,
    workerTokens: { input: usage.inputKnown ? usage.input : undefined, cacheRead: usage.cacheReadKnown ? usage.cacheRead : undefined, output: usage.outputKnown ? usage.output : undefined },
    prefixBreaks: breaks.count, firstPrefixBreakIndex: breaks.firstIndex,
    compactions: transcript ? countCompactions(transcript, acceptedAt, finishedAt) : undefined,
    // Matching keys: compared, never printed.
    match: {
      intent: hash(run.frozenInput?.intent), workerConfig: hash(run.frozenInput?.workerConfig ?? null),
      models: run.models ? hash([...run.models].map(m => m.provider + '/' + m.model).sort()) : undefined,
      policyDigest: lastSnapshot?.policyDigest, previousRunId: run.frozenInput?.previousRunId ?? null,
    },
  };
}

/** Why two runs are not a matched pair. Unknown values never count as a mismatch. */
export function pairIssues(four, six) {
  const issues = [];
  if (four.missing) issues.push('perRun=4 run not found');
  if (six.missing) issues.push('perRun=6 run not found');
  if (four.missing || six.missing) return issues;
  if (four.runId === six.runId) issues.push('same run on both sides');
  const differs = (a, b) => a !== undefined && b !== undefined && a !== b;
  if (differs(four.projectId, six.projectId)) issues.push('different project');
  if (differs(four.match.intent, six.match.intent)) issues.push('different prompt text');
  if (differs(four.match.models, six.match.models)) issues.push('different parent models');
  if (differs(four.match.workerConfig, six.match.workerConfig)) issues.push('different per-run worker selection');
  if (differs(four.match.policyDigest, six.match.policyDigest)) issues.push('different worker model policy');
  if (four.match.previousRunId || six.match.previousRunId) issues.push('continuation run (previousRunId set); start each run in a fresh conversation');
  if (four.maxConcurrentWorkers > 4) issues.push(`perRun=4 run had ${four.maxConcurrentWorkers} concurrent workers; label or configuration is wrong`);
  if (six.maxConcurrentWorkers > 6) issues.push(`perRun=6 run had ${six.maxConcurrentWorkers} concurrent workers; label or configuration is wrong`);
  return issues;
}

/**
 * D7 / task 6.4. A pair supports 6 when it is matched, both runs succeeded with a known duration, and the
 * perRun=6 run took no longer. A pair where 6 failed and 4 did not, or where 6 was slower, reverts.
 */
export function decide(pairs) {
  const rows = pairs.map(pair => {
    const { four, six } = pair;
    const issues = pair.issues ?? pairIssues(four, six);
    const matched = issues.length === 0;
    const extraFailure = six.failed === true && four.failed !== true;
    const comparable = matched && four.failed === false && six.failed === false && four.durationMs !== undefined && six.durationMs !== undefined;
    const deltaMs = comparable ? six.durationMs - four.durationMs : undefined;
    const verdict = extraFailure ? 'additional failed run with 6' : !matched ? 'not matched' : !comparable ? 'not comparable (unknown or failed)' : deltaMs > 0 ? 'slower with 6' : 'equal or faster with 6';
    return { name: pair.name, four, six, issues, matched, comparable, extraFailure, deltaMs, verdict };
  });
  const supporting = rows.filter(row => row.comparable && row.deltaMs <= 0 && !row.extraFailure);
  const reasons = [];
  for (const row of rows) {
    if (row.extraFailure) reasons.push(`${row.name}: the perRun=6 run failed and the perRun=4 run did not`);
    if (row.comparable && row.deltaMs > 0) reasons.push(`${row.name}: perRun=6 was ${formatMs(row.deltaMs)} slower`);
  }
  if (!reasons.length && supporting.length < 2) reasons.push(`only ${supporting.length} matched pair(s) show equal or shorter time; at least 2 are required`);
  const keep = reasons.length === 0;
  return { perRun: keep ? 6 : 4, keep, supporting: supporting.length, reasons, rows };
}

export function formatMs(ms) {
  if (ms === undefined) return 'unknown';
  const sign = ms < 0 ? '-' : '', abs = Math.abs(ms), s = Math.round(abs / 1000);
  return sign + (s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${(abs / 1000).toFixed(1)}s`);
}
const cell = value => value === undefined || value === null ? 'unknown' : String(value);
const tokens = t => [t?.input, t?.cacheRead, t?.output].map(cell).join(' / ');

export function renderMarkdown(decision, { generatedAt = new Date().toISOString(), source = 'unknown', transcripts = false } = {}) {
  const lines = [SECTION_START, '## Worker concurrency: perRun 4 vs 6', '',
    `Generated ${generatedAt} by \`scripts/benchmark-worker-concurrency.mjs\` from \`${source}\` (read-only). \`unknown\` means the record does not carry the value.`, '',
    '### Runs', '',
    '| Pair | perRun | Run | Outcome | Wall clock | Input wait | Model turns | Workers | Max concurrent | Worker time | Parent tokens in / cached / out | Worker tokens in / cached / out | Prefix breaks | Compactions | Invalid tool calls |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'];
  for (const row of decision.rows) for (const [perRun, run] of [[4, row.four], [6, row.six]]) {
    if (run.missing) { lines.push(`| ${row.name} | ${perRun} | \`${run.runId}\` | not found | | | | | | | | | | | |`); continue; }
    const breaks = run.prefixBreaks === undefined ? 'unknown' : run.prefixBreaks + (run.firstPrefixBreakIndex !== undefined ? ` (first @${run.firstPrefixBreakIndex})` : '');
    lines.push(`| ${row.name} | ${perRun} | \`${run.runId}\` | ${run.outcome} | ${formatMs(run.durationMs)} | ${formatMs(run.inputWaitMs)} | ${cell(run.modelTurns)} | ${run.workerCount} (${run.workerFailed} not succeeded) | ${run.maxConcurrentWorkers} | ${formatMs(run.workerTimeMs)} | ${tokens(run.tokens)} | ${tokens(run.workerTokens)} | ${breaks} | ${transcripts ? cell(run.compactions) : 'unknown (no --transcripts)'} | ${cell(run.invalidToolCalls)} |`);
  }
  lines.push('', '### Pairs', '', '| Pair | Matched | 6 minus 4 | Verdict | Issues |', '| --- | --- | --- | --- | --- |');
  for (const row of decision.rows) lines.push(`| ${row.name} | ${row.matched ? 'yes' : 'no'} | ${row.deltaMs === undefined ? 'n/a' : formatMs(row.deltaMs)} | ${row.verdict} | ${row.issues.join('; ') || ''} |`);
  lines.push('', '### Decision', '',
    'Rule (design D7, task 6.4): keep perRun 6 only if at least two matched end-to-end comparisons show equal or shorter completion time without an additional failed run; otherwise revert to 4.', '',
    `**perRun ${decision.perRun}** — ${decision.keep ? `keep 6: ${decision.supporting} matched pairs are equal or faster and no pair added a failed run.` : 'revert to 4: ' + decision.reasons.join('; ') + '.'}`,
    SECTION_END);
  return lines.join('\n') + '\n';
}

/** Replaces the marked section of an existing file, or appends it; other content is left untouched. */
export function writeSection(path, section) {
  const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const start = current.indexOf(SECTION_START), end = current.indexOf(SECTION_END);
  const next = start >= 0 && end > start
    ? current.slice(0, start) + section.trimEnd() + current.slice(end + SECTION_END.length)
    : current ? current.trimEnd() + '\n\n' + section : '# Benchmark\n\n' + section;
  writeFileSync(path, next.endsWith('\n') ? next : next + '\n');
}

/** `name:4=<runId>,6=<runId>` (either order). */
export function parsePair(text) {
  const colon = text.indexOf(':');
  if (colon < 1) throw new Error(`pair "${text}" must look like name:4=<runId>,6=<runId>`);
  const pair = { name: text.slice(0, colon) };
  for (const part of text.slice(colon + 1).split(',')) {
    const [key, value] = part.split('=').map(s => s?.trim());
    if (key === '4' || key === 'perRun=4') pair.four = value; else if (key === '6' || key === 'perRun=6') pair.six = value;
  }
  if (!pair.four || !pair.six) throw new Error(`pair "${text}" needs both 4=<runId> and 6=<runId>`);
  return pair;
}

export const PLAN = `Worker concurrency benchmark plan (design D7, tasks 6.2-6.4). Nothing here is executed by this script.

Preconditions
  - Task 5.7 (handoff integrity acceptance) has passed; 6.2 deploys the switch.
  - The cloud reads worker settings only from the JSON file named by AIMO_WORKER_CONFIG (apps/cloud/src/main.ts,
    readWorkerConfiguration in apps/cloud/src/subagents/config.ts); on the deployed service that is
    /etc/aimo/workers.json via EnvironmentFile=/etc/aimo/cloud.env (deploy/workbench/aimo-cloud.service.example).
  - perRun resolution (packages/agent-orchestrator/src/core/orchestrator.ts): default 4; 6 when the file has
    "handoffIntegrityAccepted": true; an explicit "limits.perRun" ALWAYS wins over both. The shipped
    an explicit "limits.perRun" overrides the flag (the live config had "perRun": 4 until task 6.2), so delete the "perRun" key from
    "limits" (keep concurrent 16 / perPrincipal 8 / perProvider 8 unchanged), otherwise the flag has no effect.

Arms (edit only this one field between arms; keep "revision", models, presets and every other field identical
so the worker policy digest stays the same)
  - perRun=4 arm: "handoffIntegrityAccepted" absent or false.
  - perRun=6 arm: "handoffIntegrityAccepted": true.
  After each edit: confirm no run is active (a restart marks live worker tasks interrupted/worker_restarted),
  then restart the cloud service (e.g. systemctl restart aimo-cloud) and wait until it is healthy.

Tasks (task 6.3): two task families, e.g. "mic-plan" (MIC floor-plan task) and "layout" (another layout task).
  For each family write the prompt once to a file and paste it byte-for-byte for every run.

Matched pairs, alternating order to cancel drift (ABBA)
  1. mic-plan, perRun=4   (config: flag off, restart)
  2. mic-plan, perRun=6   (config: flag on,  restart)
  3. layout,   perRun=6   (flag stays on)
  4. layout,   perRun=4   (config: flag off, restart)
  Optional extra pairs follow the same alternation; more pairs only strengthen the evidence.
  For every run:
  - same project, same connected host/devices and the same starting document state (reopen the same files);
  - a NEW conversation per run (no previousRunId), so the parent starts from the same context;
  - same parent model (AIMO_PI_MODEL / AIMO_PI_CONFIG_DIR unchanged) and the same per-run worker model
    selection in the UI (or none);
  - answer any input request immediately and identically (input wait is reported separately but is part of
    the wall clock);
  - do not cancel; let the run reach a terminal outcome. A failed run is data, not a reason to rerun.
  - record the runId (run list: node scripts/report-workflow.mjs <copy of aimo.sqlite>, newest acceptedAt).

Collect and decide (offline)
  1. Copy the database without touching the live file, e.g.
       sqlite3 /var/lib/aimo-cloud/aimo.sqlite ".backup '/path/to/aimo/bench/aimo.sqlite'"
     (optional, for compaction counts: copy /var/lib/aimo-cloud/transcripts/<conversationId>.jsonl of those runs).
  2. node scripts/benchmark-worker-concurrency.mjs analyze --db /path/to/aimo/bench/aimo.sqlite \\
       --pair "mic-plan:4=<run1>,6=<run2>" --pair "layout:4=<run4>,6=<run3>" \\
       [--transcripts /path/to/aimo/bench/transcripts] \\
       --out openspec/changes/aimo-continuation-integrity/BENCHMARK.md
  3. Task 6.4: if the decision is "perRun 4", set "handoffIntegrityAccepted" back to false (or pin
     "limits.perRun": 4), restart, and keep BENCHMARK.md as the evidence. If it is "perRun 6", leave the flag on.
`;

const USAGE = `Usage:
  node scripts/benchmark-worker-concurrency.mjs analyze --db <aimo.sqlite> --pair "name:4=<runId>,6=<runId>" [--pair ...]
       [--pairs-file pairs.json] [--out BENCHMARK.md] [--transcripts <dir>] [--json]
  node scripts/benchmark-worker-concurrency.mjs plan
pairs.json: [{ "name": "mic-plan", "perRun4": "<runId>", "perRun6": "<runId>" }]
`;

export function main(argv = process.argv.slice(2), out = process.stdout) {
  const [mode, ...rest] = argv;
  if (mode === 'plan') { out.write(PLAN); return 0; }
  if (mode !== 'analyze') { out.write(USAGE); return mode === '--help' || mode === '-h' ? 0 : 64; }
  const options = { pairs: [] };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i], value = () => { if (rest[i + 1] === undefined) throw new Error(flag + ' needs a value'); return rest[++i]; };
    if (flag === '--db') options.db = value();
    else if (flag === '--pair') options.pairs.push(parsePair(value()));
    else if (flag === '--pairs-file') for (const p of JSON.parse(readFileSync(value(), 'utf8'))) options.pairs.push({ name: p.name, four: p.perRun4, six: p.perRun6 });
    else if (flag === '--out') options.out = value();
    else if (flag === '--transcripts') options.transcripts = value();
    else if (flag === '--json') options.json = true;
    else throw new Error('unknown argument ' + flag);
  }
  if (!options.db || !options.pairs.length) { out.write(USAGE); return 64; }
  const db = openDatabase(options.db);
  let decision;
  try {
    decision = decide(options.pairs.map(pair => ({ name: pair.name, four: analyzeRun(db, pair.four, options), six: analyzeRun(db, pair.six, options) })));
  } finally { db.close(); }
  const markdown = renderMarkdown(decision, { source: basename(options.db), transcripts: !!options.transcripts });
  if (options.out) writeSection(options.out, markdown);
  if (options.json) out.write(JSON.stringify({ perRun: decision.perRun, keep: decision.keep, supporting: decision.supporting, reasons: decision.reasons,
    pairs: decision.rows.map(({ name, matched, comparable, deltaMs, verdict, issues, four, six }) => ({ name, matched, comparable, deltaMs, verdict, issues, four: { ...four, match: undefined }, six: { ...six, match: undefined } })) }, null, 2) + '\n');
  else out.write(markdown);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = main(); } catch (error) { process.stderr.write(String(error?.message ?? error) + '\n'); process.exitCode = 1; }
}
