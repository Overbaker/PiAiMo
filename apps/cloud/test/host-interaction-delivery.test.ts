// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import type { CompleteInput } from '@aimo/host-api';
import { HostDeliveryService, createSessionDeliverySource, type DeliverySource, type DeliveryExecution, type DeliveryArtifact } from '../src/host/delivery-service.js';
import { context, deferred, interactionFixture, value } from './host-interaction-fixture.js';

const hash = 'sha256:' + 'a'.repeat(64), ref = { artifactId: 'artifact', version: 1 }, managedRef = { artifactId: 'managed', version: 1 };
const input: CompleteInput = { summary: 'Saved output', deliverables: [{ kind: 'file', artifactRef: ref, evidence: { sha256: hash, size: 12 } }] };
function sourceFixture() {
  const execution: DeliveryExecution = { executionId: 'execution', complete: true, managedOutputs: [], receipt: { receiptId: 'receipt', outcome: 'succeeded', artifacts: [ref, managedRef], report: {} } };
  const artifact: DeliveryArtifact = { artifactRef: ref, sourceExecutionId: 'execution', complete: true, sha256: hash, size: 12 };
  const source: DeliverySource = { executions: async () => ({ ok: true, value: [execution] }), artifact: async (_context, artifactRef) => ({ ok: true, value: { ...artifact, artifactRef } }), evidence: async () => undefined, savedPath: () => undefined };
  return { source, execution, artifact };
}

test('Cloud publication proof permits only exact static file bytes and cannot substitute for model or host receipts', async () => {
  const f = interactionFixture(), s = sourceFixture(); let published = false, commits = 0;
  s.source.executions = async () => ({ ok: true, value: [] });
  s.artifact.sourceExecutionId = undefined;
  s.source.cloudPublished = () => published;
  const service = new HostDeliveryService(f.authority, f.gate, s.source);
  const input: CompleteInput = { summary: 'Cloud visual', deliverables: [{ kind: 'file', artifactRef: ref, evidence: { sha256: hash, size: s.artifact.size } }] };
  try {
    assert.equal((await service.complete(context, input, async () => { commits++; })).ok, false, 'an uploaded file has no publication proof');
    published = true;
    assert.equal((await service.complete(context, input, async () => { commits++; })).ok, true);
    assert.equal((await service.complete(context, { ...input, deliverables: [{ kind: 'file', artifactRef: ref, evidence: { sha256: hash, size: s.artifact.size + 1 } }] }, async () => { commits++; })).ok, false);
    assert.equal((await service.complete(context, { ...input, deliverables: [{ kind: 'rhino_model', artifactRef: ref, evidence: { documentId: 'document', objectCount: 3, layers: [] } }] }, async () => { commits++; })).ok, false);
    assert.equal(commits, 1);
  } finally { f.close(); }
});

test('P08: delivered implies a committed delivery with no unresolved executions and complete authorized required outputs', async () => {
  const f = interactionFixture();
  try {
    await fc.assert(fc.asyncProperty(fc.record({ unresolved: fc.boolean(), incomplete: fc.boolean(), revoked: fc.boolean(), managedMissing: fc.boolean(), forged: fc.boolean() }), async flags => {
      const s = sourceFixture(); let commits = 0;
      if (flags.unresolved) s.execution.receipt = undefined;
      s.execution.complete = !flags.incomplete;
      s.execution.managedOutputs = [{ artifactRef: flags.managedMissing ? undefined : managedRef, complete: !flags.managedMissing }];
      if (flags.forged) s.artifact.sourceExecutionId = 'foreign';
      if (flags.revoked) s.source.artifact = async () => ({ ok: false, error: { code: 'artifact_unauthorized', message: 'Revoked' } });
      const service = new HostDeliveryService(f.authority, f.gate, s.source);
      const result = await service.complete(context, input, async delivery => {
        assert.equal(f.gate.isAdmissionLocked(context), true); assert.equal(delivery.status, 'delivered'); commits++;
        assert.ok(!Object.values(flags).some(Boolean));
      });
      assert.equal(result.ok, !Object.values(flags).some(Boolean)); assert.equal(commits, Number(result.ok));
      assert.equal(f.gate.isAdmissionLocked(context), false);
    }), { seed: 5608, numRuns: 100 });
  } finally { f.close(); }
});

