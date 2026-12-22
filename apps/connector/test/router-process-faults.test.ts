// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 4.7 / H4-router-restart-unknown / H5-getrun-incomplete: original-RunId recovery against a
// Router stand-in that runs as its own OS process, so a restart is a real SIGKILL and a new
// process (new StartedUtc, empty run table) rather than a switched fixture field.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, watch } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConnectorEngine } from '../src/engine.js';
import { Journal } from '../src/journal.js';
import { RouterAdapter } from '../src/router.js';
import { RouterClient, field } from '../src/generated/router-client.js';
import { selector, within } from './round2-support.js';
import { FakeArtifacts, submit } from './helpers.js';

const script = fileURLToPath(new URL('./fixtures/router-process.ts', import.meta.url));

class RouterProcess {
  child?: ChildProcess;
  constructor(readonly path: string, readonly log: string) {}
  async start(startedUtc: string, mode = ''): Promise<void> {
    const child = fork(script, [this.path, startedUtc, mode, this.log], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    this.child = child;
    let stderr = ''; child.stderr?.on('data', bytes => { stderr += String(bytes); });
    let ready!: () => void, exited!: (code: number | null) => void, failed!: (error: Error) => void;
    try {
      await within(new Promise<void>((resolve, reject) => {
        ready = resolve; failed = reject;
        exited = code => reject(new Error(`Router process exited early (${code}): ${stderr}`));
        child.once('message', ready); child.once('exit', exited); child.once('error', failed);
      }), 15_000);
    } finally { child.off('message', ready); child.off('exit', exited); child.off('error', failed); }
  }
  /** Power-loss style stop: no graceful close, no reply flush. */
  async kill(): Promise<void> {
    const child = this.child; if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit'); child.kill('SIGKILL'); await within(exited, 5000);
  }
  async waitForExecution(): Promise<void> {
    let changed!: () => void;
    const event = new Promise<void>(resolve => { changed = resolve; });
    const watcher = watch(dirname(this.log), () => { if (this.executions().length) changed(); });
    try { if (this.executions().length) return; await within(event, 10000); }
    finally { watcher.close(); }
  }
  executions(): Array<{ pid: number; startedUtc: string; runId: string }> {
    return existsSync(this.log) ? readFileSync(this.log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  }
}

async function rig(mode: string) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-router-process-'));
  const router = new RouterProcess(join(directory, 'router.sock'), join(directory, 'executions.jsonl'));
  try { await router.start('2026-09-25T00:00:00.1000001+00:00', mode); }
  catch (error) { try { await router.kill(); } finally { rmSync(directory, { recursive: true, force: true }); } throw error; }
  const journalPath = join(directory, 'journal.sqlite');
  let journal = new Journal(journalPath, 'router-process-identity', true);
  const open = () => new ConnectorEngine('device-one', journal, new RouterAdapter('device-one', new RouterClient(undefined, router.path), new FakeArtifacts()));
  let engine = open();
  return {
    router, get journal() { return journal; }, get engine() { return engine; },
    /** Connector restart: the process state is lost; only the durable journal survives. */
    restartConnector() { journal.close(); journal = new Journal(journalPath, 'router-process-identity'); engine = open(); return engine; },
    async close() {
      try { await router.kill(); await within(engine.drain(), 10000); }
      finally { journal.close(); rmSync(directory, { recursive: true, force: true }); }
    },
  };
}
const writeInput = () => submit({ target: selector, operationOrCode: { kind: 'operation', name: 'fixture_write', version: '1.0.0', parameters: {} } });

test('4.7 lost reply after execution: GetRun of the original RunId yields an incomplete basic report and no replay', { timeout: 30_000 }, async () => {
  const h = await rig('drop-reply');
  try {
    const input = await writeInput();
    await within(h.engine.submit(input), 10000); await within(h.engine.drain(), 10_000);
    const lost = h.journal.get(input.executionId)!;
    assert.equal(lost.snapshot.outcome, 'unknown'); assert.equal(lost.result!.sourceEvidence, 'unresolved');
    assert.equal(lost.snapshot.error!.code, 'execution_unresolved');
    assert.equal(h.router.executions().length, 1);
    const snapshot = await within(h.engine.query(input.executionId), 10_000);
    assert.equal(snapshot.outcome, 'succeeded');
    assert.equal(snapshot.resultCompleteness, 'incomplete', 'A basic GetRun report never stands in for the original typed response.');
    const row = h.journal.get(input.executionId)!;
    assert.equal(row.result!.sourceEvidence, 'router_query'); assert.equal(field(row.lastQuery, 'runId'), lost.snapshot.routerRunId);
    await within(h.engine.submit(input), 10000); await within(h.engine.recover(), 10000); await within(h.engine.drain(), 10_000);
    assert.deepEqual(h.router.executions().map(entry => entry.runId), [lost.snapshot.routerRunId], 'Recovery only queried the original run.');
  } finally { await h.close(); }
});

test('4.7 Router SIGKILL mid-run and restart: the new process generation keeps the execution unknown and nothing is re-dispatched', { timeout: 30_000 }, async () => {
  const h = await rig('hold');
  try {
    const input = await writeInput();
    // Hold mode deliberately never replies: start submission, observe dispatch, then kill the Router.
    const submission = h.engine.submit(input); void submission.catch(() => {});
    await h.router.waitForExecution();
    const original = h.journal.get(input.executionId)!;
    const firstGeneration = h.journal.get(input.executionId)!.prepared!.routerObservation!.startedUtc;
    assert.equal(firstGeneration, '2026-09-25T00:00:00.1000001+00:00');
    await h.router.kill(); // The in-flight reply is lost with the process.
    await within(submission, 10000); await within(h.engine.drain(), 10_000);
    assert.equal(h.journal.get(input.executionId)!.snapshot.outcome, 'unknown');
    await h.router.start('2026-09-25T00:05:00.2000002+00:00', '');
    // A Connector restart on top: only the durable journal remains.
    const engine = h.restartConnector();
    await within(engine.recover(), 10_000);
    await within(engine.submit(input), 10000); await within(engine.drain(), 10_000);
    const row = h.journal.get(input.executionId)!;
    assert.equal(row.snapshot.routerRunId, original.snapshot.routerRunId, 'The original local RunId is fixed.');
    assert.equal(row.lastRouterObservation!.startedUtc, '2026-09-25T00:05:00.2000002+00:00', 'The new Router process generation is observed.');
    assert.equal(row.snapshot.outcome, 'unknown'); assert.equal(row.snapshot.error!.code, 'execution_unresolved');
    assert.equal(row.result!.sourceEvidence, 'unresolved');
    const calls = h.router.executions();
    assert.equal(calls.length, 1, 'Only the original process ever received the execution.');
    assert.equal(calls[0]!.startedUtc, firstGeneration);
  } finally { await h.close(); }
});

test('4.7 retention eviction: RunNotFound from the same Router process is not proof of non-execution', { timeout: 30_000 }, async () => {
  const h = await rig('drop-reply,evict');
  try {
    const input = await writeInput();
    await within(h.engine.submit(input), 10000); await within(h.engine.drain(), 10_000);
    const snapshot = await within(h.engine.query(input.executionId), 10_000);
    assert.equal(snapshot.outcome, 'unknown'); assert.equal(snapshot.error!.code, 'execution_unresolved');
    assert.equal(h.journal.get(input.executionId)!.lastRouterObservation!.startedUtc, '2026-09-25T00:00:00.1000001+00:00', 'Same generation: eviction, not restart.');
    const engine = h.restartConnector();
    await within(engine.recover(), 10_000); await within(engine.submit(input), 10000); await within(engine.drain(), 10_000);
    assert.equal(h.router.executions().length, 1);
    assert.equal(h.journal.get(input.executionId)!.snapshot.outcome, 'unknown');
  } finally { await h.close(); }
});
