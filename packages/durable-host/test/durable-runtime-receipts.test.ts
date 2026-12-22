// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { context, ctx, runtimeFixture } from './durable-runtime-fixture.js';
import { RuntimeReceipts, RuntimeStatus } from '../src/runtime/index.js';

for (const state of ['stopped', 'delivered'] as const) test(`P06 duplicate receipts after ${state} produce one passive entry per revision`, async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.integer({ min: 1, max: 4 }), { minLength: 1, maxLength: 12 }), async revisions => {
    const f = await runtimeFixture(state);
    try {
      await f.admit('execution');
      for (const revision of revisions.sort((a, b) => a - b)) {
        const receipt = f.settle('execution', revision);
        await f.receipts.deliver(context, 'execution', revision, receipt);
        await f.receipts.recover();
      }
      const entries = await f.root.entries({}, 100, undefined, ctx);
      assert.equal(entries.items.filter(entry => entry.kind === 'aimo.receipt').length, new Set(revisions).size);
      assert.equal(f.faux.state.callCount, 0);
      assert.equal((await f.harness.snapshot(RuntimeStatus, f.root.id, ctx))?.state, state);
      assert.equal((await f.harness.snapshot(RuntimeStatus, f.root.id, ctx))?.runningExecutions, 0);
    } finally { await f.close(); }
  }), { seed: 60505, numRuns: 24 });
});

for (const boundary of ['submitting', 'submitted', 'recorded'] as const) test(`P06 recovery after ${boundary} uses one durable request id`, async () => {
  const f = await runtimeFixture('idle');
  try {
    await f.admit('execution'); const receipt = f.settle('execution');
    f.setCrash(boundary);
    await assert.rejects(f.receipts.deliver(context, 'execution', 1, receipt), /crash:/);
    await f.receipts.recover(); await f.receipts.deliver(context, 'execution', 1, receipt);
    await f.root.waitForIdle(ctx);
    const submissions = await f.memory.scanSubmissions({ conversationId: f.root.id }, 100, undefined, ctx);
    assert.equal(submissions.items.length, 1);
    assert.equal(submissions.items[0]!.requestId, receipt.receiptId);
    const proof = await f.harness.snapshot(RuntimeReceipts, f.root.id, ctx);
    assert.equal(proof?.receipts[receipt.receiptId]?.state, 'placed');
    assert.equal(f.faux.state.callCount, 1);
  } finally { await f.close(); }
});

test('P30 background tracker survives stop and late host settlement remains passive', async () => {
  const f = await runtimeFixture('idle');
  try {
    const taskId = await f.admit('execution'); f.harness.resume();
    const before = structuredClone(f.records.get('execution'));
    await f.receipts.stop(context); await f.receipts.stop(context);
    assert.deepEqual(f.records.get('execution'), before);
    const tracker = await f.harness.getTask(taskId, ctx);
    assert.equal(tracker?.abortRequested, false); assert.equal(tracker?.background, true);
    f.settle('execution');
    const completed = await f.harness.waitForTask(taskId, ctx);
    assert.equal(completed.state.outcome.status, 'completed');
    assert.equal((await f.harness.snapshot(RuntimeStatus, f.root.id, ctx))?.state, 'stopped');
    assert.equal((await f.harness.snapshot(RuntimeStatus, f.root.id, ctx))?.stopRevision, 1);
    assert.equal(f.faux.state.callCount, 0);
  } finally { await f.close(); }
});

test('stop versus receipt race writes or places exactly one receipt and starts no turn after stop', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), async stopFirst => {
    const f = await runtimeFixture('idle');
    try {
      await f.admit('execution'); const receipt = f.settle('execution');
      const tasks = stopFirst ? [f.receipts.stop(context), f.receipts.deliver(context, 'execution', 1, receipt)]
        : [f.receipts.deliver(context, 'execution', 1, receipt), f.receipts.stop(context)];
      await Promise.all(tasks);
      const requests = f.faux.state.callCount;
      await f.receipts.deliver(context, 'execution', 1, receipt); await f.receipts.recover();
      assert.equal(f.faux.state.callCount, requests);
      const entries = await f.root.entries({}, 100, undefined, ctx);
      const matching = entries.items.filter(entry => entry.kind === 'aimo.receipt'
        || entry.model?.some(message => message.role === 'user' && JSON.stringify(message.content).includes(receipt.receiptId)));
      assert.equal(matching.length, 1);
      assert.equal((await f.harness.snapshot(RuntimeStatus, f.root.id, ctx))?.state, 'stopped');
      if (stopFirst) assert.equal(requests, 0);
    } finally { await f.close(); }
  }), { seed: 300505, numRuns: 24 });
});

