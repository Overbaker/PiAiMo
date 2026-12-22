// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { OutboxItem } from '../src/host/execution-identity.js';
import { ExecutionLinkReconciler } from '../src/host/link-reconciler.js';
import { DurableExecutionLinks } from '../src/host/durable-links.js';
import { HostOutboxWorker } from '../src/host/outbox-worker.js';
import { fixture } from './host-l0-fixture.js';
import { runtimeFixture, context, ctx } from '../../../packages/durable-host/test/durable-runtime-fixture.js';
import { commitWrites, MemoryStorage, type StorageWrite } from '../../../packages/durable-host/test/pi-support.js';
import { RuntimeLinks, RuntimeReceipts } from '../../../packages/durable-host/src/runtime/documents.js';

async function until(condition: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await condition()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('Tracker did not settle');
}

test('Durable-only restore after terminal tracker revision 1 requeues acknowledged revision 2 with its original identity', async () => {
  const f = await fixture();
  const memory = new MemoryStorage();
  const commits: (readonly StorageWrite[])[] = [];
  const commit = memory.commit.bind(memory);
  memory.commit = async (batches, receive, context) => {
    return commit(batches, (index, seq) => { commits.push(structuredClone(batches[index]!)); receive(index, seq); }, context);
  };
  let runtime = await runtimeFixture('stopped', memory);
  let reconciler: ExecutionLinkReconciler | undefined;
  try {
    const executionId = f.ledger.admit({ ...context, taskId: 'task', callId: 'restore' }, 'digest', () => {
      f.store.put('execution', 'execution', { submit: { executionId: 'execution' } }); return 'execution';
    }).executionId;
    runtime.records.set(executionId, { executionId, targetRef: 'target', incarnation: 'incarnation', identityKey: 'identity', commandDigest: 'digest', linkState: 'linked',
      progress: { stage: 'running', elapsedMs: 0, lastObservedAt: new Date(0).toISOString(), uiThread: 'unknown' } });
    const bridge = () => new DurableExecutionLinks(runtime.harness, runtime.tracker, () => 'target', () => runtime.root.id, () => ctx);
    let durable = bridge();
    reconciler = new ExecutionLinkReconciler(f.ledger, durable, error => { throw error; });
    await reconciler.reconcile();
    runtime.harness.resume();
    const first = runtime.settle(executionId, 1);
    first.outcome = 'unknown';
    f.ledger.enqueueNotification(executionId, 1, first as never);
    await until(async () => (await memory.scanTasks({ kind: 'aimo.host-execution' }, 100, undefined, ctx)).items[0]?.state.status === 'terminal');
    const worker = () => new HostOutboxWorker(f.store, f.ledger, { submit() {}, control() {} }, {
      authorizeDispatch: () => false, settlement: () => undefined,
      deliverReceipt: async item => {
        const revision = Number(item.id.split(':').at(-1));
        await runtime.receipts.deliver(context, item.executionId, revision, item.payload as never);
      },
    }, error => { throw error; });
    await worker().drain();
    assert.equal(f.store.get<OutboxItem>('notification_outbox', first.receiptId)?.state, 'acked');
    const backup = structuredClone(commits);
    const second = runtime.settle(executionId, 2);
    f.ledger.enqueueNotification(executionId, 2, second as never);
    await worker().drain();
    assert.equal(f.store.get<OutboxItem>('notification_outbox', second.receiptId)?.state, 'acked');
    assert.ok(await durable.receiptCommitted(second.receiptId));
    const latest = structuredClone(runtime.records.get(executionId)!);
    await reconciler.close(); await runtime.close();
    const restored = new MemoryStorage();
    for (const writes of backup) await commitWrites(restored, writes, ctx);
    runtime = await runtimeFixture('stopped', restored);
    runtime.records.set(executionId, latest);
    durable = bridge();
    reconciler = new ExecutionLinkReconciler(f.ledger, durable, error => { throw error; });
    assert.equal((await restored.scanTasks({ kind: 'aimo.host-execution' }, 100, undefined, ctx)).items[0]?.state.status, 'terminal');
    assert.equal((await runtime.harness.snapshot(RuntimeLinks, runtime.root.id, ctx))!.links[executionId]!.settlementRevision, 1);
    assert.equal(await durable.receiptCommitted(second.receiptId), false);
    await reconciler.start();
    assert.equal(f.store.get<OutboxItem>('notification_outbox', first.receiptId)?.state, 'acked');
    assert.equal(f.store.get<OutboxItem>('notification_outbox', second.receiptId)?.state, 'pending');
    await worker().drain(); await reconciler.reconcile(); await worker().drain();
    const receipts = await runtime.harness.snapshot(RuntimeReceipts, runtime.root.id, ctx);
    assert.deepEqual(Object.keys(receipts!.receipts).sort(), [first.receiptId, second.receiptId]);
    assert.equal(receipts!.receipts[second.receiptId]!.state, 'written');
    const entries = await restored.scanEntries({ conversationId: runtime.root.id, kind: 'aimo.receipt' }, 100, undefined, ctx);
    assert.equal(entries.items.length, 2);
    assert.equal(f.store.all('notification_outbox').length, 2);
    assert.equal(f.store.get<OutboxItem>('notification_outbox', second.receiptId)?.state, 'acked');
    assert.equal((await restored.scanTasks({ kind: 'aimo.host-execution' }, 100, undefined, ctx)).items.length, 1);
    assert.equal(f.store.all('execution').length, 1);
    assert.equal(runtime.faux.state.callCount, 0);
  } finally { await reconciler?.close(); await runtime.close(); await f.close(); }
});
