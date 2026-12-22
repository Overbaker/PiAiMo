// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 6.4 (software part): fault injection across the real Cloud HTTP/WS service, both SQLite
// stores and the real Connector engine. The model and the Windows Router transport are fixtures;
// this is not the real-host acceptance, which stays with the group-6 Windows evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ExecutionResult, OperationCall } from '@aimo/contracts';
import { FaultRouter, Gate, eventually, openRig, uid } from './support/rig.js';

const write: OperationCall = { kind: 'operation', name: 'fixture_write', version: '1.0.0', parameters: { value: 1 } };
/** Holds the model loop open until it is aborted, so only cancellation or the test ends the run. */
const untilAborted = (signal: AbortSignal) => new Promise<void>(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); });

test('6.4 cancel racing the natural completion keeps the real host result and exactly one host write', { timeout: 20_000 }, async () => {
  const router = new FaultRouter(); router.gate = new Gate();
  const app = await openRig(async (callbacks, signal) => { await callbacks.execute('race-write', write, [], signal).catch(() => undefined); await untilAborted(signal); }, { router });
  try {
    const runId = await app.submit();
    await eventually(() => router.writes.length === 1, 'the write reached the host');
    const [cancel] = await Promise.all([app.json('/api/v1/runs/' + runId + '/cancel', 'POST', { clientRequestId: uid() }), Promise.resolve().then(() => router.gate!.release())]);
    assert.equal(cancel.status, 202);
    await eventually(() => app.run(runId).phase === 'terminal', 'cancellation tracking completes');
    await eventually(() => app.journal.unsettled().length === 0, 'result acknowledged');
    const [execution] = app.executions();
    assert.equal(app.run(runId).outcome, 'cancelled');
    assert.equal(execution!.snapshot.outcome, 'succeeded', 'The real host result is never overwritten by the cancellation.');
    assert.equal(execution!.result!.sourceEvidence, 'router_response');
    assert.equal(router.writes.length, 1, 'Exactly one host write.');
    assert.equal(app.journal.all().length, 1);
  } finally { router.gate?.release(); await app.close(); }
});

test('6.4 a host deferring the write (GH solver busy) is observed running, cancel is only acknowledged, and the late real outcome is kept', { timeout: 20_000 }, async () => {
  const router = new FaultRouter(); router.gate = new Gate();
  const app = await openRig(async (callbacks, signal) => { await callbacks.execute('deferred-write', write, [], signal).catch(() => undefined); await untilAborted(signal); }, { router });
  try {
    const runId = await app.submit();
    await eventually(() => router.writes.length === 1, 'the write reached the deferring host');
    const executionId = app.journal.all()[0]!.executionId;
    const observed = await app.engine.query(executionId);
    assert.equal(observed.dispatchState, 'observed_running'); assert.equal(observed.outcome, 'unknown');
    await eventually(() => app.executions()[0]!.snapshot.dispatchState === 'observed_running', 'Cloud sees the deferred run as running');
    assert.equal((await app.json('/api/v1/runs/' + runId + '/cancel', 'POST', { clientRequestId: uid() })).status, 202);
    await eventually(() => router.cancelled.length === 1 && app.executions()[0]!.snapshot.cancelState === 'acknowledged', 'independent cancel ACK');
    assert.equal(app.executions()[0]!.snapshot.outcome, 'unknown', 'An ACK is not a terminal fact.');
    assert.notEqual(app.run(runId).phase, 'terminal', 'The product run waits for the actual execution outcome.');
    router.gate.release();
    await eventually(() => app.run(runId).phase === 'terminal', 'late outcome closes cancellation tracking');
    assert.equal(app.executions()[0]!.snapshot.outcome, 'succeeded'); assert.equal(app.run(runId).outcome, 'cancelled');
    assert.equal(router.writes.length, 1);
  } finally { router.gate?.release(); await app.close(); }
});

