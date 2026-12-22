// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { defineDoc } from '../../../packages/durable-host/test/pi-support.js';
import { BACKGROUND_CONTEXT } from '../../../packages/durable-host/test/pi-support.js';
import { context, fixture } from './host-l0-fixture.js';
import { HostOutboxWorker } from '../src/host/outbox-worker.js';
import { HostExecutionLinksDoc, HostLinkIndexDoc, HostPairDoc, HostUnresolvedDoc, HostExecutionIntentsDoc } from '../src/host/durable-links.js';
import type { AdmissionBoundary } from '../src/host/link-reconciler.js';
import { identityKey } from '../src/host/execution-identity.js';
import type { ExecutionRecord } from '../src/records.js';

const ReceiptProofDoc = defineDoc<{ receipts: Record<string, { state: string; entryId: number }> }>({ checkpointWhen: () => false,
  kind: 'aimo.receipts', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ receipts: {} }),
});

const boundaries: AdmissionBoundary[] = ['after_admission', 'after_link_creation', 'before_ledger_ack'];
for (const boundary of boundaries) test(`P29 restart after ${boundary} creates one execution, tracker, host effect and receipt`, async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 32 }), async ordinal => {
    const f = await fixture();
    try {
      const callId = ordinal === 0 ? 'outer' : `outer#${ordinal}`;
      f.setCrash(boundary);
      await assert.rejects(f.admit(callId), /crash:/);
      assert.equal(f.creates, 1);
      const original = f.ledger.links()[0]!.executionId;
      const intentDocument = await f.session.snapshot(HostExecutionIntentsDoc, f.conversation.id, BACKGROUND_CONTEXT);
      assert.equal(Object.keys(intentDocument?.intents ?? {}).length, 1);
      assert.equal(Object.values(intentDocument!.intents)[0]!.callId, callId);
      await f.reopen();
      assert.equal(f.ledger.reconciliationRequired, false);
      assert.equal(f.ledger.links()[0]!.linkState, 'linked');
      assert.equal((await f.bridge.read()).links.length, 1);
      const retry = await f.admit(callId);
      assert.equal(retry.ok, true);
      if (retry.ok) assert.equal(retry.value.executionId, original);
      const tasks = await f.memory.scanTasks({}, 100, undefined, BACKGROUND_CONTEXT);
      assert.equal(tasks.items.length, 1);
      assert.equal(tasks.items[0]!.background, true);
      assert.equal(tasks.items[0]!.owner, undefined);
      assert.equal(tasks.items[0]!.conversationId, f.conversation.id);
      let effects = 0;
      let notificationCrash = true;
      const worker = new HostOutboxWorker(f.store, f.ledger, {
        submit(record) {
          effects++;
          record.sent = true; record.snapshot.dispatchState = 'terminal'; record.snapshot.outcome = 'succeeded';
          record.snapshot.revision = 1; record.snapshot.resultCompleteness = 'complete';
          record.result = { snapshot: record.snapshot, report: null, sourceEvidence: 'host_return' } as never;
          f.store.put('execution', record.submit.executionId, record);
        }, control() {},
      }, {
        authorizeDispatch: () => true,
        settlement: record => record.result ? { revision: record.snapshot.revision,
          receipt: { receiptId: `receipt:${record.submit.executionId}:${record.snapshot.revision}`, outcome: record.snapshot.outcome } } : undefined,
        async deliverReceipt(item) {
          await f.session.commit(async tx => {
            const receipts = await tx.doc(ReceiptProofDoc, f.conversation.id);
            if (!receipts.receipts[item.id]) {
              const entry = await tx.appendEntry(f.conversation.id, { kind: 'aimo.receipt', data: item.payload });
              receipts.receipts[item.id] = { state: 'written', entryId: entry.id };
            }
          }, BACKGROUND_CONTEXT);
          assert.equal(await f.bridge.receiptCommitted(item.id), true);
          if (notificationCrash) { notificationCrash = false; throw new Error('crash before notification acknowledgement'); }
        },
      }, error => { throw error; });
      await worker.drain();
      assert.ok(f.store.get('host_receipt_delivery_failure', `receipt:${original}:1`));
      const item = f.store.all<{ id: string }>('notification_outbox')[0]!;
      const notification = f.store.get<Record<string, unknown>>('notification_outbox', item.id)!;
      f.store.put('notification_outbox', item.id, { ...notification, claimUntil: 0 });
      await worker.drain(); await worker.drain();
      assert.equal(effects, 1);
      const entries = await f.memory.scanEntries({ conversationId: f.conversation.id }, 100, undefined, BACKGROUND_CONTEXT);
      assert.equal(entries.items.filter(entry => entry.kind === 'aimo.receipt').length, 1);
      assert.equal(f.store.all<{ state: string }>('notification_outbox')[0]!.state, 'acked');
      assert.equal(f.creates, 1);
    } finally { await f.close(); }
  }), { seed: 290400 + boundaries.indexOf(boundary), numRuns: 12 });
});