test('startup resumes stopping and converts a submitting receipt with no request into one passive entry', async () => {
  const { join } = await import('node:path');
  const { withDirectory } = await import('./helpers.js');
  const { openDurableStorage } = await import('../src/storage.js');
  await withDirectory(async directory => {
    const path = join(directory, 'durable.sqlite');
    const first = await runtimeFixture('idle', await openDurableStorage(path) as never);
    const trackerId = await first.admit('execution'); const receipt = first.settle('execution');
    await first.harness.commit(async tx => {
      const status = await tx.doc(RuntimeStatus, first.root.id); status.state = 'stopping'; status.stopRevision = 1;
      const receipts = await tx.doc(RuntimeReceipts, first.root.id);
      receipts.receipts[receipt.receiptId] = { executionId: 'execution', settlementRevision: 1, receipt: JSON.parse(JSON.stringify(receipt)), state: 'submitting' };
    }, ctx);
    const records = [...first.records.entries()].map(([id, value]) => [id, structuredClone(value)] as const);
    await first.close();
    const reopened = await runtimeFixture('idle', await openDurableStorage(path) as never);
    try {
      for (const [id, record] of records) reopened.records.set(id, record);
      await reopened.receipts.recover(); await reopened.receipts.recover();
      const status = await reopened.harness.snapshot(RuntimeStatus, reopened.root.id, ctx);
      assert.equal(status?.state, 'stopped'); assert.equal(status?.stopRevision, 1);
      const proof = await reopened.harness.snapshot(RuntimeReceipts, reopened.root.id, ctx);
      assert.equal(proof?.receipts[receipt.receiptId]?.state, 'written');
      const entries = await reopened.root.entries({}, 100, undefined, ctx);
      assert.equal(entries.items.filter(entry => entry.kind === 'aimo.receipt').length, 1);
      assert.equal(reopened.faux.state.callCount, 0);
      assert.equal((await reopened.harness.waitForTask(trackerId, ctx)).state.outcome.status, 'completed');
      const trackers = await reopened.memory.scanTasks({ kind: 'aimo.host-execution' }, 100, undefined, ctx);
      assert.equal(trackers.items.length, 1);
    } finally { await reopened.close(); }
  });
});

test('older unknown receipts cannot regress a settled link across replay and restart', async () => {
  const { RuntimeLinks } = await import('../src/runtime/index.js');
  const { withDirectory } = await import('./helpers.js');
  const { join } = await import('node:path');
  const { openDurableStorage } = await import('../src/storage.js');
  await withDirectory(async directory => {
    const path = join(directory, 'durable.sqlite');
    let f = await runtimeFixture('stopped', await openDurableStorage(path) as never);
    try {
      await f.admit('execution');
      const unknown = { ...f.settle('execution', 1), outcome: 'unknown' as const };
      f.records.get('execution')!.receipt = unknown;
      await f.receipts.deliver(context, 'execution', 1, unknown);
      const settled = f.settle('execution', 2);
      await f.receipts.deliver(context, 'execution', 2, settled);
      const record = structuredClone(f.records.get('execution')!);
      await f.harness.commit(async tx => { delete (await tx.doc(RuntimeLinks, f.root.id)).links.execution!.settlementRevision; }, ctx);
      await f.close();
      f = await runtimeFixture('stopped', await openDurableStorage(path) as never);
      f.records.set('execution', record);
      await f.receipts.deliver(context, 'execution', 1, unknown);
      await f.receipts.deliver(context, 'execution', 2, settled);
      const link = (await f.harness.snapshot(RuntimeLinks, f.root.id, ctx))!.links.execution!;
      assert.equal(link.settled, true); assert.equal(link.settlementRevision, 2);
      assert.equal((await f.harness.snapshot(RuntimeStatus, f.root.id, ctx))!.runningExecutions, 0);
      assert.equal((await f.root.entries({}, 100, undefined, ctx)).items.filter(entry => entry.kind === 'aimo.receipt').length, 2);
    } finally { await f.close(); }
  });
});