test('GH structural evidence must match the saving receipt and the saved managed output; visual declarations do not apply', async () => {
  const f = interactionFixture(), s = sourceFixture();
  const evidence = { objectCount: 6, wireCount: 8, sha256: hash };
  s.execution.managedOutputs = [{ artifactRef: ref, complete: true }];
  s.source.evidence = async () => evidence;
  const service = new HostDeliveryService(f.authority, f.gate, s.source);
  const gh: CompleteInput = { summary: 'GH saved', deliverables: [{ kind: 'gh_definition', artifactRef: ref, evidence }] };
  let commits = 0;
  try {
    value(await service.complete(context, gh, async () => { commits++; }));
    const forged = await service.complete(context, { ...gh, deliverables: [{ kind: 'gh_definition', artifactRef: ref, evidence: { ...evidence, wireCount: 9 } }] }, async () => { commits++; });
    assert.equal(forged.ok, false); if (!forged.ok) assert.equal(forged.error.code, 'evidence_missing');
    s.execution.managedOutputs = [];
    const missing = await service.complete(context, gh, async () => { commits++; });
    assert.equal(missing.ok, false); if (!missing.ok) assert.equal(missing.error.code, 'output_incomplete');
    s.source.evidence = async () => undefined;
    assert.equal((await service.complete(context, gh, async () => { commits++; })).ok, false);
    assert.equal(commits, 1);
  } finally { f.close(); }
});

test('Rhino structural evidence, file bytes, and image/view parent reads are checked by deliverable kind', async () => {
  const f = interactionFixture(), s = sourceFixture();
  const service = new HostDeliveryService(f.authority, f.gate, s.source);
  try {
    const evidence = { documentId: 'document', objectCount: 12, layers: ['Default'] };
    s.source.evidence = async () => evidence;
    value(await service.complete(context, { summary: 'Rhino', deliverables: [{ kind: 'rhino_model', artifactRef: ref, evidence }] }, async () => {}));
    const badFile = await service.complete(context, { summary: 'File', deliverables: [{ kind: 'file', artifactRef: ref, evidence: { sha256: hash, size: 11 } }] }, async () => {});
    assert.equal(badFile.ok, false); if (!badFile.ok) assert.equal(badFile.error.code, 'evidence_missing');
    for (const kind of ['image', 'view'] as const) {
      const visual = { summary: 'Visual', deliverables: [{ kind, artifactRef: ref }] };
      s.artifact.parentReadExecutionId = undefined;
      const absent = await service.complete(context, visual, async () => {});
      assert.equal(absent.ok, false); if (!absent.ok) assert.equal(absent.error.code, 'visual_review_missing');
      s.artifact.parentReadExecutionId = 'different-execution'; assert.equal((await service.complete(context, visual, async () => {})).ok, false);
      s.artifact.parentReadExecutionId = 'execution'; value(await service.complete(context, visual, async () => {}));
    }
  } finally { f.close(); }
});

test('a required managed artifact is reauthorized and cannot disappear before the commit', async () => {
  const f = interactionFixture(), s = sourceFixture();
  const service = new HostDeliveryService(f.authority, f.gate, s.source);
  let checks = 0, commits = 0;
  s.execution.managedOutputs = [{ artifactRef: managedRef, complete: true }];
  s.source.artifact = async (_context, artifactRef) => ++checks === 4
    ? { ok: false, error: { code: 'artifact_unauthorized', message: 'Revoked before commit' } }
    : { ok: true, value: { ...s.artifact, artifactRef } };
  try {
    assert.equal((await service.complete(context, input, async () => { commits++; })).ok, false);
    assert.equal(checks, 4); assert.equal(commits, 0);
    s.source.artifact = async (_context, artifactRef) => ({ ok: true, value: { ...s.artifact, artifactRef } });
    await assert.rejects(service.complete(context, input, async () => { throw new Error('Durable commit failed'); }), /commit failed/);
    assert.equal(f.gate.isAdmissionLocked(context), false);
  } finally { f.close(); }
});

