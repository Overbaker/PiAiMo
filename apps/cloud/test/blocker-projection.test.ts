// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ExecutionResult } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { id } from '../src/store.js';
import { actor, call, connectedDevice, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

test('a stopped task refreshes its blocker when the Connector confirms pre-dispatch cancellation', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-blocker-projection-'));
  const service = serviceAt(directory, new ManagedPiFactory(async (_manager, callbacks, _context, signal) => {
    await callbacks.execute('pending-tool', call, [], signal).catch(() => undefined);
  }), true);
  const task = newTask(service); let executionId = '';
  const device = await connectedDevice(service, task.project.projectId, submit => { executionId = submit.executionId; });
  try {
    const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, selectedTarget: { kind: 'router_local', deviceId: device.credentials.deviceId } });
    await eventually(() => !!executionId, 'Original dispatch was not observed');
    const pending = service.store.require<RunRecord>('run', receipt.runId);
    service.failures.sync(pending); service.store.put('run', receipt.runId, pending);
    assert.equal(service.getRun(actor, receipt.runId).run.workflowBlockers![0]!.state, 'requires_reconciliation');
    await service.cancel(actor, receipt.runId, id());
    const result: ExecutionResult = {
      snapshot: { executionId, revision: 2, dispatchState: 'suppressed', cancelState: 'acknowledged', outcome: 'cancelled', resultCompleteness: 'complete', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] },
      report: null, sourceEvidence: 'not_dispatched',
    };
    device.send('execution.result', result);
    await eventually(() => service.store.require<ExecutionRecord>('execution', executionId).snapshot.outcome === 'cancelled', 'Cancellation not reconciled');
    const saved = service.store.require<RunRecord>('run', receipt.runId);
    assert.equal(saved.run.phase, 'terminal'); assert.equal(saved.run.outcome, 'cancelled');
    assert.equal(saved.run.workflowBlockers![0]!.state, 'resolved');
    assert.match(saved.run.workflowBlockers![0]!.message, /未派发/);

    // Simulate a pre-upgrade persisted projection after the authoritative result arrived.
    saved.run.workflowBlockers![0]!.state = 'requires_reconciliation';
    saved.run.workflowBlockers![0]!.message = 'old unresolved effects';
    service.store.put('run', receipt.runId, saved);
    const originalExecution = service.store.require<ExecutionRecord>('execution', executionId);
    const cursor = service.store.cursor(task.conversation.conversationId);
    const read = service.getRun(actor, receipt.runId);
    assert.equal(read.run.workflowBlockers![0]!.state, 'resolved');
    assert.equal(read.run.outcome, 'cancelled');
    assert.equal(service.store.require<RunRecord>('run', receipt.runId).run.workflowBlockers![0]!.state, 'requires_reconciliation', 'GET projection must not rewrite stored task state');
    assert.deepEqual(service.store.require<ExecutionRecord>('execution', executionId), originalExecution);
    assert.equal(service.store.cursor(task.conversation.conversationId), cursor);

    for (const mutation of [
      { snapshot: { ...result.snapshot, outcome: 'unknown' as const } },
      { snapshot: { ...result.snapshot, resultCompleteness: 'incomplete' as const } },
      { snapshot: { ...result.snapshot, dispatchState: 'terminal' as const } },
      { snapshot: { ...result.snapshot, cancelState: 'requested' as const } },
      { sourceEvidence: 'unresolved' as const },
    ]) {
      const changed = { ...result, ...mutation };
      service.store.put('execution', executionId, { ...originalExecution, snapshot: changed.snapshot, result: changed });
      assert.notEqual(service.getRun(actor, receipt.runId).run.workflowBlockers![0]!.state, 'resolved');
    }
    service.store.put('execution', executionId, originalExecution);
  } finally { await service.close(); await device.close(); rmSync(directory, { recursive: true, force: true }); }
});