test('6.4 target change: a host target that vanished is refused before dispatch and never retargeted', { timeout: 20_000 }, async () => {
  const router = new FaultRouter();
  const host = { hostInstanceId: uid(), documentId: uid() };
  router.instances = [host];
  const outcomes: unknown[] = [];
  const app = await openRig(async (callbacks, signal) => {
    router.instances = []; // The document closes between task acceptance and the tool call.
    outcomes.push(await callbacks.execute('vanished-target', { kind: 'operation', name: 'fixture_doc_read', version: '1.0.0', parameters: {} }, [], signal).catch(error => error));
    await untilAborted(signal);
  }, { router });
  try {
    const selector = { kind: 'host_selector' as const, deviceId: app.credentials.deviceId, hostInstanceId: host.hostInstanceId, targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: host.documentId };
    const targets = await app.json<{ targets: Array<{ target: unknown }> }>('/api/v1/devices/' + app.credentials.deviceId + '/targets?projectId=' + app.project.projectId);
    assert.ok(targets.value.targets.some(entry => JSON.stringify(entry.target).includes(host.documentId)), 'The document was observed when the task was accepted.');
    const accepted = await app.json<{ runId: string }>('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', { ...app.intent(), selectedTarget: selector });
    assert.equal(accepted.status, 202, JSON.stringify(accepted.value));
    await eventually(() => outcomes.length === 1, 'the tool call returned');
    assert.equal(router.writes.length, 0, 'Nothing reached the host.');
    const [returned] = outcomes as [ExecutionResult | Error];
    assert.ok(returned instanceof Error || returned.sourceEvidence === 'not_dispatched' && returned.snapshot.outcome !== 'succeeded', 'The model learns the target is gone; nothing ran: ' + JSON.stringify(returned));
    for (const execution of app.executions()) {
      assert.deepEqual(execution.submit.target, selector, 'The frozen target is never replaced by another observed target.');
      assert.notEqual(execution.snapshot.outcome, 'succeeded');
      assert.equal(execution.result?.sourceEvidence ?? 'not_dispatched', 'not_dispatched');
    }
    for (const row of app.journal.all()) { assert.equal(row.raw, null); assert.equal(row.result?.sourceEvidence, 'not_dispatched'); }
    await app.json('/api/v1/runs/' + accepted.value.runId + '/cancel', 'POST', { clientRequestId: uid() });
  } finally { await app.close(); }
});

test('6.4 a Cloud restart while the host is still running stores the late result once and does not re-dispatch', { timeout: 25_000 }, async () => {
  const router = new FaultRouter(); router.gate = new Gate();
  const app = await openRig(async (callbacks, signal) => { await callbacks.execute('restart-write', write, [], signal).catch(() => undefined); await untilAborted(signal); }, { router });
  try {
    const runId = await app.submit();
    await eventually(() => router.writes.length === 1, 'the write reached the host');
    const executionId = app.journal.all()[0]!.executionId;
    await app.restartCloud();
    assert.equal(app.pi.prompts, 0, 'Restart never starts a model turn on its own.');
    assert.notEqual(app.run(runId).phase, 'running');
    router.gate.release();
    await eventually(() => app.executions().find(record => record.submit.executionId === executionId)?.snapshot.outcome === 'succeeded', 'late result stored by the restarted Cloud');
    await eventually(() => app.journal.unsettled().length === 0, 'late result acknowledged');
    const stored = app.executions().filter(record => record.submit.executionId === executionId);
    assert.equal(stored.length, 1); assert.equal(stored[0]!.result!.sourceEvidence, 'router_response');
    assert.equal(router.writes.length, 1, 'No re-dispatch after the Cloud restart.');
    assert.equal(app.pi.prompts, 0);
  } finally { router.gate?.release(); await app.close(); }
});