test('mismatched restore conserves ids, marks orphaned Durable links unknown and blocks new admission until convergence', async () => {
  const f = await fixture();
  try {
    await f.admit('first');
    const executionId = f.ledger.links()[0]!.executionId;
    await f.session.commit(async tx => {
      const pair = await tx.doc(HostPairDoc); pair.pairId = 'foreign-restore'; pair.linkSeq += 10;
      const links = await tx.doc(HostExecutionLinksDoc, f.conversation.id);
      const identity = { ...context, taskId: 'restored-task', callId: 'restored-call' };
      links.links['durable-only'] = { ...links.links[executionId]!, executionId: 'durable-only', identity, identityKey: identityKey(identity) };
      const index = await tx.doc(HostLinkIndexDoc); index.conversations['durable-only'] = f.conversation.id;
      delete links.links[executionId]; delete index.conversations[executionId];
    }, BACKGROUND_CONTEXT);
    const before = new Set(f.store.all<ExecutionRecord>('execution').map(record => record.submit.executionId));
    f.ledger.blockAdmission();
    assert.throws(() => f.ledger.admit({ ...context, taskId: 'task', callId: 'blocked' }, 'digest', () => { throw new Error('Must not allocate'); }), /blocked/);
    await f.reconciler.reconcile();
    assert.equal(f.creates, 1);
    assert.deepEqual(new Set(f.store.all<ExecutionRecord>('execution').map(record => record.submit.executionId)), before);
    const durable = await f.bridge.read();
    assert.deepEqual(durable.pair, f.ledger.pair());
    assert.equal(durable.links.find(link => link.executionId === 'durable-only')?.linkState, 'orphaned');
    const document = await f.session.snapshot(HostExecutionLinksDoc, f.conversation.id, BACKGROUND_CONTEXT);
    assert.equal(document?.links['durable-only']?.outcome, 'unknown');
    assert.equal(document?.links['durable-only']?.unresolved, true);
    assert.equal(f.ledger.reconciliationRequired, false);
    assert.equal((await f.memory.scanTasks({}, 100, undefined, BACKGROUND_CONTEXT)).items.length, 1);
    const unresolved = await f.session.snapshot(HostUnresolvedDoc, f.conversation.id, BACKGROUND_CONTEXT);
    assert.equal(unresolved?.executions.find(execution => execution.executionId === 'durable-only')?.outcome, 'unknown');
  } finally { await f.close(); }
});

test('startup repairs aborted admission and a codemode attempt missing its final journal write without replay', async () => {
  const f = await fixture();
  try {
    f.setCrash('after_admission');
    await assert.rejects(f.admit('outer#1'), /crash:/);
    const key = f.ledger.links()[0]!.identityKey;
    f.store.put('aimo.codemode_calls', 'outer', { state: 'started', attempts: [{ callId: 'outer#1', state: 'running', identityKey: key }] });
    await f.reopen();
    await f.reconciler.reconcile(); await f.reconciler.reconcile();
    assert.equal((await f.memory.scanTasks({}, 100, undefined, BACKGROUND_CONTEXT)).items.length, 1);
    assert.equal(f.ledger.get(key)?.linkState, 'linked');
    assert.equal(f.creates, 1);
    const controller = new AbortController(); controller.abort();
    const rejected = await f.admission.prepare({ ...context, signal: controller.signal }, { taskId: 'task', callId: 'outer#2' },
      { targetRef: 'target', call: { kind: 'operation', name: 'read', version: '1' } });
    assert.equal(rejected.ok, false); assert.equal(f.creates, 1);
  } finally { await f.close(); }
});

test('SQL identity columns reject duplicate execution identifiers independently of application checks', async () => {
  const f = await fixture();
  try {
    await f.admit();
    const link = f.ledger.links()[0]!;
    assert.throws(() => f.store.put('execution_identity', 'second-key', { ...link, identityKey: 'second-key' }), /UNIQUE/);
    assert.equal(f.store.get('execution_identity', 'second-key'), undefined);
    const rows = f.store.db.prepare('SELECT * FROM host_execution_identity').all();
    assert.equal(rows.length, 1); assert.equal(rows[0]!.identity_key, link.identityKey);
  } finally { await f.close(); }
});

