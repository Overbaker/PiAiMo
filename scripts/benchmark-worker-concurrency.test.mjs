// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLAN, SECTION_END, SECTION_START, analyzeRun, decide, main, maxConcurrency, openDatabase, pairIssues, parsePair, prefixBreaks, renderMarkdown, writeSection } from './benchmark-worker-concurrency.mjs';

const T0 = Date.parse('2026-09-25T10:00:00.000Z');
const iso = ms => new Date(T0 + ms).toISOString();

/** Same schema as apps/cloud/src/store.ts creates. */
function fixture(build) {
  const dir = mkdtempSync(join(tmpdir(), 'bench-worker-'));
  const path = join(dir, 'aimo.sqlite');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE records (bucket TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(bucket,id)); CREATE TABLE events (conversation_id TEXT NOT NULL, sequence INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(conversation_id,sequence));');
  const put = (bucket, id, data) => db.prepare('INSERT INTO records VALUES(?,?,?)').run(bucket, id, JSON.stringify(data));
  const seq = new Map();
  const event = (conversationId, type, runId, atMs) => {
    const sequence = (seq.get(conversationId) ?? 0) + 1; seq.set(conversationId, sequence);
    db.prepare('INSERT INTO events VALUES(?,?,?)').run(conversationId, sequence, JSON.stringify({ schemaVersion: 'aimo/events/v1', eventId: 'e' + sequence, conversationId, sequence, type, occurredAt: iso(atMs), payload: {}, runId }));
  };
  /** A terminal run of `durationMs` with workers given as [startOffset, endOffset, state?]. */
  const run = (runId, { durationMs, outcome = 'succeeded', workers = [], metrics, intent = 'Plan the MIC floor', phase = 'terminal', projectId = 'p1' } = {}) => {
    const conversationId = 'c-' + runId;
    put('run', runId, {
      projectId, principalId: 'u1', modelState: 'stopped',
      run: { runId, conversationId, phase, outcome: phase === 'terminal' ? outcome : null, acceptedAt: iso(0), revision: 3, frozenInput: { clientRequestId: 'r-' + runId, intent }, models: [{ provider: 'openai-codex', model: 'gpt-6-sol' }], executionSummaries: [] },
      metrics: metrics ?? { modelTurns: 12, invalidToolCalls: 1, tokens: { input: 1000, output: 200, reasoning: 0, cacheRead: 800 }, timings: { inputWait: { count: 1, totalMs: 5000, maxMs: 5000 } } },
    });
    put('conversation', conversationId, { summary: { conversationId, projectId }, agentId: 'a', transcriptPath: '/var/lib/aimo-cloud/transcripts/' + conversationId + '.jsonl' });
    event(conversationId, 'run.accepted', runId, 0);
    workers.forEach(([start, end, state = 'succeeded'], index) => put('worker_task', runId + '-w' + index, {
      id: runId + '-w' + index, scope: { principalId: 'u1', projectId, conversationId, runId }, state, queuedAt: T0 + start - 10,
      ...(start !== undefined ? { startedAt: T0 + start } : {}), ...(end !== undefined ? { finishedAt: T0 + end } : {}),
      usage: { input: 100, output: 10, cacheRead: 50, cacheWrite: 0, cost: null },
    }));
    if (phase === 'terminal' && durationMs !== undefined) { event(conversationId, 'run.finished', runId, durationMs); event(conversationId, 'run.finished', runId, durationMs + 60_000); }
  };
  build({ put, event, run });
  db.close();
  return { dir, path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('maxConcurrency counts overlapping half-open intervals', () => {
  assert.equal(maxConcurrency([]), 0);
  assert.equal(maxConcurrency([{ start: 0, end: 10 }, { start: 10, end: 20 }]), 1, 'touching intervals do not overlap');
  assert.equal(maxConcurrency([{ start: 0, end: 10 }, { start: 5, end: 15 }, { start: 6, end: 7 }, { start: 14, end: 30 }]), 3);
  assert.equal(maxConcurrency([{ start: undefined, end: 5 }, { start: 0, end: 5 }]), 1, 'never-started tasks are ignored');
  assert.equal(maxConcurrency([{ start: 0 }, { start: 50, end: 60 }], 40), 1, 'open task ends at the run finish');
  assert.equal(maxConcurrency([{ start: 0 }, { start: 50, end: 60 }]), 2, 'open task with unknown finish stays open');
});

test('analyzeRun reads the actual record layout', () => {
  const db = fixture(({ run }) => run('r4', { durationMs: 600_000, workers: [[1000, 61_000], [2000, 30_000], [3000, 20_000, 'failed'], [70_000, 80_000], [undefined, undefined, 'cancelled']] }));
  try {
    const handle = openDatabase(db.path);
    try {
      const report = analyzeRun(handle, 'r4');
      assert.equal(report.durationMs, 600_000, 'first run.finished event, not a later re-save');
      assert.equal(report.outcome, 'succeeded');
      assert.equal(report.failed, false);
      assert.equal(report.modelTurns, 12);
      assert.equal(report.invalidToolCalls, 1);
      assert.deepEqual(report.tokens, { input: 1000, cacheRead: 800, output: 200 });
      assert.equal(report.inputWaitMs, 5000);
      assert.equal(report.workerCount, 5);
      assert.equal(report.workerFailed, 2);
      assert.equal(report.maxConcurrentWorkers, 3);
      assert.equal(report.workerTimeMs, 60_000 + 28_000 + 17_000 + 10_000);
      assert.deepEqual(report.workerTokens, { input: 500, cacheRead: 250, output: 50 });
      assert.equal(report.prefixBreaks, undefined, 'no request coverage: unknown, not zero');
      assert.equal(report.compactions, undefined);
      assert.ok(analyzeRun(handle, 'nope').missing);
    } finally { handle.close(); }
  } finally { db.cleanup(); }
});

test('missing fields stay unknown', () => {
  const db = fixture(({ run, put }) => {
    run('bare', { durationMs: undefined, metrics: {}, workers: [[0, undefined, 'running']] });
    put('run', 'legacy', { run: { runId: 'legacy', conversationId: 'c-legacy', phase: 'terminal', outcome: 'succeeded', acceptedAt: 'not a date' } });
  });
  try {
    const handle = openDatabase(db.path);
    try {
      const bare = analyzeRun(handle, 'bare');
      assert.equal(bare.durationMs, undefined, 'no run.finished event');
      assert.equal(bare.modelTurns, undefined);
      assert.equal(bare.invalidToolCalls, undefined);
      assert.deepEqual(bare.tokens, { input: undefined, cacheRead: undefined, output: undefined });
      assert.equal(bare.workerTimeMs, undefined, 'a running worker makes the sum unknown');
      const legacy = analyzeRun(handle, 'legacy');
      assert.equal(legacy.durationMs, undefined);
      assert.equal(legacy.workerCount, 0);
      assert.equal(legacy.maxConcurrentWorkers, 0);
      const markdown = renderMarkdown(decide([{ name: 'x', four: bare, six: legacy }]), { generatedAt: 'now', source: 'db' });
      assert.match(markdown, /\| x \| 4 \| `bare` \| succeeded \| unknown \| unknown \| unknown \| 1 \(0 not succeeded\) \|/);
      assert.match(markdown, /not comparable/);
    } finally { handle.close(); }
  } finally { db.cleanup(); }
});

test('prefix breaks mirror requestCoverage()', () => {
  assert.deepEqual(prefixBreaks({ modelTurns: 2, requests: [{ kind: 'request' }, { kind: 'request', firstChangedIndex: 7 }] }), { count: 1, firstIndex: 7 });
  assert.deepEqual(prefixBreaks({ modelTurns: 2, requestCoverage: { expected: 2, observed: 2, dropped: 0, unsupported: 0, failed: 0 }, requests: [{}, {}] }), { count: 0 });
  assert.deepEqual(prefixBreaks({ modelTurns: 3, requestCoverage: { expected: 3, observed: 2, dropped: 0, unsupported: 0, failed: 0 }, requests: [{}, {}] }), { count: undefined });
  assert.equal(prefixBreaks({ requestCoverage: { prefixBreaks: 4 } }).count, 4);
});

test('compactions are counted from the transcript inside the run window only', () => {
  const db = fixture(({ run }) => run('rc', { durationMs: 100_000 }));
  try {
    writeFileSync(join(db.dir, 'c-rc.jsonl'), [
      { type: 'session', id: 's' }, { type: 'compaction', id: 'a', timestamp: iso(-5000) }, { type: 'compaction', id: 'b', timestamp: iso(50_000) },
      { type: 'message', id: 'm', timestamp: iso(60_000), message: { content: 'compaction' } },
    ].map(entry => JSON.stringify(entry)).join('\n'));
    const handle = openDatabase(db.path);
    try { assert.equal(analyzeRun(handle, 'rc', { transcripts: db.dir }).compactions, 1); } finally { handle.close(); }
  } finally { db.cleanup(); }
});

const report = (runId, durationMs, extra = {}) => ({ runId, projectId: 'p', durationMs, outcome: 'succeeded', failed: false, maxConcurrentWorkers: 3, match: { intent: 'i', models: 'm', workerConfig: 'w', policyDigest: 'd', previousRunId: null }, ...extra });

test('decision: both pairs faster or equal keeps 6', () => {
  const decision = decide([{ name: 'mic', four: report('a', 600_000), six: report('b', 500_000) }, { name: 'layout', four: report('c', 400_000), six: report('d', 400_000) }]);
  assert.equal(decision.perRun, 6);
  assert.equal(decision.supporting, 2);
});

test('decision: one slower pair reverts to 4', () => {
  const decision = decide([{ name: 'mic', four: report('a', 600_000), six: report('b', 500_000) }, { name: 'layout', four: report('c', 400_000), six: report('d', 400_001) }, { name: 'extra', four: report('e', 400_000), six: report('f', 300_000) }]);
  assert.equal(decision.perRun, 4);
  assert.match(decision.reasons.join(), /layout: perRun=6 was 0\.0s slower/);
});

test('decision: an additional failed run with 6 reverts even when faster', () => {
  const decision = decide([{ name: 'mic', four: report('a', 600_000), six: report('b', 100_000, { outcome: 'failed', failed: true }) }, { name: 'layout', four: report('c', 400_000), six: report('d', 300_000) }, { name: 'extra', four: report('e', 400_000), six: report('f', 300_000) }]);
  assert.equal(decision.perRun, 4);
  assert.match(decision.reasons.join(), /mic: the perRun=6 run failed/);
  // A failure on both sides is not an additional failure, but the pair no longer supports 6.
  const both = decide([{ name: 'mic', four: report('a', 1, { outcome: 'failed', failed: true }), six: report('b', 1, { outcome: 'failed', failed: true }) }, { name: 'layout', four: report('c', 2), six: report('d', 1) }]);
  assert.equal(both.perRun, 4);
  assert.match(both.reasons.join(), /only 1 matched pair/);
});

test('decision: unknown durations and unmatched pairs never count as evidence', () => {
  const unknown = decide([{ name: 'mic', four: report('a', undefined), six: report('b', 1) }, { name: 'layout', four: report('c', 2), six: report('d', 1) }]);
  assert.equal(unknown.perRun, 4);
  assert.equal(unknown.supporting, 1);
  const unmatched = decide([{ name: 'mic', four: report('a', 2), six: report('b', 1, { match: { ...report().match, intent: 'other' } }) }, { name: 'layout', four: report('c', 2), six: report('d', 1) }]);
  assert.equal(unmatched.perRun, 4);
  assert.deepEqual(unmatched.rows[0].issues, ['different prompt text']);
  assert.match(pairIssues(report('a', 1, { maxConcurrentWorkers: 6 }), report('b', 1)).join(), /perRun=4 run had 6 concurrent workers/);
  assert.deepEqual(pairIssues(report('a', 1, { match: { intent: undefined } }), report('b', 1)), [], 'unknown keys are not a mismatch');
});

test('writeSection replaces only its own section', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-md-'));
  try {
    const path = join(dir, 'BENCHMARK.md');
    writeFileSync(path, '# Notes\n\nkeep me\n');
    writeSection(path, SECTION_START + '\nfirst\n' + SECTION_END + '\n');
    writeSection(path, SECTION_START + '\nsecond\n' + SECTION_END + '\n');
    const text = readFileSync(path, 'utf8');
    assert.match(text, /keep me/);
    assert.doesNotMatch(text, /first/);
    assert.equal(text.split(SECTION_START).length, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('analyze mode end to end on a fixture and plan mode prints steps', () => {
  const db = fixture(({ run }) => {
    run('m4', { durationMs: 900_000, workers: [[0, 100], [0, 100], [0, 100], [0, 100]] });
    run('m6', { durationMs: 700_000, workers: [[0, 100], [0, 100], [0, 100], [0, 100], [0, 100], [0, 100]] });
    run('l4', { durationMs: 500_000, intent: 'Layout', workers: [[0, 100]] });
    run('l6', { durationMs: 450_000, intent: 'Layout', workers: [[0, 100]] });
  });
  try {
    const out = join(db.dir, 'BENCHMARK.md');
    let written = '';
    assert.equal(main(['analyze', '--db', db.path, '--pair', 'mic:4=m4,6=m6', '--pair', 'layout:6=l6,4=l4', '--out', out], { write: text => { written += text; } }), 0);
    const text = readFileSync(out, 'utf8');
    assert.match(text, /\*\*perRun 6\*\*/);
    assert.match(text, /\| mic \| 6 \| `m6` \| succeeded \| 11m40s \|.*\| 6 \|/);
    assert.equal(written, text.slice(text.indexOf(SECTION_START)));
    assert.doesNotMatch(text, /Plan the MIC floor/, 'prompt text is never printed');
    let plan = '';
    assert.equal(main(['plan'], { write: value => { plan += value; } }), 0);
    assert.equal(plan, PLAN);
    assert.match(PLAN, /handoffIntegrityAccepted/);
    assert.match(PLAN, /limits\.perRun/);
    assert.throws(() => parsePair('mic:4=a'), /needs both/);
  } finally { db.cleanup(); }
});
