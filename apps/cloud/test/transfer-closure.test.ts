// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ExecutionResult } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { CloudError, id, now } from '../src/store.js';
import { actor, call, connectedDevice, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

const matchError = (code: string) => (error: unknown): boolean => error instanceof CloudError && error.error.code === code;

/**
 * The host succeeded; only the outputs never made it across.
 *
 * `routerRunId` is stable across attempts on purpose: a reconciliation answers for the *same*
 * Router run, and the service rejects a result that changes that identity.
 */
const incomplete = (executionId: string, routerRunId: string, revision: number): ExecutionResult => ({
  sourceEvidence: 'router_response',
  snapshot: {
    executionId, routerRunId, revision, dispatchState: 'terminal', cancelState: 'none',
    outcome: 'succeeded', resultCompleteness: 'incomplete',
    targetObservation: { state: 'unknown', observedAt: now() }, artifactRefs: [],
    error: { code: 'artifact_upload_failed', category: 'storage', message: 'Output upload failed (HTTP 500); the original host result remains in the journal.', retryPolicy: 'reconcile_first', traceId: 'a1b2c3d4-0000-4000-8000-000000000001', details: { executionId, sourceLayer: 'connector' } },
  },
  report: { success: true, status: 'succeeded', code: '', summary: 'Router execution completed.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [] },
});

/**
 * Replays execution dd9cee85 of run 376868cb: a preview capture that succeeded on the host, whose
 * image upload failed with the same service error on dispatch and again on reconciliation. The run
 * has been pinned in `recovery_required` ever since, because the only offered recovery is the
 * reconcile that already failed twice.
 */
async function brokenTransfer() {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-transfer-closure-'));
  const routerRunId = id();
  let revision = 4;
  // One execution, then the turn ends without completion: exactly the shape of a run whose
  // outputs never arrived.
  const factory = new ManagedPiFactory(async (_manager, callbacks, _context, signal) => {
    await callbacks.execute('capture-tool', call, [], signal).catch(() => undefined);
  });
  const service = serviceAt(directory, factory, true);
  const task = newTask(service);
  let executionId = '';
  const device = await connectedDevice(service, task.project.projectId, (submit, reply) => {
    executionId = submit.executionId;
    reply(incomplete(submit.executionId, routerRunId, ++revision));
  });
  const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, selectedTarget: { kind: 'router_local', deviceId: device.credentials.deviceId } });
  await eventually(() => (service.store.get<ExecutionRecord>('execution', executionId)?.transferAttempts ?? 0) >= 1, 'The first failed transfer was never recorded', 15000);
  // An incomplete storage failure makes the service reconcile once on its own. The Connector
  // answered that reconciliation with the very same failure, which is what left the run with no
  // way forward on 2026-09-14.
  device.send('execution.result', incomplete(executionId, routerRunId, ++revision));
  await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'recovery_required', 'Run never reached the pinned state', 15000);
  await eventually(() => (service.store.get<ExecutionRecord>('execution', executionId)?.transferAttempts ?? 0) >= 2, 'Reconciliation did not repeat the failure');
  return { directory, service, runId: receipt.runId, executionId, device, close: async () => { await service.close(); await device.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('D2 a twice-failed transfer pins the run until it is explicitly closed', { timeout: 30000 }, async () => {
  const f = await brokenTransfer();
  try {
    const before = f.service.getRun(actor, f.runId).run;
    assert.equal(before.phase, 'recovery_required', 'this is the state run 376868cb has been stuck in');
    assert.equal(before.executionSummaries[0]!.resultCompleteness, 'incomplete');

    const closed = f.service.closeTransfer(actor, f.runId, { clientRequestId: id(), expectedRunRevision: before.revision, executionId: f.executionId, acknowledgeMissingOutputs: true });
    assert.notEqual(closed.phase, 'recovery_required', 'the run must be able to leave the pinned state');

    const summary = f.service.getRun(actor, f.runId).run.executionSummaries[0]!;
    assert.equal(summary.transferClosed?.errorCode, 'artifact_upload_failed');
    assert.equal(summary.transferClosed?.traceId, 'a1b2c3d4-0000-4000-8000-000000000001', 'the trace stays reachable for diagnosis');
    assert.ok(summary.transferClosed!.attempts >= 2);
    // The host report is evidence and is never discarded by writing off its transfer.
    assert.equal(summary.outcome, 'succeeded');
    assert.equal(summary.resultCompleteness, 'incomplete', 'the outputs really are still missing');
    assert.ok(f.service.store.get<ExecutionRecord>('execution', f.executionId)!.result!.report);
  } finally { await f.close(); }
});

test('D2 closing a transfer dispatches nothing and is idempotent', { timeout: 30000 }, async () => {
  const f = await brokenTransfer();
  try {
    const before = f.service.getRun(actor, f.runId).run;
    const executions = f.service.store.all<ExecutionRecord>('execution').length;
    const request = { clientRequestId: id(), expectedRunRevision: before.revision, executionId: f.executionId, acknowledgeMissingOutputs: true as const };
    f.service.closeTransfer(actor, f.runId, request);
    // The same request replayed is the same answer, and a second distinct request is a no-op.
    f.service.closeTransfer(actor, f.runId, request);
    f.service.closeTransfer(actor, f.runId, { ...request, clientRequestId: id(), expectedRunRevision: f.service.getRun(actor, f.runId).run.revision });
    assert.equal(f.service.store.all<ExecutionRecord>('execution').length, executions, 'no host work may be replayed to record a missing output');
    assert.equal(f.service.store.get<ExecutionRecord>('execution', f.executionId)!.snapshot.transferClosed!.attempts, 2);
  } finally { await f.close(); }
});

test('D2 every precondition is enforced', { timeout: 30000 }, async () => {
  const f = await brokenTransfer();
  try {
    const run = f.service.getRun(actor, f.runId).run;
    const base = { clientRequestId: id(), expectedRunRevision: run.revision, executionId: f.executionId, acknowledgeMissingOutputs: true as const };

    assert.throws(() => f.service.closeTransfer(actor, f.runId, { ...base, clientRequestId: id(), expectedRunRevision: run.revision + 99 }), matchError('close_transfer_conflict'));
    assert.throws(() => f.service.closeTransfer(actor, f.runId, { ...base, clientRequestId: id(), executionId: id() }), matchError('execution_forbidden'));

    // An unknown outcome is a different problem: the host may still be writing.
    const record = f.service.store.get<ExecutionRecord>('execution', f.executionId)!;
    const original = record.snapshot;
    record.snapshot = { ...original, outcome: 'unknown' }; f.service.store.put('execution', f.executionId, record);
    assert.throws(() => f.service.closeTransfer(actor, f.runId, { ...base, clientRequestId: id() }), matchError('execution_unresolved'));

    record.snapshot = { ...original, resultCompleteness: 'complete' }; f.service.store.put('execution', f.executionId, record);
    assert.throws(() => f.service.closeTransfer(actor, f.runId, { ...base, clientRequestId: id() }), matchError('transfer_not_incomplete'));

    // One failure can be transient; a *counted* single failure must survive reconciliation first.
    record.snapshot = original; record.transferAttempts = 1; f.service.store.put('execution', f.executionId, record);
    assert.throws(() => f.service.closeTransfer(actor, f.runId, { ...base, clientRequestId: id() }), matchError('transfer_not_reconciled'));

    record.transferAttempts = 2; f.service.store.put('execution', f.executionId, record);
    assert.ok(f.service.closeTransfer(actor, f.runId, { ...base, clientRequestId: id(), expectedRunRevision: f.service.getRun(actor, f.runId).run.revision }));
  } finally { await f.close(); }
});

test('D2 a closed transfer cannot stand in for the image a visual obligation needs', { timeout: 30000 }, async () => {
  const f = await brokenTransfer();
  try {
    const run = f.service.getRun(actor, f.runId).run;
    f.service.closeTransfer(actor, f.runId, { clientRequestId: id(), expectedRunRevision: run.revision, executionId: f.executionId, acknowledgeMissingOutputs: true });

    // The capture produced no artifact at all, so there is nothing to read and nothing to review:
    // closing the transfer records the absence, it does not substitute for the picture.
    const summary = f.service.getRun(actor, f.runId).run.executionSummaries[0]!;
    assert.deepEqual(summary.artifactRefs, [], 'no output crossed, so none can satisfy an obligation');
    assert.deepEqual(summary.transferClosed!.missingOutputs, [], 'no upload ticket was ever granted in this fixture');
    assert.equal(f.service.store.all<RunRecord>('run').length, 1);
  } finally { await f.close(); }
});

test('D2 an execution that predates the counter is closeable on explicit request', { timeout: 30000 }, async () => {
  const f = await brokenTransfer();
  try {
    // Production run 376868cb: its transfer failed twice on 2026-09-14, before anything counted
    // it. Reading the absent count as "zero attempts" would make the one run this action exists
    // to rescue permanently uncloseable — absence is unrecorded, not zero.
    const record = f.service.store.get<ExecutionRecord>('execution', f.executionId)!;
    delete record.transferAttempts;
    f.service.store.put('execution', f.executionId, record);

    const before = f.service.getRun(actor, f.runId).run;
    const closed = f.service.closeTransfer(actor, f.runId, { clientRequestId: id(), expectedRunRevision: before.revision, executionId: f.executionId, acknowledgeMissingOutputs: true });
    assert.notEqual(closed.phase, 'recovery_required');

    const summary = f.service.getRun(actor, f.runId).run.executionSummaries[0]!;
    // The record must not invent a count it never observed.
    assert.equal(summary.transferClosed!.attempts, 0, 'an unrecorded count is reported as 0, not fabricated');
    assert.equal(summary.transferClosed!.errorCode, 'artifact_upload_failed');
    assert.equal(summary.resultCompleteness, 'incomplete', 'the outputs are still missing');
    assert.equal(summary.outcome, 'succeeded', 'the host report is still evidence');
  } finally { await f.close(); }
});

test('D2 a counted single failure is still blocked, so the guard is not simply gone', { timeout: 30000 }, async () => {
  const f = await brokenTransfer();
  try {
    const record = f.service.store.get<ExecutionRecord>('execution', f.executionId)!;
    record.transferAttempts = 1; f.service.store.put('execution', f.executionId, record);
    const before = f.service.getRun(actor, f.runId).run;
    assert.throws(() => f.service.closeTransfer(actor, f.runId, { clientRequestId: id(), expectedRunRevision: before.revision, executionId: f.executionId, acknowledgeMissingOutputs: true }), matchError('transfer_not_reconciled'));
    assert.equal(f.service.store.get<ExecutionRecord>('execution', f.executionId)!.snapshot.transferClosed, undefined);
  } finally { await f.close(); }
});
