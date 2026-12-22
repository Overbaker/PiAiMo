// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { context, fixture, actor } from './host-l0-fixture.js';
import { HostExecutionService } from '../src/host/execution-service.js';
import { createSettlementWait } from '../src/host/execution-notifications.js';
import { ConversationGate } from '../src/host/conversation-gate.js';
import type { ExecutionRecord } from '../src/records.js';

const value = <T>(result: import('@aimo/host-api').HostResult<T>) => { assert.ok(result.ok); if (!result.ok) throw new Error(result.error.message); return result.value; };

async function waitFixture() {
  const f = await fixture();
  const service = new HostExecutionService(f.store, f.ledger, f.authority, {
    getExecutionResult(_actor, id) { const record = f.store.get<ExecutionRecord>('execution', id)!; return record.result ?? { snapshot: record.snapshot, report: null, sourceEvidence: 'unresolved' }; },
  }, {
    wait() { throw new Error('The legacy deadline wait must not run.'); },
    async reconcile(id) { return f.store.get<ExecutionRecord>('execution', id)!.result!; },
    control() {},
  }, () => actor, Date.now, async () => true, createSettlementWait(f.store));
  const settle = (id: string, outcome: 'succeeded' | 'cancelled' = 'succeeded') => {
    const record = f.store.get<ExecutionRecord>('execution', id)!;
    record.snapshot = { ...record.snapshot, dispatchState: 'terminal', outcome, revision: 1, resultCompleteness: 'complete' };
    record.result = { snapshot: record.snapshot, report: null, sourceEvidence: 'router_response' };
    f.store.put('execution', id, record); f.store.events.emit(context.conversationId);
  };
  return { ...f, service, settle };
}

test('wait any returns ready receipts and pending ids; wait all is bounded and cleans up abort listeners', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const f = await waitFixture();
  try {
    await f.admit('first'); await f.admit('second');
    const [first, second] = f.ledger.links().map(link => link.executionId);
    const record = f.store.get<ExecutionRecord>('execution', second!)!;
    record.submit.deadlineUtc = new Date(Date.now() + 10 * 60_000).toISOString();
    f.store.put('execution', second!, record);
    const any = f.service.wait(context, [first!, second!], 'any');
    await new Promise<void>(resolve => setImmediate(resolve));
    f.settle(first!);
    assert.deepEqual(value(await any).pendingExecutionIds, [second]);
    let resolved = false;
    const all = f.service.wait(context, [first!, second!], 'all').then(result => { resolved = true; return result; });
    await new Promise<void>(resolve => setImmediate(resolve));
    // `second` was never sent, so the wait returns after the unsent grace instead of the full bound.
    t.mock.timers.tick(14_999);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(resolved, false);
    t.mock.timers.tick(1);
    const bounded = value(await all);
    assert.deepEqual(bounded.pendingExecutionIds, [second]);
    assert.equal(bounded.statuses?.[second!]!.stage, 'admitted');
    f.settle(second!); assert.deepEqual(value(await f.service.wait(context, [first!, second!])).pendingExecutionIds, []);
    assert.equal(f.store.events.listenerCount(context.conversationId), 0);
    await f.admit('third'); const third = f.ledger.links()[2]!.executionId;
    const controller = new AbortController();
    const aborted = f.service.wait({ ...context, signal: controller.signal }, [third]);
    await new Promise<void>(resolve => setImmediate(resolve)); controller.abort(new Error('user stopped wait'));
    await assert.rejects(aborted, /user stopped wait/);
    assert.equal(f.store.events.listenerCount(context.conversationId), 0);
    assert.equal(f.store.get<ExecutionRecord>('execution', third)!.cancelRequested, false);
  } finally { await f.close(); t.mock.timers.reset(); }
});

