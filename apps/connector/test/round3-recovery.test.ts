// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { ConnectorEngine } from '../src/engine.js';
import { Journal } from '../src/journal.js';
import { CloudArtifacts } from '../src/artifacts.js';
import { RouterAdapter } from '../src/router.js';
import { RouterClient } from '../src/generated/router-client.js';
import { ArtifactHttpFixture } from './round2-artifact-server.js';
import { LocalRouterFixture, selector, targetInfo, within } from './round2-support.js';
import { FakeArtifacts, harness, submit, success } from './helpers.js';

for (const kind of ['sequence', 'compose'] as const) test(`original ${kind} body survives Connector SIGKILL and uploads without host replay`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-round3-recovery-'));
  const wire = await new LocalRouterFixture().start();
  const http = await new ArtifactHttpFixture().start();
  let restored: Journal | undefined;
  let worker: ReturnType<typeof fork> | undefined;
  try {
    new Journal(join(directory, 'journal.sqlite'), 'round2-identity', true).close();
    const input = await submit({ target: selector, operationOrCode: kind === 'sequence'
      ? { kind, onFailure: 'Abort', steps: [{ kind: 'operation', name: 'fixture_step', version: '1.0.0', parameters: {} }] }
      : { kind, action: 'ComponentScaffold', spec: { displayLabel: 'Fixture', summary: 'Fixture' } } });
    const config = join(directory, 'worker.json');
    writeFileSync(config, JSON.stringify({ directory, pipePath: wire.path, input }));
    worker = fork(fileURLToPath(new URL('./fixtures/round2-recovery-worker.ts', import.meta.url)), [config], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let stderr = '';
    worker.stderr?.on('data', bytes => { stderr += String(bytes); });
    const checkpoints = new Set<string>();
    await within(new Promise<void>((resolve, reject) => {
      worker!.on('message', message => {
        const observed = message as { checkpoint: string; rawPresent?: boolean; framePresent?: boolean };
        checkpoints.add(observed.checkpoint);
        if (observed.checkpoint === 'raw-durable') {
          if (!observed.rawPresent || !observed.framePresent) reject(new Error('Worker did not persist the original body and frame.'));
          else resolve();
        }
      });
      worker!.once('error', reject);
      worker!.once('exit', code => reject(new Error(`Worker exited before crash checkpoint (${code}): ${stderr}`)));
    }), 15_000);
    assert.ok(checkpoints.has('cloud-disconnected'));
    const exited = once(worker, 'exit'); worker.kill('SIGKILL'); await within(exited);
    restored = new Journal(join(directory, 'journal.sqlite'), 'round2-identity');
    const original = restored.get(input.executionId)!;
    assert.deepEqual(original.raw, wire.lastResult);
    assert.equal(original.snapshot.outcome, 'unknown');
    const artifacts = new CloudArtifacts('https://artifact.fixture', http.token, join(directory, 'workspace'), restored, 64 * 1024 * 1024, http.fetcher);
    const engine = new ConnectorEngine('device-one', restored, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), artifacts));
    await within(engine.recover(), 10_000);
    const recovered = restored.get(input.executionId)!;
    assert.equal(recovered.snapshot.outcome, 'succeeded');
    assert.equal(recovered.snapshot.resultCompleteness, 'complete');
    assert.deepEqual(recovered.raw, original.raw);
    assert.deepEqual(recovered.rawFrame, original.rawFrame);
    assert.equal(wire.executions, 1);
    assert.equal(wire.queries, 0);
    assert.equal(http.records.size, kind === 'compose' ? 2 : 1);
    const uploads = http.records.size;
    await engine.recover(); await engine.submit(input); await engine.drain();
    assert.equal(wire.executions, 1); assert.equal(http.records.size, uploads);
    engine.journal.acknowledge(input.executionId, recovered.snapshot.revision);
    assert.equal(engine.journal.unsettled().length, 0);
  } finally {
    if (worker && worker.exitCode === null && worker.signalCode === null) { const exited = once(worker, 'exit'); worker.kill('SIGKILL'); await exited; }
    restored?.close(); await http.close(); await wire.close(); rmSync(directory, { recursive: true, force: true });
  }
});