test('6.4 a Connector restart after dispatch intent only queries the original run and never replays the write', { timeout: 25_000 }, async () => {
  const router = new FaultRouter(); router.gate = new Gate();
  const app = await openRig(async (callbacks, signal) => { await callbacks.execute('connector-crash-write', write, [], signal).catch(() => undefined); await untilAborted(signal); }, { router });
  try {
    await app.submit();
    await eventually(() => router.writes.length === 1, 'the write reached the host');
    const original = app.journal.all()[0]!;
    assert.equal(original.snapshot.dispatchState, 'dispatch_intent');
    router.abandonCallers(); // The Connector process dies: its pending reply goes nowhere.
    router.gate.release(); // Meanwhile the Router finishes the run it already had.
    await eventually(() => router.terminals.size === 1, 'the Router completed the run');
    await app.restartConnector(); // Only the durable journal survives into the new process.
    await eventually(() => app.executions()[0]!.snapshot.outcome === 'succeeded', 'recovered through the original RunId');
    const row = app.journal.get(original.executionId)!;
    assert.equal(row.snapshot.routerRunId, original.snapshot.routerRunId);
    assert.ok(router.queries.includes(original.snapshot.routerRunId!), 'Recovery queried the original RunId.');
    assert.equal(row.result!.sourceEvidence, 'router_query'); assert.equal(row.snapshot.resultCompleteness, 'incomplete', 'A GetRun report is not the original full response.');
    assert.equal(app.executions()[0]!.snapshot.resultCompleteness, 'incomplete');
    assert.equal(router.writes.length, 1, 'The write was never replayed.');
  } finally { router.gate?.release(); await app.close(); }
});

test('6.4 Router restart with a lost reply stays unknown across Cloud and Connector and is never replayed', { timeout: 25_000 }, async () => {
  const router = new FaultRouter(); router.gate = new Gate();
  const results: unknown[] = [];
  const app = await openRig(async (callbacks, signal) => { results.push(await callbacks.execute('lost-write', write, [], signal).catch(error => error)); await untilAborted(signal); }, { router });
  try {
    const runId = await app.submit();
    await eventually(() => router.writes.length === 1, 'the write reached the host');
    router.restart(); router.gate.release(); // The process died with the run: no reply, no run record.
    await app.restartConnector();
    await eventually(() => app.journal.all()[0]!.result?.sourceEvidence === 'unresolved', 'Connector marks the execution unresolved');
    const row = app.journal.all()[0]!;
    assert.equal(row.snapshot.outcome, 'unknown'); assert.equal(row.lastRouterObservation!.startedUtc, router.startedUtc, 'The new Router generation was observed.');
    await eventually(() => app.executions()[0]!.result?.sourceEvidence === 'unresolved', 'Cloud records the unresolved fact');
    assert.equal(app.executions()[0]!.snapshot.outcome, 'unknown');
    await app.restartConnector(); await app.engine.recover();
    assert.equal(router.writes.length, 1, 'Unknown is never replayed, even after another restart.');
    assert.notEqual(app.run(runId).outcome, 'succeeded');
  } finally { router.gate?.release(); await app.close(); }
});

test('6.4 an unclosed write fence is not pre-empted by a second write to the same target', { timeout: 25_000 }, async () => {
  const router = new FaultRouter(); router.dropReply = true;
  const outcomes: unknown[] = [];
  const app = await openRig(async (callbacks, signal) => {
    outcomes.push(await callbacks.execute('fenced-write', write, [], signal).catch(error => error));
    outcomes.push(await callbacks.execute('second-write', { ...write, parameters: { value: 2 } }, [], signal).catch(error => error));
    await untilAborted(signal);
  }, { router, maxConcurrent: 1 });
  try {
    await app.submit();
    await eventually(() => outcomes.length === 2, 'both tool calls returned');
    assert.equal(router.writes.length, 1, 'The second write never reached the host while the first is unresolved.');
    const first = app.executions().find(record => record.submit.operationOrCode.kind === 'operation' && record.submit.operationOrCode.parameters.value === 1)!;
    assert.equal(first.snapshot.outcome, 'unknown');
    const second = app.executions().filter(record => record !== first && record.submit.executionId !== first.submit.executionId);
    for (const record of second) { assert.equal(record.result?.sourceEvidence, 'not_dispatched'); assert.notEqual(record.snapshot.outcome, 'succeeded'); }
    assert.equal(app.journal.all().length, 1, 'The Connector never admitted the second write.');
    const [, refused] = outcomes as [unknown, ExecutionResult | Error];
    assert.ok(refused instanceof Error || refused.sourceEvidence === 'not_dispatched', JSON.stringify(refused));
  } finally { await app.close(); }
});
