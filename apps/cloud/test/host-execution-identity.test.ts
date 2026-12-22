// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { canonicalJson } from '@aimo/contracts';
import { CloudError, Store } from '../src/store.js';
import {
  ExecutionIdentityLedger, commandDigest, identityKey, normalizeCommand, planReconciliation,
} from '../src/host/execution-identity.js';
import type {
  DurableLink, DurablePair, ExecutionCommand, ExecutionIdentity, ExecutionIdentityRecord, LedgerLink, OperationCommand, Outbox, OutboxItem,
} from '../src/host/execution-identity.js';

const identity: ExecutionIdentity = { tenant: 'tenant', projectId: 'project', conversationId: 'conversation', taskId: 'task', callId: 'call' };
const command = { targetRef: 'target', call: { kind: 'operation', name: 'inspect', version: '1.0' } } satisfies ExecutionCommand;
const hash = (value: unknown) => 'sha256:' + createHash('sha256').update(canonicalJson(value)).digest('hex');
const errorCode = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;

function fixture() {
  const directory = mkdtempSync(join(import.meta.dirname, '.execution-identity-'));
  let store = new Store(directory, true);
  let crash: string | undefined;
  const armed = (target: Store) => new Proxy(target, {
    get(object, property, receiver) {
      if (property !== 'put') return Reflect.get(object, property, receiver);
      return (bucket: string, key: string, value: unknown) => {
        object.put(bucket, key, value);
        if (bucket === 'dispatch_outbox' && crash !== undefined) { const message = crash; crash = undefined; throw new Error(message); }
      };
    },
  });
  let ledger = new ExecutionIdentityLedger(armed(store), 'pair', () => 1000);
  assert.equal(ledger.reconcile(ledger.pair(), []).admissionBlocked, false);
  let next = 0;
  return {
    get store() { return store; },
    get ledger() { return ledger; },
    createExecution() {
      const executionId = `execution-${++next}`;
      store.put('execution', executionId, { executionId });
      return executionId;
    },
    reopen() {
      store.close();
      store = new Store(directory);
      ledger = new ExecutionIdentityLedger(armed(store), 'pair', () => 1000);
    },
    crashAfterOutbox(message: string) { crash = message; },
    close() { store.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}

test('normalization fills defaults, canonicalizes nested parameters and retains generation basis', () => {
  const normalized = normalizeCommand(command);
  assert.deepEqual(normalized, { targetRef: 'target', call: { kind: 'operation', name: 'inspect', version: '1.0', parameters: {}, expectedGeneration: null, afterReceipt: null } });
  assert.equal(commandDigest(normalized), hash(normalized));
  assert.equal(commandDigest(normalized), commandDigest(normalizeCommand({ ...command, call: { ...command.call, parameters: {} } })));
  const operation = { kind: 'operation', name: 'edit', version: '1', expectedGeneration: 0 } as const;
  const a = { targetRef: 'target', call: { ...operation, parameters: { z: [{ b: 2, a: 1 }], a: 0 } } };
  const b = { targetRef: 'target', call: { ...operation, parameters: { a: -0, z: [{ a: 1, b: 2 }] } } };
  assert.deepEqual(normalizeCommand(a), normalizeCommand(b));
  assert.equal(commandDigest(normalizeCommand(a)), commandDigest(normalizeCommand(b)));
  assert.equal(normalizeCommand(a).call.expectedGeneration, 0);
  for (const change of [
    { ...a, targetRef: 'another' },
    { ...a, call: { ...a.call, version: '2' } },
    { ...a, call: { ...a.call, expectedGeneration: 1 } },
    { ...a, call: { ...operation, expectedGeneration: undefined, afterReceipt: 'receipt' } },
  ]) assert.notEqual(commandDigest(normalizeCommand(a)), commandDigest(normalizeCommand(change)));
  assert.throws(() => normalizeCommand({ ...command, call: { ...operation, parameters: { invalid: NaN } } }));
});

test('code is identified by its content hash; sequence order and every step affect the digest', () => {
  const code = { kind: 'code', lane: 'GhCode', description: 'code', codeSha256: 'sha256:' + 'a'.repeat(64), afterReceipt: 'receipt' } as const;
  const normalized = normalizeCommand({ targetRef: 'target', call: code });
  assert.equal(normalized.call.codeSha256, code.codeSha256);
  assert.equal('managedOutput' in normalized.call, false);
  for (const call of [
    { ...code, codeSha256: 'sha256:' + 'b'.repeat(64) },
    { ...code, afterReceipt: 'another-receipt' },
  ]) assert.notEqual(commandDigest(normalized), commandDigest(normalizeCommand({ targetRef: 'target', call })));
  const steps: [OperationCommand, OperationCommand] = [{ kind: 'operation', name: 'one', version: '1' }, { kind: 'operation', name: 'two', version: '1', parameters: { order: [1, 2] } }];
  const sequence = { targetRef: 'target', call: { kind: 'sequence', expectedGeneration: 3, steps: [...steps] } } satisfies ExecutionCommand;
  const digest = commandDigest(normalizeCommand(sequence));
  assert.notEqual(digest, commandDigest(normalizeCommand({ ...sequence, call: { ...sequence.call, steps: [...steps].reverse() } })));
  assert.notEqual(digest, commandDigest(normalizeCommand({ ...sequence, call: { ...sequence.call, steps: [{ ...steps[0], version: '2' }, steps[1]] } })));
});

test('identity keys hash precisely the tenant, project, conversation, task, call including codemode suffixes', () => {
  assert.equal(identityKey(identity), hash(identity));
  for (const key of ['tenant', 'projectId', 'conversationId', 'taskId', 'callId'] as const) {
    assert.notEqual(identityKey(identity), identityKey({ ...identity, [key]: 'other' }));
  }
  assert.equal(identityKey({ ...identity, callId: `${identity.callId}#1` }), hash({ ...identity, callId: `${identity.callId}#1` }));
  assert.notEqual(identityKey(identity), identityKey({ ...identity, callId: `${identity.callId}#1` }));
  assert.notEqual(identityKey({ ...identity, callId: `${identity.callId}#1` }), identityKey({ ...identity, callId: `${identity.callId}#2` }));
});

test('admission is atomic, conflicting digests do not call the creator, and retries survive reopening', () => {
  const f = fixture();
  try {
    const admitted = f.ledger.admit(identity, 'digest', f.createExecution);
    assert.equal(admitted.status, 'new');
    assert.deepEqual(f.ledger.get(identity), { identityKey: identityKey(identity), identity, executionId: admitted.executionId, commandDigest: 'digest', linkState: 'pending', createdAt: 1000 });
    assert.deepEqual(f.ledger.admit(identity, 'digest', () => { throw new Error('creator called'); }), { ...admitted, status: 'existing' });
    assert.throws(() => f.ledger.admit(identity, 'different', () => { throw new Error('creator called'); }), errorCode('identity_conflict'));
    assert.throws(() => f.ledger.admit({ ...identity, callId: 'crash' }, 'digest', () => {
      f.createExecution(); throw new Error('crash');
    }), /crash/);
    f.crashAfterOutbox('crash after outbox');
    assert.throws(() => f.ledger.admit({ ...identity, callId: 'crash' }, 'digest', f.createExecution), /crash after outbox/);
    assert.throws(() => f.store.transaction(() => f.ledger.admit({ ...identity, callId: 'nested' }, 'digest', f.createExecution)), /own transaction/);
    assert.equal(f.store.all('execution').length, 1);
    assert.equal(f.store.all('dispatch_outbox').length, 1);
    assert.equal(f.ledger.links().length, 1);
    f.reopen();
    assert.deepEqual(f.ledger.admit(identity, 'digest', () => { throw new Error('creator called'); }), { ...admitted, status: 'existing' });
    assert.throws(() => f.ledger.admit({ ...identity, callId: 'new' }, 'digest', f.createExecution), errorCode('reconciliation_required'));
    assert.equal(f.store.all('execution').length, 1);
  } finally { f.close(); }
});

test('creators must persist a unique execution synchronously; failed creators roll back their writes', () => {
  const f = fixture();
  try {
    assert.throws(() => f.ledger.admit(identity, 'digest', () => 'missing'), /synchronously create/);
    const first = f.ledger.admit(identity, 'digest', f.createExecution);
    assert.throws(() => f.ledger.admit({ ...identity, callId: 'other' }, 'digest', () => {
      f.store.put('execution', first.executionId, { overwritten: true }); return first.executionId;
    }), /unique execution/);
    assert.deepEqual(f.store.get('execution', first.executionId), { executionId: first.executionId });
    assert.equal(f.ledger.links().length, 1);
    assert.equal(f.store.all('dispatch_outbox').length, 1);
  } finally { f.close(); }
});

test('pending age, link checkpoints and orphan transitions persist and are idempotent', () => {
  const f = fixture();
  try {
    const first = f.ledger.admit(identity, 'digest', f.createExecution).executionId;
    const second = f.ledger.admit({ ...identity, callId: 'second' }, 'digest', f.createExecution).executionId;
    assert.equal(f.ledger.pendingLinks(5000, 6000).length, 0);
    assert.equal(f.ledger.pendingLinks(5000, 6001).length, 2);
    assert.equal(f.ledger.pendingLinks(0, 999).length, 0);
    assert.deepEqual(f.ledger.markLinked(first), { pairId: 'pair', linkSeq: 1 });
    assert.deepEqual(f.ledger.markLinked(first), { pairId: 'pair', linkSeq: 1 });
    assert.throws(() => f.store.transaction(() => { f.ledger.markLinked(second); throw new Error('crash'); }), /crash/);
    assert.equal(f.ledger.pair().linkSeq, 1);
    assert.deepEqual(f.ledger.pendingLinks(5000, 6001).map(link => link.executionId), [second]);
    f.ledger.markOrphaned(second); f.ledger.markOrphaned(second);
    assert.equal(f.ledger.pair().linkSeq, 2);
    assert.equal(f.ledger.pendingLinks(0, 6001).length, 0);
    assert.throws(() => f.ledger.markLinked(second), errorCode('execution_orphaned'));
    assert.throws(() => f.ledger.markOrphaned('missing'), errorCode('execution_unknown'));
    assert.equal(f.ledger.claim('dispatch_outbox', 100, 1000)?.executionId, first);
    assert.equal(f.ledger.claim('dispatch_outbox', 100, 1000), undefined, 'orphaned executions are never dispatched');
    f.reopen();
    assert.equal(f.ledger.get(identity)?.linkState, 'linked');
    assert.equal(f.ledger.get({ ...identity, callId: 'second' })?.linkState, 'orphaned');
    assert.equal(f.ledger.pair().linkSeq, 2);
  } finally { f.close(); }
});

test('both outboxes reclaim expired leases, reject stale acknowledgements and retain ack tombstones', () => {
  for (const outbox of ['dispatch_outbox', 'notification_outbox'] as const) {
    const f = fixture();
    try {
      const executionId = f.ledger.admit(identity, 'digest', f.createExecution).executionId;
      if (outbox === 'notification_outbox') {
        const item = f.ledger.enqueueNotification(executionId, 1, { outcome: 'succeeded' });
        assert.deepEqual(f.ledger.enqueueNotification(executionId, 1, { outcome: 'succeeded' }), item);
        assert.throws(() => f.ledger.enqueueNotification(executionId, 1, { outcome: 'failed' }), errorCode('notification_conflict'));
        assert.throws(() => f.store.transaction(() => {
          f.store.put('execution', executionId, { executionId, result: 'failed' });
          f.ledger.enqueueNotification(executionId, 2, { outcome: 'failed' }); throw new Error('crash');
        }), /crash/);
        assert.deepEqual(f.store.get('execution', executionId), { executionId });
      }
      const first = f.ledger.claim(outbox, 100, 1000)!;
      assert.equal(f.ledger.claim(outbox, 100, 1099), undefined);
      assert.equal(f.ledger.ack(outbox, first.id, 'wrong'), false);
      f.reopen();
      const retry = f.ledger.claim(outbox, 100, 1100)!;
      assert.notEqual(retry.claimToken, first.claimToken);
      assert.equal(f.ledger.ack(outbox, first.id, first.claimToken), false);
      assert.throws(() => f.store.transaction(() => { f.ledger.ack(outbox, retry.id, retry.claimToken); throw new Error('ack crash'); }), /ack crash/);
      assert.equal(f.store.get<OutboxItem>(outbox, retry.id)?.state, 'claimed');
      assert.equal(f.ledger.ack(outbox, retry.id, retry.claimToken), true);
      const acked = f.store.get(outbox, retry.id);
      assert.equal(f.ledger.ack(outbox, retry.id, retry.claimToken), true);
      assert.deepEqual(f.store.get(outbox, retry.id), acked);
      assert.equal(f.ledger.ack(outbox, 'missing', retry.claimToken), false);
      assert.equal(f.ledger.claim(outbox, 100, 10000), undefined);
      if (outbox === 'notification_outbox') f.ledger.enqueueNotification(executionId, 1, { outcome: 'succeeded' });
      else f.ledger.admit(identity, 'digest', f.createExecution);
      assert.equal(f.store.all(outbox).length, 1);
      assert.equal(f.ledger.claim(outbox, 100, 10000), undefined);
    } finally { f.close(); }
  }
});

test('reconciliation repairs mismatched restores without creating ids and blocks admission through repair', () => {
  const f = fixture();
  try {
    const executionId = f.ledger.admit(identity, 'digest', f.createExecution).executionId;
    f.reopen();
    assert.deepEqual(new ExecutionIdentityLedger(f.store, 'restored').pair(), { pairId: 'pair', linkSeq: 0 }, 'startup preserves the ledger pair for reconciliation');
    const durablePair = { pairId: 'restored', linkSeq: 8 };
    const restoredIdentity = { ...identity, callId: 'restored' };
    const durableLinks: DurableLink[] = [{ executionId: 'durable-only', linkState: 'linked', identity: restoredIdentity, identityKey: identityKey(restoredIdentity), commandDigest: 'digest' }];
    const plan = f.ledger.reconcile(durablePair, durableLinks);
    assert.equal(plan.admissionBlocked, true);
    assert.deepEqual(plan.actions.slice(0, 3), [
      { kind: 'mark_orphaned', side: 'durable', executionId: 'durable-only', outcome: 'unknown', unresolved: true },
      { kind: 'create_link_and_tracker', executionId }, { kind: 'mark_linked', executionId },
    ]);
    assert.throws(() => f.ledger.admit({ ...identity, callId: 'new' }, 'digest', f.createExecution), errorCode('reconciliation_required'));
    assert.throws(() => f.ledger.synchronizePair({ pairId: 'restored', linkSeq: 9 }), errorCode('reconciliation_required'));
    f.ledger.markLinked(executionId);
    const synchronization = plan.actions.at(-1)!;
    assert.equal(synchronization.kind, 'synchronize_pair');
    if (synchronization.kind !== 'synchronize_pair') throw new Error('Missing synchronization');
    f.ledger.synchronizePair(synchronization.pair);
    assert.throws(() => f.ledger.synchronizePair({ pairId: 'pair', linkSeq: 0 }), errorCode('reconciliation_required'));
    assert.throws(() => f.ledger.admit({ ...identity, callId: 'new' }, 'digest', f.createExecution), errorCode('reconciliation_required'));
    assert.deepEqual(f.ledger.reconcile(synchronization.pair, [
      { executionId, linkState: 'linked' }, { executionId: 'durable-only', linkState: 'orphaned' },
    ]), { admissionBlocked: false, actions: [] });
    assert.equal(f.store.all('execution').length, 1);
    assert.equal(f.ledger.admit({ ...identity, callId: 'new' }, 'digest', f.createExecution).status, 'new');
  } finally { f.close(); }
});

test('missing execution records are orphaned even when their identity records survive a restore', () => {
  const f = fixture();
  try {
    const executionId = f.ledger.admit(identity, 'digest', f.createExecution).executionId;
    f.ledger.markLinked(executionId);
    f.store.delete('execution', executionId);
    assert.equal(f.ledger.claim('dispatch_outbox', 100, 1000), undefined);
    assert.throws(() => f.ledger.markLinked(executionId), errorCode('execution_unknown'));
    const plan = f.ledger.reconcile(f.ledger.pair(), [{ executionId, linkState: 'linked' }]);
    assert.equal(plan.admissionBlocked, true);
    assert.deepEqual(plan.actions.slice(0, 2), ['ledger', 'durable'].map(side => ({ kind: 'mark_orphaned', side, executionId, outcome: 'unknown', unresolved: true })));
    assert.equal(plan.actions.some(action => action.kind === 'create_link_and_tracker'), false);
  } finally { f.close(); }
});

interface Model {
  identities: Map<string, { digest: string; executionId: string }>;
  dispatchAcked: Set<string>;
  receipts: Set<string>;
  notificationAcked: Set<string>;
}
type Real = ReturnType<typeof fixture>;
type Action = 'admit' | 'retry_same' | 'retry_different' | 'crash_execution' | 'crash_outbox' | 'notify' | 'ack_dispatch' | 'ack_notification' | 'reopen';

function assertModel(model: Model, real: Real): void {
  const records = real.store.all<{ executionId: string }>('execution');
  const identities = real.store.all<ExecutionIdentityRecord>('execution_identity');
  const dispatch = real.store.all<OutboxItem>('dispatch_outbox');
  assert.equal(records.length, model.identities.size);
  assert.equal(identities.length, model.identities.size);
  assert.equal(dispatch.length, model.identities.size);
  assert.equal(new Set(records.map(record => record.executionId)).size, records.length);
  for (const [key, expected] of model.identities) {
    const entry = real.ledger.get(key)!;
    assert.equal(entry.executionId, expected.executionId);
    assert.equal(entry.commandDigest, expected.digest);
    assert.ok(records.some(record => record.executionId === entry.executionId));
    const items = dispatch.filter(item => item.executionId === entry.executionId);
    assert.equal(items.length, 1);
    assert.equal(items[0]!.state, model.dispatchAcked.has(entry.executionId) ? 'acked' : 'pending');
  }
  const notifications = real.store.all<OutboxItem>('notification_outbox');
  assert.deepEqual(new Set(notifications.map(item => item.id)), model.receipts);
  for (const item of notifications) assert.equal(item.state, model.notificationAcked.has(item.id) ? 'acked' : 'pending');
}

class LedgerCommand implements fc.Command<Model, Real> {
  constructor(private readonly action: Action, private readonly slot: number, private readonly digest: string) {}
  check(): boolean { return true; }
  run(model: Model, real: Real): void {
    const current = { ...identity, callId: `call-${this.slot}` };
    const key = identityKey(current);
    const existing = model.identities.get(key);
    if (this.action === 'ack_dispatch' || this.action === 'ack_notification') {
      const outbox: Outbox = this.action === 'ack_dispatch' ? 'dispatch_outbox' : 'notification_outbox';
      const claimed = real.ledger.claim(outbox, 100, 1000);
      if (claimed) {
        assert.equal(real.ledger.ack(outbox, claimed.id, claimed.claimToken), true);
        const before = real.store.get(outbox, claimed.id);
        assert.equal(real.ledger.ack(outbox, claimed.id, claimed.claimToken), true);
        assert.deepEqual(real.store.get(outbox, claimed.id), before);
        if (outbox === 'dispatch_outbox') model.dispatchAcked.add(claimed.executionId);
        else model.notificationAcked.add(claimed.id);
      }
    } else if (this.action === 'notify') {
      if (existing) {
        const revision = Number(this.digest);
        const receipt = real.ledger.enqueueNotification(existing.executionId, revision, { revision });
        model.receipts.add(receipt.id);
      }
    } else if (this.action === 'reopen') {
      real.reopen();
      for (const link of real.ledger.links()) if (link.linkState === 'pending') real.ledger.markLinked(link.executionId);
      assert.equal(real.ledger.reconcile(real.ledger.pair(), real.ledger.links().map(link => ({ executionId: link.executionId, linkState: 'linked' }))).admissionBlocked, false);
    } else {
      const digest = this.action === 'retry_same' ? existing?.digest ?? this.digest
        : this.action === 'retry_different' && existing ? `${existing.digest}:different` : this.digest;
      let creates = 0;
      const create = () => {
        creates++;
        const executionId = real.createExecution();
        if (this.action === 'crash_execution') throw new Error('injected crash');
        return executionId;
      };
      if (existing && existing.digest !== digest) {
        assert.throws(() => real.ledger.admit(current, digest, create), errorCode('identity_conflict'));
        assert.equal(creates, 0);
      } else if (this.action.startsWith('crash_') && !existing) {
        if (this.action === 'crash_outbox') real.crashAfterOutbox('injected crash');
        assert.throws(() => real.ledger.admit(current, digest, create), /injected crash/);
      } else {
        const admitted = real.ledger.admit(current, digest, create);
        assert.equal(admitted.status, existing ? 'existing' : 'new');
        assert.equal(creates, existing ? 0 : 1);
        if (existing) assert.equal(admitted.executionId, existing.executionId);
        else model.identities.set(key, { digest, executionId: admitted.executionId });
      }
    }
    assertModel(model, real);
  }
  toString(): string { return `${this.action}(identity=${this.slot}, digest=${this.digest})`; }
}

test('P29 ledger: model-based admission, rollback, replay, conflicts, outboxes and acknowledgement', () => {
  const commands = fc.commands([
    fc.tuple(fc.constantFrom<Action>('admit', 'retry_same', 'retry_different', 'crash_execution', 'crash_outbox', 'notify', 'ack_dispatch', 'ack_notification', 'reopen'), fc.integer({ min: 0, max: 4 }), fc.integer({ min: 0, max: 3 }))
      .map(([action, slot, digest]) => new LedgerCommand(action, slot, String(digest))),
  ], { maxCommands: 80 });
  fc.assert(fc.property(commands, sequence => {
    const real = fixture();
    try {
      const model: Model = { identities: new Map(), dispatchAcked: new Set(), receipts: new Set(), notificationAcked: new Set() };
      fc.modelRun(() => ({ model, real }), sequence);
    } finally { real.close(); }
  }), { seed: 290032, numRuns: 100 });
});

test('reconciliation properties: ids are conserved, all links resolve, checkpoints are monotonic and repair converges', () => {
  const ledgerArbitrary = fc.uniqueArray(fc.record({ executionId: fc.integer({ min: 0, max: 15 }).map(String), linkState: fc.constantFrom<LedgerLink['linkState']>('pending', 'linked', 'orphaned'), executionExists: fc.boolean() }), { selector: link => link.executionId, maxLength: 16 });
  const durableArbitrary = fc.uniqueArray(fc.record({ executionId: fc.integer({ min: 0, max: 15 }).map(String), linkState: fc.constantFrom<DurableLink['linkState']>('linked', 'orphaned') }), { selector: link => link.executionId, maxLength: 16 });
  const pairArbitrary = fc.record({ pairId: fc.constantFrom('pair-a', 'pair-b'), linkSeq: fc.integer({ min: 0, max: 1000 }) });
  fc.assert(fc.property(ledgerArbitrary, durableArbitrary, pairArbitrary, pairArbitrary, (ledgerLinks, durableLinks, ledgerPair, durablePair) => {
    const input = { ledgerLinks, durableLinks, ledgerPair, durablePair };
    const before = canonicalJson(input);
    const plan = planReconciliation(input);
    assert.equal(canonicalJson(input), before);
    assert.deepEqual(plan, planReconciliation({ ...input, ledgerLinks: [...ledgerLinks].reverse(), durableLinks: [...durableLinks].reverse() }));
    const allIds = new Set([...ledgerLinks, ...durableLinks].map(link => link.executionId));
    const ledger = new Map(ledgerLinks.map(link => [link.executionId, { ...link }]));
    const durable = new Map(durableLinks.map(link => [link.executionId, { ...link }]));
    let repairedLedgerPair: DurablePair = ledgerPair;
    let repairedDurablePair: DurablePair = durablePair;
    for (const action of plan.actions) {
      if ('executionId' in action) assert.ok(allIds.has(action.executionId), 'reconciliation never allocates execution ids');
      switch (action.kind) {
        case 'create_link_and_tracker':
          assert.equal(ledger.get(action.executionId)!.executionExists, true);
          durable.set(action.executionId, { executionId: action.executionId, linkState: 'linked' });
          break;
        case 'mark_linked': ledger.get(action.executionId)!.linkState = 'linked'; break;
        case 'mark_orphaned':
          assert.equal(action.outcome, 'unknown'); assert.equal(action.unresolved, true);
          if (action.side === 'ledger') ledger.get(action.executionId)!.linkState = 'orphaned';
          else durable.get(action.executionId)!.linkState = 'orphaned';
          break;
        case 'synchronize_pair':
          assert.ok(action.pair.linkSeq >= Math.max(ledgerPair.linkSeq, durablePair.linkSeq));
          assert.equal(action.pair.pairId, ledgerPair.pairId);
          repairedLedgerPair = repairedDurablePair = action.pair;
          break;
      }
    }
    for (const link of ledger.values()) {
      assert.ok(link.linkState === 'linked' || link.linkState === 'orphaned');
      if (link.linkState === 'linked') assert.equal(durable.get(link.executionId)?.linkState, 'linked');
    }
    for (const link of durable.values()) if (!ledger.has(link.executionId)) assert.equal(link.linkState, 'orphaned');
    assert.deepEqual(planReconciliation({ ledgerPair: repairedLedgerPair, durablePair: repairedDurablePair, ledgerLinks: [...ledger.values()], durableLinks: [...durable.values()] }), { admissionBlocked: false, actions: [] });
    assert.equal(plan.admissionBlocked, plan.actions.length > 0);
  }), { seed: 290007, numRuns: 200 });
});

test('receipt identity ignores display fields added by later releases', async () => {
  const { receiptCore } = await import('../src/host/execution-identity.js');
  const old = { receiptId: 'receipt:e:1', outcome: 'succeeded', artifacts: [{ artifactId: 'a', version: 1 }], report: { status: 'succeeded', success: true, summary: 'x' } };
  const next = { ...old, artifacts: [{ artifactId: 'a', version: 1, path: '/aimo/artifacts/a/1/capture.png', name: 'capture.png' }], report: { ...old.report, summary: 'y' } };
  assert.deepEqual(receiptCore(old), receiptCore(next));
  assert.notDeepEqual(receiptCore(old), receiptCore({ ...old, outcome: 'failed' }));
});

test('a receipt that gains a generation field still matches the recorded settlement', async () => {
  const { sameReceipt } = await import('../src/host/execution-identity.js');
  const recorded = { receiptId: 'receipt:e:1', outcome: 'succeeded', artifacts: [] };
  assert.equal(sameReceipt(recorded, { ...recorded, generation: 7 }), true);
  assert.equal(sameReceipt({ ...recorded, generation: 6 }, { ...recorded, generation: 7 }), false);
  assert.equal(sameReceipt(recorded, { ...recorded, outcome: 'failed' }), false);
});