test('Router StartedUtc is persisted exactly; changed process keeps an unreturned execution unknown', async () => {
  const wire = await new LocalRouterFixture().start(); const h = harness();
  try {
    wire.errorReply = { code: 'InvalidRequest', detail: 'Response was not available.' };
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), new FakeArtifacts()));
    const input = await submit({ target: selector, operationOrCode: { kind: 'sequence', onFailure: 'Abort', steps: [{ kind: 'operation', name: 'fixture_step', version: '1.0.0', parameters: {} }] } });
    await engine.submit(input); await engine.drain();
    assert.equal(h.journal.get(input.executionId)!.prepared!.routerObservation!.startedUtc, wire.startedUtc);
    wire.startedUtc = '2026-09-05T00:00:00.1234568+00:00';
    wire.queryFactory = runId => ({ RunId: runId, State: 'Terminal', Report: success(runId) });
    await engine.query(input.executionId);
    const row = h.journal.get(input.executionId)!;
    assert.equal(row.lastRouterObservation!.startedUtc, wire.startedUtc);
    assert.equal(row.snapshot.outcome, 'unknown'); assert.equal(row.result!.sourceEvidence, 'unresolved');
    assert.equal(wire.queries, 0); await engine.submit(input); await engine.drain(); assert.equal(wire.executions, 1);
  } finally { h.close(); await wire.close(); }
});

test('GetRun cannot substitute a terminal report for another original run', async () => {
  const h = harness();
  try {
    const input = await submit(); const row = h.journal.reserve(input).row;
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: { runId: row.snapshot.routerRunId } }, Date.now());
    h.adapter.queryResult = { RunId: row.snapshot.routerRunId, State: 'Terminal', Report: success(randomUUID()) };
    await h.engine.query(input.executionId);
    assert.equal(h.journal.get(input.executionId)!.snapshot.outcome, 'unknown'); assert.equal(h.adapter.dispatched.length, 0);
  } finally { h.close(); }
});

test('an 8 MiB output upload cannot delay the independent Router cancellation pipe', async () => {
  const wire = await new LocalRouterFixture().start(); const http = await new ArtifactHttpFixture().start(); const h = harness();
  try {
    http.blockLarge = true;
    const workspace = join(h.directory, 'workspace');
    const artifacts = new CloudArtifacts('https://artifact.fixture', http.token, workspace, h.journal, 64 * 1024 * 1024, http.fetcher);
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), artifacts));
    wire.resultFactory = (_verb, request) => {
      const directory = join(workspace, String(request.runId)); mkdirSync(directory, { recursive: true });
      const path = join(directory, 'result.bin'); writeFileSync(path, Buffer.alloc(8 * 1024 * 1024, 7));
      return { ...success(String(request.runId)), TargetInfo: targetInfo(), OutputPath: path };
    };
    const input = await submit({ target: selector, operationOrCode: { kind: 'operation', name: 'fixture_write', version: '1.0.0', parameters: {} } });
    await engine.submit(input); await within(http.largeStarted.promise, 10_000);
    const ack = await within(engine.cancel(input.executionId));
    assert.equal(ack.cancelState, 'acknowledged'); assert.equal(http.completedLarge, false);
    assert.equal((await within(wire.cancelReceived.promise)).runId, h.journal.get(input.executionId)!.snapshot.routerRunId);
    http.largeGate.resolve(); await within(engine.drain(), 10_000);
    const row = h.journal.get(input.executionId)!;
    assert.equal(row.snapshot.outcome, 'succeeded'); assert.equal(row.snapshot.resultCompleteness, 'complete');
    assert.equal(row.snapshot.cancelState, 'acknowledged'); assert.equal(row.snapshot.targetObservation.state, 'unknown');
    assert.equal(wire.executions, 1); assert.equal(http.completedLarge, true);
    const uploaded = [...http.records.values()][0]!;
    assert.deepEqual(uploaded.bytes, readFileSync(String(row.raw!.OutputPath)));
  } finally { http.largeGate.resolve(); await http.close(); await wire.close(); h.close(); }
});
