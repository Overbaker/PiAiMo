// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { actor, context, fixture, operation } from './host-l0-fixture.js';
import { HostOutboxWorker } from '../src/host/outbox-worker.js';
import { HostExecutionService } from '../src/host/execution-service.js';
import type { ExecutionRecord } from '../src/records.js';
import type { OutboxItem } from '../src/host/execution-identity.js';
import { planReconciliation } from '../src/host/execution-identity.js';

const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };

test('mismatched restore preserves the original identity tombstone through restart and refuses replay before allocation', async () => {
  const f = await fixture();
  try {
    await f.admit('restore');
    const original = f.ledger.links()[0]!;
    f.store.transaction(() => {
      f.store.delete('execution_identity', original.identityKey);
      f.store.delete('execution_identity_by_id', original.executionId);
      f.store.delete('execution', original.executionId);
      f.store.delete('dispatch_outbox', original.executionId);
    });
    await f.reopen();
    assert.equal(f.ledger.reconciliationRequired, false);
    assert.equal(f.ledger.get(original.identityKey)?.linkState, 'orphaned');
    assert.equal(f.ledger.get(original.identityKey)?.executionId, original.executionId);
    assert.equal(f.ledger.get(original.identityKey)?.commandDigest, original.commandDigest);
    const replay = await f.admit('restore');
    assert.equal(replay.ok, false);
    assert.equal(f.creates, 1);
    assert.equal(f.store.all('execution').length, 0);
    assert.equal(f.store.all('dispatch_outbox').length, 0);
    await f.reopen();
    assert.equal((await f.admit('restore')).ok, false);
    assert.equal(f.creates, 1);
  } finally { await f.close(); }
});

test('delivery queued before admission fences it before the gate is acquired', async () => {
  const f = await fixture();
  try {
    const prepared = await f.admission.prepare(context, { taskId: 'task', callId: 'delivery' }, operation);
    assert.ok(prepared.ok);
    const blocked = deferred(), entered = deferred();
    const holder = f.gate.run(context, async () => { entered.resolve(); await blocked.promise; });
    await entered.promise;
    let delivered = false;
    const delivery = f.gate.withAdmissionLock(context, async () => { delivered = true; });
    const admission = f.admission.admit(context, prepared.value);
    blocked.resolve();
    await holder; await delivery;
    assert.equal((await admission).ok, false);
    assert.equal(delivered, true); assert.equal(f.creates, 0);
  } finally { await f.close(); }
});

test('an earlier queued admission cannot cross a delivery fence', async () => {
  const f = await fixture();
  try {
    const prepared = await f.admission.prepare(context, { taskId: 'task', callId: 'epoch' }, operation);
    assert.ok(prepared.ok);
    const blocked = deferred(), entered = deferred();
    const holder = f.gate.run(context, async () => { entered.resolve(); await blocked.promise; });
    await entered.promise;
    const admission = f.admission.admit(context, prepared.value);
    const delivery = f.gate.withAdmissionLock(context, async () => {});
    blocked.resolve(); await holder; await delivery;
    assert.equal((await admission).ok, false); assert.equal(f.creates, 0);
  } finally { await f.close(); }
});

for (const reductionFirst of [true, false]) test(`scope reduction and dispatch share a gate (reduction first: ${reductionFirst})`, async () => {
  const f = await fixture();
  try {
    await f.admit();
    let editable = true, reduced = false;
    const checked = deferred(), release = deferred();
    let submits = 0;
    const worker = new HostOutboxWorker(f.store, f.ledger, {
      submit(record) { assert.equal(editable, true); assert.equal(reduced, false); submits++; record.sent = true; f.store.put('execution', record.submit.executionId, record); },
      control() {},
    }, {
      withDispatchGate: (_record, work) => f.gate.run(context, work),
      async authorizeDispatch() { checked.resolve(); if (!reductionFirst) await release.promise; return editable; },
      settlement: () => undefined, deliverReceipt: async () => {},
    }, () => {});
    if (reductionFirst) {
      await f.gate.run(context, async () => { editable = false; reduced = true; });
      await worker.drain(); assert.equal(submits, 0);
    } else {
      const drain = worker.drain(); await checked.promise;
      const reduction = f.gate.run(context, async () => { editable = false; reduced = true; });
      assert.equal(reduced, false); release.resolve(); await drain; await reduction;
      assert.equal(submits, 1);
    }
  } finally { await f.close(); }
});