test('dispatch-intent crash queries the original execution and never sends another mutation', async () => {
  const f = await fixture();
  try {
    await f.admit();
    let sends = 0, queries = 0;
    const worker = new HostOutboxWorker(f.store, f.ledger, {
      submit(record) { sends++; record.sent = true; f.store.put('execution', record.submit.executionId, record); throw new Error('crash after dispatch intent'); },
      control(_record, cancel) { assert.equal(cancel, false); queries++; },
    }, { authorizeDispatch: () => true, settlement: () => undefined, deliverReceipt: async () => {} }, () => {});
    await assert.rejects(worker.drain(), /dispatch intent/);
    const item = f.store.all<import('../src/host/execution-identity.js').OutboxItem>('dispatch_outbox')[0]!;
    f.store.put('dispatch_outbox', item.id, { ...item, claimUntil: 0 });
    await worker.drain(); await worker.drain();
    assert.equal(sends, 1); assert.equal(queries, 1); assert.equal(f.creates, 1);
    assert.equal(f.store.all<{ state: string }>('dispatch_outbox')[0]!.state, 'acked');
  } finally { await f.close(); }
});

test('dispatch outbox rechecks authorization and skips revoked work without starving other executions', async () => {
  const f = await fixture();
  try {
    await f.admit('revoked'); await f.admit('allowed');
    const [revoked, allowed] = f.ledger.links().map(link => link.executionId);
    const sent: string[] = [];
    const worker = new HostOutboxWorker(f.store, f.ledger, {
      submit(record) { sent.push(record.submit.executionId); record.sent = true; f.store.put('execution', record.submit.executionId, record); }, control() {},
    }, { authorizeDispatch: async record => record.submit.executionId !== revoked, settlement: () => undefined, deliverReceipt: async () => {} }, () => {});
    await worker.drain(); assert.deepEqual(sent, [allowed]);
    assert.equal(f.store.get<ExecutionRecord>('execution', revoked!)!.sent, false);
  } finally { await f.close(); }
});

test('a refused dispatch is retried until its deadline, then settles through the gateway instead of being reclaimed forever', async () => {
  const f = await fixture();
  try {
    await f.admit('refused');
    const [refused] = f.ledger.links().map(link => link.executionId);
    const submitted: string[] = [];
    const worker = new HostOutboxWorker(f.store, f.ledger, { submit(record) { submitted.push(record.submit.executionId); }, control() {} },
      { authorizeDispatch: () => false, settlement: () => undefined, deliverReceipt: async () => {} }, () => {});
    await worker.drain();
    assert.deepEqual(submitted, []);
    assert.equal(f.store.get<{ state: string }>('dispatch_outbox', refused!)!.state, 'claimed');
    const record = f.store.get<ExecutionRecord>('execution', refused!)!;
    record.submit.deadlineUtc = new Date(Date.now() - 1).toISOString();
    f.store.put('execution', refused!, record);
    const claimed = f.store.get<{ claimUntil: number }>('dispatch_outbox', refused!)!;
    f.store.put('dispatch_outbox', refused!, { ...claimed, claimUntil: 0 });
    await worker.drain();
    assert.deepEqual(submitted, [refused]);
    assert.equal(f.store.get<{ state: string }>('dispatch_outbox', refused!)!.state, 'acked');
  } finally { await f.close(); }
});

test('result and notification outbox roll back together if settlement enqueue fails', async () => {
  const f = await fixture();
  try {
    await f.admit();
    const executionId = f.ledger.links()[0]!.executionId;
    const before = f.store.get<ExecutionRecord>('execution', executionId)!;
    assert.throws(() => f.ledger.settle(executionId, -1, { outcome: 'succeeded' }, () => {
      f.store.put('execution', executionId, { ...before, sent: true });
    }), /Invalid settlement/);
    assert.deepEqual(f.store.get('execution', executionId), before);
    assert.equal(f.store.all('notification_outbox').length, 0);
  } finally { await f.close(); }
});

test('periodic reconciliation repairs aged pending links without a tool replay', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const f = await fixture();
  try {
    f.setCrash('after_admission');
    await assert.rejects(f.admit('periodic#1'), /crash:/);
    t.mock.timers.tick(30_000);
    for (let attempt = 0; attempt < 50 && f.ledger.links()[0]!.linkState === 'pending'; attempt++) {
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    assert.equal(f.ledger.links()[0]!.linkState, 'linked');
    assert.equal((await f.memory.scanTasks({}, 100, undefined, BACKGROUND_CONTEXT)).items.length, 1);
    assert.equal(f.creates, 1); assert.deepEqual(f.errors, []);
  } finally { await f.close(); t.mock.timers.reset(); }
});
