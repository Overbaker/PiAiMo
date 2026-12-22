// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DesignBasisSnapshot, RunIntent } from '@aimo/contracts';
import type { RunRecord } from '../src/records.js';
import { activeDesignAcquisition, designAcquisitionKey } from '../src/design-verification/acquisition.js';
import { serviceFor } from '../src/design-verification/service.js';
import { fixture } from './durable-conversations-fixture.js';
import { CloudError } from '../src/store.js';
import { BACKGROUND_CONTEXT, Harness, MemoryStorage, createModels, createRegistry, fauxProvider } from '../../../packages/durable-host/test/pi-support.js';
import { DurableRuns } from '../src/durable/runs.js';
import { canonicalJson } from '@aimo/contracts';

const scope = { projectId: 'project', principalId: 'owner', conversationId: 'conversation' };
const input: RunIntent = { clientRequestId: 'one', intent: 'Check FAR', boardId: 'board', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [], designVerification: { mode: 'study' } };
const basis: DesignBasisSnapshot = { scope: { projectId: 'project', sourceDigest: 'sha256:' + 'a'.repeat(64) }, criteria: [{ criterionId: 'far', requirementId: 'density', definitionDigest: 'sha256:' + 'b'.repeat(64), importance: 'required', targets: [{ projectId: 'project', resourceId: 'model', version: 'generation:1' }], method: { kind: 'numeric', metric: 'far', unit: 'dimensionless', comparator: '<=', threshold: 3.5, tolerance: 0, aggregation: 'ratio' }, source: { path: 'openspec/specs/density/spec.md', line: 1 } }], coverage: 'complete', sourceRefs: [] };

test('only random request identity differs; changed evidence dependencies, inputs and purpose never coalesce', () => {
  const key = designAcquisitionKey(input, basis)!;
  assert.equal(designAcquisitionKey({ ...input, clientRequestId: 'two' }, basis), key);
  for (const change of [{ intent: 'Correct FAR' }, { inputArtifactRefs: [{ artifactId: 'other', version: 1 }] }, { expectedBoardRevision: 1 }, { previousRunId: 'other' }]) assert.notEqual(designAcquisitionKey({ ...input, ...change }, basis), key);
  const changed = structuredClone(basis); changed.criteria[0]!.targets[0]!.version = 'generation:2';
  assert.notEqual(designAcquisitionKey(input, changed), key);
  changed.criteria[0]!.definitionDigest = 'sha256:' + 'c'.repeat(64);
  assert.notEqual(designAcquisitionKey(input, changed), key);
  assert.equal(designAcquisitionKey({ ...input, designVerification: { mode: 'delivery' } }, basis), undefined);
  assert.equal(designAcquisitionKey({ ...input, designVerification: undefined }, basis), undefined);
  const record = { ...scope, designAcquisitionKey: key, run: { conversationId: scope.conversationId, phase: 'running', cancelSummary: { requested: false } } } as RunRecord;
  assert.equal(activeDesignAcquisition([record], scope, key), record);
  for (const change of [{ projectId: 'other' }, { principalId: 'other' }, { conversationId: 'other' }]) assert.equal(activeDesignAcquisition([record], { ...scope, ...change }, key), undefined);
  record.run.phase = 'terminal'; assert.equal(activeDesignAcquisition([record], scope, key), undefined);
  record.run.phase = 'running'; record.run.cancelSummary.requested = true; assert.equal(activeDesignAcquisition([record], scope, key), undefined);
});