test('P07 cancellation requests never invent termination evidence', async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 10 }), fc.boolean(), async (retries, settled) => {
    const f = await waitFixture();
    try {
      await f.admit(); const id = f.ledger.links()[0]!.executionId;
      if (settled) f.settle(id);
      for (let i = 0; i < retries; i++) {
        const result = value(await f.service.cancel(context, [id]));
        assert.equal(result[id]!.cancelState, settled ? 'already_settled' : 'requested');
        const record = f.store.get<ExecutionRecord>('execution', id)!;
        assert.equal(record.snapshot.outcome, settled ? 'succeeded' : 'unknown');
        assert.equal(record.snapshot.dispatchState, settled ? 'terminal' : 'pending');
      }
      if (!settled) {
        f.settle(id, 'cancelled');
        assert.equal(value(await f.service.status(context, [id]))[id]!.outcome, 'cancelled');
      }
    } finally { await f.close(); }
  }), { seed: 70505, numRuns: 24 });
});

for (const mode of ['any', 'all'] as const) {
  for (const reason of ['execution_unresolved', 'transport', 'deadline'] as const) {
    test(`wait ${mode} returns an unresolved receipt for ${reason}, without requiring a terminal result`, async () => {
      const f = await waitFixture();
      try {
        await f.admit();
        const id = f.ledger.links()[0]!.executionId;
        const record = f.store.get<ExecutionRecord>('execution', id)!;
        record.snapshot.dispatchState = 'dispatch_intent';
        if (reason === 'deadline') record.submit.deadlineUtc = new Date(Date.now() - 20 * 60_000).toISOString();
        else record.snapshot.error = { code: reason === 'transport' ? 'connection_lost' : reason, category: reason === 'transport' ? 'transport' : 'execution',
          message: 'Connector stage=result_delivery, cause=router_refusal, RouterError(RunNotFound)', retryPolicy: 'reconcile_first', traceId: 'trace' };
        f.store.put('execution', id, record);
        const result = value(await f.service.wait(context, [id], mode));
        assert.deepEqual(result.pendingExecutionIds, []);
        const receipt = result.receipts[id]!;
        assert.equal(receipt.outcome, 'unknown');
        assert.equal(receipt.report.unresolved, true);
        assert.match(String(receipt.report.guidance), /Reconcile.*once.*read-only.*report.*person/);
        assert.equal(result.statuses?.[id]?.outcome, 'unknown');
        assert.equal(value(await f.service.get(context, id)).settlementRevision, undefined);
        assert.equal(value(await f.service.cancel(context, [id]))[id]?.cancelState, 'requested');
        assert.equal(f.store.get<ExecutionRecord>('execution', id)!.snapshot.dispatchState, 'dispatch_intent');
        assert.equal(f.store.events.listenerCount(context.conversationId), 0);
      } finally { await f.close(); }
    });
  }

  test(`wait ${mode} observes an unresolved error delivered while waiting`, async () => {
    const f = await waitFixture();
    try {
      await f.admit(); const id = f.ledger.links()[0]!.executionId;
      const waiting = f.service.wait(context, [id], mode);
      await new Promise<void>(resolve => setImmediate(resolve));
      const record = f.store.get<ExecutionRecord>('execution', id)!;
      record.snapshot.error = { code: 'execution_unresolved', category: 'execution', message: 'RunNotFound', retryPolicy: 'reconcile_first', traceId: 'trace' };
      f.store.put('execution', id, record); f.store.events.emit(context.conversationId);
      assert.equal(value(await waiting).receipts[id]?.outcome, 'unknown');
      assert.equal(f.store.events.listenerCount(context.conversationId), 0);
    } finally { await f.close(); }
  });

  test(`wait ${mode} returns within 120 seconds for an unknown execution without failure evidence`, async t => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
    const f = await waitFixture();
    try {
      await f.admit(); const id = f.ledger.links()[0]!.executionId;
      const record = f.store.get<ExecutionRecord>('execution', id)!;
      record.submit.deadlineUtc = new Date(Date.now() + 10 * 60_000).toISOString();
      f.store.put('execution', id, record);
      const waiting = f.service.wait(context, [id], mode);
      await new Promise<void>(resolve => setImmediate(resolve));
      t.mock.timers.tick(120_000);
      const result = value(await waiting);
      assert.deepEqual(result.pendingExecutionIds, [id]);
      assert.deepEqual(result.receipts, {});
      assert.equal(result.statuses?.[id]?.stage, 'admitted');
      assert.equal(f.store.events.listenerCount(context.conversationId), 0);
      assert.equal(f.store.get<ExecutionRecord>('execution', id)!.cancelRequested, false);
    } finally { await f.close(); t.mock.timers.reset(); }
  });
}