test('receipt delivery failure is persisted and later ready notifications still drain', async () => {
  const f = await fixture();
  try {
    await f.admit('first'); await f.admit('second');
    const [first, second] = f.ledger.links().map(link => link.executionId);
    f.ledger.enqueueNotification(first!, 1, { outcome: 'succeeded' });
    f.ledger.enqueueNotification(second!, 1, { outcome: 'succeeded' });
    const delivered: string[] = [], errors: unknown[] = [];
    const worker = new HostOutboxWorker(f.store, f.ledger, { submit() {}, control() {} }, {
      authorizeDispatch: () => false, settlement: () => undefined,
      async deliverReceipt(item) { if (item.executionId === first) throw new Error('Delivery failed'); delivered.push(item.executionId); },
    }, error => { errors.push(error); throw new Error('Reporter also failed'); });
    await worker.drain();
    assert.deepEqual(delivered, [second]); assert.equal(errors.length, 1);
    assert.ok(f.store.get('host_receipt_delivery_failure', `receipt:${first}:1`));
    assert.equal(f.store.get<OutboxItem>('notification_outbox', `receipt:${second}:1`)?.state, 'acked');
  } finally { await f.close(); }
});

test('progress emit during an in-flight read causes one follow-up read', async () => {
  const f = await fixture();
  try {
    await f.admit(); const id = f.ledger.links()[0]!.executionId;
    const executions = new HostExecutionService(f.store, f.ledger, f.authority,
      { getExecutionResult: (_actor, id) => ({ snapshot: f.store.require<ExecutionRecord>('execution', id).snapshot, report: null, sourceEvidence: 'unresolved' }) },
      { wait: async () => { throw new Error('unused'); }, reconcile: async () => { throw new Error('unused'); }, control() {} }, () => actor);
    const stages: string[] = [];
    const subscription = await executions.subscribe(context, [id], (_id, progress) => stages.push(progress.stage));
    assert.ok(subscription.ok);
    const original = executions.get.bind(executions);
    const started = deferred(), release = deferred(); let block = true;
    executions.get = async (...args) => { const result = await original(...args); if (block) { block = false; started.resolve(); await release.promise; } return result; };
    f.store.events.emit(context.conversationId); await started.promise;
    const record = f.store.require<ExecutionRecord>('execution', id); record.sent = true; f.store.put('execution', id, record);
    f.store.events.emit(context.conversationId); release.resolve();
    for (let i = 0; i < 20 && stages.at(-1) !== 'dispatched'; i++) await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(stages.at(-1), 'dispatched'); assert.equal(stages.length, 3);
    subscription.value();
  } finally { await f.close(); }
});

test('pair-only reconciliation does not invent a repaired execution or advance linkSeq', () => {
  const plan = planReconciliation({ ledgerPair: { pairId: 'a', linkSeq: 4 }, durablePair: { pairId: 'b', linkSeq: 4 }, ledgerLinks: [], durableLinks: [] });
  assert.deepEqual(plan.actions, [{ kind: 'synchronize_pair', pair: { pairId: 'a', linkSeq: 4 } }]);
});

test('artifact read explicitly refuses binary CAD media before opening its bytes', async () => {
  const f = await fixture();
  try {
    const { HostArtifactService } = await import('../src/host/artifact-service.js');
    const artifacts = new HostArtifactService({ authorize: () => ({ projectId: 'project', mediaType: 'application/octet-stream',
      availability: 'available', name: 'model.3dm' }), path: () => { assert.fail('Binary artifact bytes must not be loaded as text'); } } as never,
      f.authority, () => actor, f.store, () => undefined);
    const result = await artifacts.read(context, { path: '/aimo/artifacts/model/1/model.3dm', reader: 'parent', callId: 'binary' });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error.message, /Unsupported artifact media type/);
  } finally { await f.close(); }
});

test('an indexed execution lookup never scans all ledger identities', async () => {
  const f = await fixture();
  try {
    await f.admit();
    const id = f.ledger.links()[0]!.executionId;
    f.ledger.links = () => { assert.fail('Execution lookup must use its SQL index'); };
    assert.equal(f.ledger.byExecutionId(id)?.executionId, id);
    assert.equal(f.ledger.byExecutionId('missing'), undefined);
  } finally { await f.close(); }
});

test('Durable-only orphan identities remain visible on authorized observed targets', async () => {
  const f = await fixture();
  try {
    await f.admit('orphan-visible'); const link = f.ledger.links()[0]!;
    f.store.transaction(() => { f.store.delete('execution_identity', link.identityKey); f.store.delete('execution', link.executionId); f.store.delete('host_execution_target', link.executionId); });
    await f.reopen();
    let visible = true;
    const executions = new HostExecutionService(f.store, f.ledger, f.authority, { getExecutionResult: () => { throw new Error('Missing execution must not be read'); } },
      { wait: async () => { throw new Error('unused'); }, reconcile: async () => { throw new Error('unused'); }, control() {} }, () => actor,
      Date.now, async () => false, undefined, async (_context, ref) => visible && ref === 'target');
    const unresolved = await executions.unresolved(context, ['target']);
    assert.ok(unresolved.ok);
    assert.deepEqual(unresolved.value, [{ executionId: link.executionId, targetRef: 'target', conversationId: context.conversationId, outcome: 'unknown' }]);
    visible = false;
    const revoked = await executions.unresolved(context, ['target']); assert.ok(revoked.ok); assert.deepEqual(revoked.value, []);
  } finally { await f.close(); }
});