test('concurrent Durable study admission refuses pending aliases and retries without duplicate runtime input', async () => {
  const f = await fixture();
  const harness = await Harness.open(new MemoryStorage(), { models: createModels(), registry: createRegistry() }, BACKGROUND_CONTEXT);
  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Check', runtime: 'durable-1' });
    const context = { tenant: f.project.projectId, projectId: f.project.projectId, principalId: f.actor.principalId, conversationId: conversation.conversationId };
    const snapshot = { ...basis, scope: { ...basis.scope, projectId: f.project.projectId }, criteria: [] };
    serviceFor(f.service).freezeInput = async (_actor, _project, submitted) => ({ ...submitted, designBasis: snapshot });
    let release!: () => void, entered!: () => void, submissions = 0;
    const pause = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const runs = new DurableRuns(f.service.services, { harness, host: { artifacts: {}, snapshot: {} }, receipts: { async submit() { submissions++; entered(); await pause; } } } as never);
    const request = { ...input, boardId: f.project.defaultBoardId };
    const first = runs.start(context, String(root.id), request); await started;
    await assert.rejects(runs.start(context, String(root.id), { ...request, clientRequestId: 'two' }), /awaiting admission/);
    release(); const accepted = await first;
    const second = await runs.start(context, String(root.id), { ...request, clientRequestId: 'two' });
    assert.equal(second.runId, accepted.runId); assert.equal(submissions, 1);
    assert.equal(f.service.store.all<RunRecord>('run').length, 1);
    await assert.rejects(runs.start(context, String(root.id), { ...request, clientRequestId: 'two', intent: 'Changed' }), error => error instanceof CloudError && error.error.code === 'request_conflict');
  } finally { await harness.close(BACKGROUND_CONTEXT); await f.close(); }
});

test('Durable equivalent study check reuses submitted active run and journal alias without a second runtime input', async () => {
  const f = await fixture();
  const faux = fauxProvider({ models: [{ id: 'parent' }] });
  const models = createModels(); models.setProvider(faux.provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry(), settings: { retry: { enabled: false }, compaction: { enabled: false } } }, BACKGROUND_CONTEXT);
  try {
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: faux.provider.id, modelId: 'parent' } } });
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Check', runtime: 'durable-1' });
    const context = { tenant: f.project.projectId, projectId: f.project.projectId, principalId: f.actor.principalId, conversationId: conversation.conversationId };
    let submissions = 0, freezes = 0;
    const snapshot = { ...basis, scope: { ...basis.scope, projectId: f.project.projectId }, criteria: [] };
    serviceFor(f.service).freezeInput = async (_actor, _project, submitted) => { freezes++; return { ...submitted, designBasis: snapshot }; };
    const runtime = { harness, host: { artifacts: {}, snapshot: {} }, receipts: { submit: async () => { submissions++; } } };
    const runs = new DurableRuns(f.service, runtime as never);
    const firstRequest = { ...input, boardId: f.project.defaultBoardId };
    const first = await runs.start(context, String(root.id), firstRequest);
    const secondRequest = { ...firstRequest, clientRequestId: 'two' };
    const second = await runs.start(context, String(root.id), secondRequest);
    assert.equal(second.runId, first.runId);
    assert.equal(submissions, 1);
    assert.equal(freezes, 2);
    const alias = f.service.store.require<{ runId: string; submitted: boolean; digest: string }>('durable_run_request', canonicalJson([context.conversationId, 'two']));
    assert.deepEqual(alias.digest, canonicalJson(secondRequest));
    assert.equal(alias.runId, first.runId); assert.equal(alias.submitted, true);
    const replay = await runs.start(context, String(root.id), secondRequest);
    assert.equal(replay.runId, first.runId); assert.equal(submissions, 1); assert.equal(freezes, 2);
    await assert.rejects(runs.start(context, String(root.id), { ...secondRequest, intent: 'Different inputs' }), error => error instanceof CloudError && error.error.code === 'request_conflict');
    const record = f.service.store.require<RunRecord>('run', first.runId); record.run.phase = 'terminal'; record.run.outcome = 'succeeded'; f.service.store.put('run', first.runId, record);
    const third = await runs.start(context, String(root.id), { ...firstRequest, clientRequestId: 'three' });
    assert.notEqual(third.runId, first.runId); assert.equal(submissions, 2);
    const originalKey = canonicalJson([context.conversationId, 'three']);
    const pending = f.service.store.require<Record<string, unknown>>('durable_run_request', originalKey);
    f.service.store.put('durable_run_request', originalKey, { ...pending, submitted: false });
    await assert.rejects(runs.start(context, String(root.id), { ...firstRequest, clientRequestId: 'four' }), error => error instanceof CloudError && error.error.code === 'design_acquisition_pending');
    assert.equal(submissions, 2, 'a failed or pending admission cannot trigger an equivalent second dispatch');
  } finally { await harness.close(BACKGROUND_CONTEXT); await f.close(); }
});