test('wait all completes with mixed settled and unresolved executions, and deadline passage wakes an existing waiter', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const f = await waitFixture();
  try {
    await f.admit('settled'); await f.admit('unresolved');
    const [first, second] = f.ledger.links().map(link => link.executionId);
    f.settle(first!);
    const waiting = f.service.wait(context, [first!, second!], 'all');
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(60_000);
    const result = value(await waiting);
    assert.equal(result.receipts[first!]?.outcome, 'succeeded');
    assert.equal(result.receipts[second!]?.outcome, 'unknown');
    assert.deepEqual(result.pendingExecutionIds, []);
    assert.equal(f.store.events.listenerCount(context.conversationId), 0);
  } finally { await f.close(); t.mock.timers.reset(); }
});

test('wait any returns an unresolved receipt immediately while other awaited executions remain pending', async () => {
  const f = await waitFixture();
  try {
    await f.admit('unresolved'); await f.admit('pending');
    const [first, second] = f.ledger.links().map(link => link.executionId);
    const record = f.store.get<ExecutionRecord>('execution', first!)!;
    record.snapshot.error = { code: 'execution_unresolved', category: 'execution', message: 'RunNotFound', retryPolicy: 'reconcile_first', traceId: 'trace' };
    f.store.put('execution', first!, record);
    const result = value(await f.service.wait(context, [first!, second!], 'any'));
    assert.equal(result.receipts[first!]?.outcome, 'unknown');
    assert.deepEqual(result.pendingExecutionIds, [second]);
    assert.equal(result.statuses?.[second!]?.stage, 'admitted');
    assert.equal(f.store.events.listenerCount(context.conversationId), 0);
  } finally { await f.close(); }
});

test('aborting a gate waiter releases its position after the preceding owner and never overlaps owners', async () => {
  const gate = new ConversationGate();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let active = 0;
  const first = gate.run(context, async () => { active++; await hold; active--; });
  const controller = new AbortController();
  const second = gate.run({ ...context, signal: controller.signal }, async () => { throw new Error('Aborted work must not start.'); });
  controller.abort(new Error('stop'));
  await assert.rejects(second, /stop/);
  const third = gate.run(context, async () => { assert.equal(active, 0); });
  release(); await Promise.all([first, third]);
});

test('P07 an unsent cancelled execution settles through the gateway as not dispatched; a sent one re-sends only the cancellation request', async () => {
  const { HostOutboxWorker } = await import('../src/host/outbox-worker.js');
  const f = await waitFixture();
  try {
    await f.admit('queued'); await f.admit('sent');
    const [queued, sent] = f.ledger.links().map(link => link.executionId);
    const record = f.store.get<ExecutionRecord>('execution', sent!)!; record.sent = true;
    f.store.put('execution', sent!, record);
    value(await f.service.cancel(context, [queued!, sent!]));
    const controls: { id: string; cancel: boolean }[] = [];
    const submitted: string[] = [];
    const worker = new HostOutboxWorker(f.store, f.ledger, {
      // The gateway settles an unsent cancelled execution as suppressed/cancelled with not_dispatched evidence.
      submit(record) { submitted.push(record.submit.executionId); },
      control(record, cancel) { controls.push({ id: record.submit.executionId, cancel }); },
    }, { authorizeDispatch: () => { throw new Error('Withdrawing unsent work needs no dispatch authorization.'); },
      settlement: () => undefined, deliverReceipt: async () => {} }, () => {});
    await worker.drain(); await worker.close();
    assert.deepEqual(controls, [{ id: sent, cancel: true }]);
    assert.deepEqual(submitted, [queued]);
    assert.ok(f.store.all<{ state: string }>('dispatch_outbox').every(item => item.state === 'acked'));
    assert.equal(f.store.get<ExecutionRecord>('execution', sent!)!.snapshot.cancelState, 'requested');
  } finally { await f.close(); }
});
