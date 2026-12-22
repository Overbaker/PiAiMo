// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DesignBasisSnapshot, RunIntent } from '@aimo/contracts';
import { fixture } from './durable-conversations-fixture.js';
import { serviceFor } from '../src/design-verification/service.js';
import type { RunRecord } from '../src/records.js';
import { DurableRuns } from '../src/durable/runs.js';
import { BACKGROUND_CONTEXT, Harness, MemoryStorage, createModels, createRegistry } from '../../../packages/durable-host/test/pi-support.js';

async function admissionFixture() {
  const f = await fixture();
  const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Design', runtime: 'durable-1' });
  const context = { tenant: f.project.projectId, projectId: f.project.projectId, principalId: f.actor.principalId, conversationId: conversation.conversationId };
  const harness = await Harness.open(new MemoryStorage(), { models: createModels(), registry: createRegistry() }, BACKGROUND_CONTEXT);
  const root = await harness.root(BACKGROUND_CONTEXT);
  const runs = new DurableRuns(f.service.services, { harness, host: { artifacts: {}, snapshot: {} }, receipts: { async submit() {} } } as never);
  const input: RunIntent = { clientRequestId: 'accept', intent: 'Study massing', boardId: f.project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [], designVerification: { mode: 'delivery' } };
  return { ...f, input, start: (value: RunIntent) => runs.start(context, String(root.id), value), async close() { await harness.close(BACKGROUND_CONTEXT); await f.close(); } };
}

test('Durable admission freezes once and retries retain snapshot and task identity', async () => {
  const f = await admissionFixture();
  try {
    const basis: DesignBasisSnapshot = { scope: { projectId: f.project.projectId, sourceDigest: 'sha256:' + 'a'.repeat(64) }, criteria: [], coverage: 'undefined', sourceRefs: [] };
    const service = serviceFor(f.service); let freezes = 0;
    service.freezeInput = async (_actor, _projectId, input) => { freezes++; return { ...input, designBasis: structuredClone(basis) }; };
    const accepted = await f.start(f.input); basis.scope.sourceDigest = 'sha256:' + 'b'.repeat(64);
    assert.equal((await f.start(f.input)).runId, accepted.runId); assert.equal(freezes, 1);
    const record = f.service.store.require<RunRecord>('run', accepted.runId);
    assert.equal(record.run.frozenInput.designBasis!.scope.sourceDigest, 'sha256:' + 'a'.repeat(64));
    assert.ok(service.unmet(record).some(problem => problem.code === 'design_criteria_unverified'));
    await assert.rejects(f.start({ ...f.input, intent: 'changed' }), /different content/);
  } finally { await f.close(); }
});

test('Durable admission refuses caller-supplied design basis before creating a run', async () => {
  const f = await admissionFixture();
  try {
    await assert.rejects(f.start({ ...f.input, designBasis: { scope: { projectId: f.project.projectId, sourceDigest: 'sha256:' + 'a'.repeat(64) }, criteria: [], coverage: 'known-none', sourceRefs: [] } }), /not submitted by a client/);
    assert.equal(f.service.store.all<RunRecord>('run').length, 0);
  } finally { await f.close(); }
});

test('Durable admission rechecks project access after asynchronous basis preparation', async () => {
  const f = await admissionFixture();
  try {
    serviceFor(f.service).freezeInput = async (_actor, _project, request) => {
      f.service.store.delete('membership', f.actor.principalId + ':' + f.project.projectId);
      return request;
    };
    await assert.rejects(f.start(f.input));
    assert.equal(f.service.store.all<RunRecord>('run').length, 0);
  } finally { await f.close(); }
});
