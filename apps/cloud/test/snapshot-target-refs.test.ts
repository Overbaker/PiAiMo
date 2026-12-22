// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { canonicalJson, type TargetAddress } from '@aimo/contracts';
import type { ExecutionReceipt } from '@aimo/host-api';
import { buildSnapshot } from '../src/host/snapshot.js';
import { checkTargetIdentity, targetIncarnation, targetReference } from '../src/host/target-refs.js';
import { context, discovery, fixture, value } from './snapshot-fixture.js';
import { snapshotConversationKey } from '../src/host/snapshot-service.js';

test('P24: references survive generation/display changes but never incarnation replacement', () => {
  fc.assert(fc.property(fc.nat(), fc.nat(), fc.string({ maxLength: 30 }), fc.constantFrom('host', 'document', 'component', 'handle'), (before, after, displayName, replaced) => {
    const metadata = { hostInstanceId: 'host', targetKind: 'Grasshopper', scope: 'GhComponent', documentId: 'doc', componentId: 'component', targetGeneration: before } as const;
    const target: TargetAddress = { kind: 'host_handle', deviceId: 'device', opaqueHandle: 'handle', metadata };
    const stable: TargetAddress = { ...target, metadata: { ...metadata, targetGeneration: after, displayName } };
    assert.equal(targetIncarnation(target), targetIncarnation(stable));
    const changed = structuredClone(stable);
    if (replaced === 'host') changed.metadata.hostInstanceId += '-new';
    if (replaced === 'document' && 'documentId' in changed.metadata) changed.metadata.documentId += '-new';
    if (replaced === 'component' && 'componentId' in changed.metadata) changed.metadata.componentId += '-new';
    if (replaced === 'handle') changed.opaqueHandle += '-new';
    const incarnation = targetIncarnation(target);
    const next = targetIncarnation(changed);
    assert.notEqual(incarnation, next);
    assert.notEqual(targetReference('device', incarnation), targetReference('device', next));
    const expected = { ...buildSnapshot(discovery(), 0).targets[0]!, incarnation, generation: before };
    let effects = 0;
    const result = checkTargetIdentity(expected, { incarnation: next, available: true, generation: after, profileKey: expected.profileKey, catalogHash: 'hash' }, 'hash', true);
    if (result.ok) effects++;
    assert.equal(effects, 0);
    assert.equal(result.ok, false);
    if (!result.ok && result.error.code === 'target_stale') {
      assert.deepEqual(result.error.expected, { incarnation, generation: before });
      assert.deepEqual(result.error.actual, { incarnation: next, generation: after });
      assert.equal(result.error.refresh, true);
    } else assert.fail('expected target_stale');
  }), { seed: 24007, numRuns: 150 });
});

test('eviction and incompatible catalogs fail closed; generations alone do not invalidate a ref', async () => {
  const f = fixture();
  try {
    const snapshot = value(await f.service.build(context));
    const target = snapshot.targets[0]!;
    f.scope.entries.push({ targetRef: target.targetRef, role: 'editable' });
    const actual = { incarnation: target.incarnation, generation: 10, available: true, profileKey: target.profileKey, catalogHash: snapshot.document.catalogs[0]!.catalogHash };
    f.installed.set(target.targetRef, actual);
    assert.equal(value(await f.service.checkTarget(context, target.targetRef, true)).targetRef, target.targetRef);
    actual.available = false;
    const evicted = await f.service.checkTarget(context, target.targetRef, true);
    assert.ok(!evicted.ok && evicted.error.code === 'target_stale');
    actual.available = true;
    actual.catalogHash = 'incompatible';
    const incompatible = await f.service.checkTarget(context, target.targetRef, true);
    assert.ok(!incompatible.ok && incompatible.error.code === 'catalog_reload_required');
    assert.equal((await f.service.checkTarget(context, target.targetRef, false)).ok, true);
    const name = await f.service.checkTarget(context, target.displayName, true);
    assert.ok(!name.ok && name.error.code === 'target_unknown');
    assert.equal(f.calls, 1);
  } finally { f.close(); }
});

