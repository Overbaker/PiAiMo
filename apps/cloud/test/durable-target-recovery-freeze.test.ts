// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { CloudError, fail } from '../src/store.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Device, DiscoveryResult, Run } from '@aimo/contracts';
import type { RunRecord } from '../src/records.js';
import { fixture } from './durable-conversations-fixture.js';

for (const change of ['freeze', 'revoke', 'none'] as const) test(`target recovery refresh rechecks ${change} after discovery before writing`, async () => {
  const f = await fixture();
  try {
    const c = f.legacy({ title: 'Recovery', runtime: 'legacy-0.85' });
    const target = { kind: 'router_local' as const, deviceId: 'device' };
    const run: Run = { runId: 'recovery-run', conversationId: c.conversationId, phase: 'interrupted', outcome: null,
      acceptedAt: new Date(0).toISOString(), revision: 0, eventCursor: 0,
      frozenInput: { clientRequestId: 'initial', intent: 'Inspect', boardId: 'board', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] },
      frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: true, executions: [] },
      targetRecovery: { status: 'awaiting_confirmation', revision: 0, reason: 'device_offline', previousTarget: target,
        previous: { hostKind: 'Rhino', labelSource: 'address' }, candidates: [], candidatesTruncated: false,
        discoveryComplete: false, detectedAt: new Date(0).toISOString() } };
    f.service.store.put('run', run.runId, { run, projectId: f.project.projectId, principalId: 'owner', bundle: f.service.bundle,
      modelState: 'stopped', metrics: { modelTurns: 0, invalidToolCalls: 0 } } satisfies RunRecord);
    f.service.devices.list = () => [{ deviceId: 'device', connectionState: 'online' } as Device];
    f.service.auth.useDevice = () => {};
    let entered!: () => void, resume!: () => void;
    const awaiting = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    f.service.devices.discover = async () => {
      entered(); await gate;
      return { targets: { deviceId: 'device', targets: [], completeness: 'complete', observedAt: new Date(0).toISOString() } } as unknown as DiscoveryResult;
    };
    const response = f.service.resolveTargetRecovery(f.actor, run.runId, { action: 'refresh', expectedRevision: 0 }, () => {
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
    const records = f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all();
    const cursor = f.service.store.cursor(c.conversationId);
    resume();
    const result = await response;
    const body = await result.json();
    if (change === 'none') {
      assert.equal(result.status, 200, JSON.stringify(body));
      const updated = f.service.store.require<RunRecord>('run', run.runId).run;
      assert.equal(updated.revision, 1); assert.equal(updated.targetRecovery!.revision, 1);
      assert.ok(f.service.store.cursor(c.conversationId) > cursor);
    } else {
      assert.equal(result.status, change === 'freeze' ? 409 : 401, JSON.stringify(body));
      assert.equal(body.code, change === 'freeze' ? 'conversation_frozen' : 'session_expired');
      assert.deepEqual(f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all(), records);
      assert.equal(f.service.store.cursor(c.conversationId), cursor);
    }
  } finally { await f.close(); }
});
