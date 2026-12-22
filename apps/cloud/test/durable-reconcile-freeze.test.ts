// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { CloudError, fail } from '../src/store.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Run, ExecutionResult } from '@aimo/contracts';
import type { RunRecord, ExecutionRecord } from '../src/records.js';
import { fixture } from './durable-conversations-fixture.js';

for (const change of ['freeze', 'revoke', 'none'] as const) test(`retained legacy library reconciliation rechecks ${change} after its host await, synchronously before writes`, async () => {
  const f = await fixture();
  try {
    const c = f.legacy({ title: 'Recovery', runtime: 'legacy-0.85' });
    const run: Run = { runId: 'reconcile-run', conversationId: c.conversationId, phase: 'recovery_required', outcome: null,
      acceptedAt: new Date(0).toISOString(), revision: 0, eventCursor: 0,
      frozenInput: { clientRequestId: 'initial', intent: 'Inspect', boardId: 'board', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] },
      frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: true, executions: [] } };
    f.service.store.put('run', run.runId, { run, projectId: f.project.projectId, principalId: 'owner', bundle: f.service.bundle,
      modelState: 'stopped', metrics: { modelTurns: 0, invalidToolCalls: 0 } } satisfies RunRecord);
    const execution: ExecutionRecord = {
      submit: { executionId: 'original', projectId: f.project.projectId, conversationId: c.conversationId, runId: run.runId,
        agentId: 'task', requestDigest: 'sha256:' + 'a'.repeat(64), deadlineUtc: new Date(Date.now() + 60_000).toISOString(),
        target: { kind: 'router_local', deviceId: 'device' }, operationOrCode: { kind: 'operation', name: 'read', version: '1', parameters: {} }, inputBindings: [] },
      snapshot: { executionId: 'original', revision: 0, dispatchState: 'running', outcome: 'unknown', resultCompleteness: 'pending',
        cancelState: 'none', targetObservation: { state: 'available', observedAt: null }, artifactRefs: [] },
      toolCallId: 'call', toolDigest: 'sha256:' + 'a'.repeat(64), sent: true, cancelRequested: false,
    };
    f.service.store.put('execution', 'original', execution);
    let entered!: () => void, resume!: () => void;
    const awaiting = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    f.service.devices.reconcile = async () => {
      entered(); await gate;
      execution.snapshot = { ...execution.snapshot, revision: 1, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete' };
      f.service.store.put('execution', 'original', execution);
      return { snapshot: execution.snapshot, report: null, sourceEvidence: 'host_report' } as ExecutionResult;
    };
    const response = f.service.reconcileRun(f.actor, run.runId, { clientRequestId: 'reconcile-request', expectedRunRevision: 0, executionId: 'original' }, () => {
      f.service.auth.session(f.actor);
      if (f.http.durable.metadata.read(c.conversationId).frozen) fail(409, 'conversation_frozen', 'conflict', 'Conversation is frozen.');
    }).then(value => ({ status: 200, json: async () => value as any }), error => {
      if (error instanceof CloudError) return { status: error.status, json: async () => error.error as any };
      throw error;
    });
    await awaiting;
    await f.http.durable.exclusive(c.conversationId, async () => {
      if (change === 'freeze') f.http.durable.metadata.freeze(c.conversationId);
      if (change === 'revoke') f.service.auth.logout(f.actor);
    });
    const beforeRun = f.service.store.get('run', run.runId);
    const beforeRequests = f.service.store.all('request');
    const beforeCursor = f.service.store.cursor(c.conversationId);
    resume();
    const result = await response;
    if (change === 'none') {
      assert.equal(result.status, 200, JSON.stringify(await result.json()));
      assert.equal(f.service.store.require<RunRecord>('run', run.runId).run.revision, 1);
    } else {
      assert.equal(result.status, change === 'freeze' ? 409 : 401);
      assert.equal((await result.json()).code, change === 'freeze' ? 'conversation_frozen' : 'session_expired');
      assert.deepEqual(f.service.store.get('run', run.runId), beforeRun);
      assert.deepEqual(f.service.store.all('request'), beforeRequests);
      assert.equal(f.service.store.cursor(c.conversationId), beforeCursor);
    }
  } finally { await f.close(); }
});