test('receipt-created targets merge idempotently and are observed without refresh; foreign receipts are refused', async () => {
  const f = fixture();
  try {
    value(await f.service.build(context));
    const created = buildSnapshot(discovery(2), 0).targets.find(target => target.documentId === 'document-1')!;
    const receipt: ExecutionReceipt = { receiptId: 'receipt', outcome: 'succeeded', createdTargets: [{ ...created, generation: 2 }], artifacts: [], report: {} };
    const foreign = await f.service.mergeCreatedTargets(context, 'foreign', receipt);
    assert.ok(!foreign.ok && foreign.error.code === 'execution_unknown');
    f.receipts.set('execution', receipt);
    assert.equal(value(await f.service.mergeCreatedTargets(context, 'execution', receipt)).targets.length, 1);
    assert.equal(value(await f.service.mergeCreatedTargets(context, 'execution', receipt)).targets.length, 1);
    f.scope.entries.push({ targetRef: created.targetRef, role: 'output' });
    assert.equal(value(await f.service.checkTarget(context, created.targetRef, true)).targetRef, created.targetRef);
    const section = value(await f.service.contextData(context));
    assert.ok(section.createdTargets.targets.some(target => target.targetRef === created.targetRef));
    assert.equal(JSON.parse(section.pages.at(-1)!.content).targets[0].receiptId, 'receipt');
    const before = value(await f.service.read(context));
    f.reopen();
    assert.equal(value(await f.service.observedTargets(context)).length, 2);
    assert.deepEqual(value(await f.service.read(context)), before);
    const discovered = discovery(2).observations[0]!.targets.targets[1]!;
    if (discovered.target.kind === 'host_selector') discovered.target.targetGeneration = 7;
    f.input.observations[0]!.targets.targets.push(discovered);
    value(await f.service.refresh(context, { reason: 'observe created document' }));
    assert.equal(value(await f.service.observedTargets(context)).find(target => target.targetRef === created.targetRef)!.generation, 7);
    const data = value(await f.service.contextData(context));
    const overflow = data.pages.find(page => page.path === '/aimo/conversation/aimo.host_snapshot.jsonl')!;
    const rows = overflow.content.trim().split('\n').map(line => JSON.parse(line));
    // The observed generation is tracked (above) but kept out of the prompt rows.
    assert.ok(!('generation' in rows.find(row => row.targetRef === created.targetRef)));
    assert.deepEqual(rows.filter(row => row.name), data.snapshot.operationIndex);
    const forged = { ...receipt, receiptId: 'forged', createdTargets: [{ ...created, targetRef: 'alias' }] };
    f.receipts.set('forged-execution', forged);
    const invalid = await f.service.mergeCreatedTargets(context, 'forged-execution', forged);
    assert.ok(!invalid.ok && invalid.error.code === 'target_unknown');
    assert.equal(f.calls, 2);
  } finally { f.close(); }
});

test('P25: snapshot permission fields grant nothing; revocation and scope reductions apply at the next check', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom('access', 'scope', 'reference'), async revoked => {
    const f = fixture();
    try {
      let accessRevoked = false;
      f.dependencies.authorize = async (_actor, action) => accessRevoked && action === 'execute'
        ? { ok: false, error: { code: 'unauthorized', message: 'Device access revoked' } }
        : { ok: true, value: undefined };
      const snapshot = value(await f.service.build(context));
      const target = snapshot.targets[0]!;
      f.scope.entries.push({ targetRef: target.targetRef, role: 'editable' });
      assert.equal((await f.service.checkTarget(context, target.targetRef, true)).ok, true);
      Object.assign(snapshot.targets[0]!, { authorized: true, role: 'output' });
      f.store.put('host_snapshot_blob', canonicalJson([snapshotConversationKey(context), snapshot.document.snapshotId]), snapshot);
      if (revoked === 'access') accessRevoked = true;
      if (revoked === 'scope') f.scope.entries = [];
      if (revoked === 'reference') f.scope.entries[0]!.role = 'reference';
      const result = await f.service.checkTarget(context, target.targetRef, true);
      assert.ok(!result.ok && result.error.code === (revoked === 'access' ? 'unauthorized' : 'scope_forbidden'));
      assert.equal(f.calls, 1);
    } finally { f.close(); }
  }), { seed: 25007, numRuns: 40 });
});

test('snapshot records/pages are scoped by tenant, project and conversation; reads are authorized', async () => {
  const f = fixture();
  try {
    const snapshot = value(await f.service.build(context));
    assert.equal((await f.service.read({ ...context, tenant: 'other' })).ok, false);
    assert.equal((await f.service.pages({ ...context, conversationId: 'other' }, snapshot.document.snapshotId)).ok, false);
    f.revoke();
    for (const result of [await f.service.read(context), await f.service.pages(context, snapshot.document.snapshotId), await f.service.refresh(context, { reason: 'revoked' })]) {
      assert.ok(!result.ok && result.error.code === 'unauthorized');
    }
    assert.equal(f.calls, 1);
  } finally { f.close(); }
});

test('P25: revocation during an awaited identity check is refused before the caller dispatches', async () => {
  const f = fixture();
  try {
    const snapshot = value(await f.service.build(context));
    const target = snapshot.targets[0]!;
    f.scope.entries.push({ targetRef: target.targetRef, role: 'editable' });
    const installed = f.dependencies.installed;
    f.dependencies.installed = async (context, target) => {
      const actual = await installed(context, target);
      f.revoke();
      return actual;
    };
    let effects = 0;
    const result = await f.service.checkTarget(context, target.targetRef, true);
    if (result.ok) effects++;
    assert.ok(!result.ok && result.error.code === 'unauthorized');
    assert.equal(effects, 0);
  } finally { f.close(); }
});