test('delivery holds the conversation gate through its commit, delaying receipts until delivery is stored', async () => {
  const f = interactionFixture(), s = sourceFixture();
  const entered = deferred(), release = deferred();
  let receipt = false;
  const service = new HostDeliveryService(f.authority, f.gate, s.source);
  try {
    const delivery = service.complete(context, input, async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    const notification = f.gate.run(context, async () => { receipt = true; });
    await Promise.resolve(); assert.equal(receipt, false); assert.equal(f.gate.isAdmissionLocked(context), true);
    release.resolve(); value(await delivery); await notification; assert.equal(receipt, true);
  } finally { release.resolve(); f.close(); }
});

test('the session delivery adapter delegates result and artifact authorization and preserves parent-read provenance', async () => {
  const f = interactionFixture();
  try {
    const record = { submit: { executionId: 'execution', projectId: context.projectId, conversationId: context.conversationId,
      target: { kind: 'router_local', deviceId: 'device' }, managedOutput: { name: 'saved.gh' } } };
    f.store.put('execution', 'execution', record);
    f.store.put('host_artifact_parent_read', '["tenant","project","conversation"]:artifact:1', { executionId: 'execution' });
    let authorizationChecks = 0, resultChecks = 0;
    const source = createSessionDeliverySource({ store: f.store, authority: f.authority, actor: () => ({ kind: 'user', ...context, sessionId: '', csrfToken: '' }),
      sessions: { getExecutionResult: () => { resultChecks++; return { snapshot: { revision: 2, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete', artifactRefs: [ref] }, report: null }; } } as never,
      artifacts: { authorize: () => ({ name: 'saved.gh', sourceExecutionId: 'execution', availability: 'available', contentHash: hash, size: 12 }) } as never,
      artifactService: { authorize: async () => { authorizationChecks++; return { ok: true, value: undefined }; } },
    });
    assert.equal(value(await source.executions(context))[0]!.managedOutputs[0]!.complete, true);
    assert.equal(value(await source.artifact(context, ref)).parentReadExecutionId, 'execution');
    assert.equal(resultChecks, 1); assert.equal(authorizationChecks, 1);
    assert.equal((await source.executions({ ...context, tenant: 'wrong' })).ok, false);
  } finally { f.close(); }
});

test('a missing or orphaned execution ledger record still blocks delivery after reconciliation', async () => {
  const f = interactionFixture();
  try {
    const link = { executionId: 'missing', identity: { tenant: context.tenant, projectId: context.projectId, conversationId: context.conversationId }, linkState: 'orphaned' };
    f.store.put('execution_identity', 'missing', link);
    f.store.put('execution_identity', 'foreign', { ...link, executionId: 'foreign', identity: { ...link.identity, tenant: 'foreign' } });
    const source = createSessionDeliverySource({ store: f.store, authority: f.authority, actor: () => ({ kind: 'user', principalId: 'user', sessionId: '', csrfToken: '' }),
      sessions: { getExecutionResult: () => { throw new Error('Missing execution must not be read as settled'); } },
      artifacts: { authorize: () => { throw new Error('No artifact expected'); } }, artifactService: { authorize: async () => ({ ok: true, value: undefined }) },
    });
    const service = new HostDeliveryService(f.authority, f.gate, source);
    let commits = 0;
    const result = await service.complete(context, { summary: 'Cannot deliver', deliverables: [] }, async () => { commits++; });
    assert.equal(result.ok, false); if (!result.ok && result.error.code === 'execution_unresolved') assert.deepEqual(result.error.executionIds, ['missing']);
    assert.equal(commits, 0);
  } finally { f.close(); }
});

test('checkpoint verifies its producer while unresolved siblings and final constraints remain final-only gates', async () => {
  const f = interactionFixture(), s = sourceFixture();
  s.source.executions = async () => ({ ok: true, value: [s.execution, { executionId: 'sibling', complete: false, managedOutputs: [] }] });
  let commits = 0;
  const service = new HostDeliveryService(f.authority, f.gate, s.source, undefined, () => ({ ok: false, error: { code: 'evidence_missing', message: 'Final constraint incomplete' } }));
  try {
    const checkpoint = () => f.gate.withAdmissionLock(context, () => service.checkpointInGate(context, { batchId: 'module', ...input }, 'batch-receipt', async result => { assert.equal(result.status, 'partial'); commits++; }));
    assert.equal((await checkpoint()).ok, true);
    assert.equal((await service.complete(context, input, async () => { commits++; })).ok, false);
    s.artifact.sha256 = 'sha256:' + 'b'.repeat(64);
    assert.equal((await checkpoint()).ok, false);
    s.source.artifact = async () => ({ ok: false, error: { code: 'artifact_unauthorized', message: 'Revoked' } });
    assert.equal((await checkpoint()).ok, false);
    assert.equal(commits, 1);
  } finally { f.close(); }
});
