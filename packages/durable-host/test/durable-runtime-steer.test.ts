// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { context, ctx } from './durable-runtime-fixture.js';
import { busyFixture } from './durable-busy-fixture.js';
import { RuntimeReceipts, RuntimeStatus } from '../src/runtime/index.js';

test('busy receipt steers after the current tool round and idle receipt starts one new run', async () => {
  const f = await busyFixture();
  try {
    await f.admit('execution'); const receipt = f.settle('execution');
    await f.receipts.deliver(context, 'execution', 1, receipt);
    let proof = await f.harness.snapshot(RuntimeReceipts, f.root.id, ctx);
    assert.equal(proof?.receipts[receipt.receiptId]?.state, 'queued');
    assert.equal(f.faux.state.callCount, 1);
    f.release(); assert.equal((await f.submission.wait(ctx)).status, 'done');
    await f.receipts.recoverConversation(context);
    proof = await f.harness.snapshot(RuntimeReceipts, f.root.id, ctx);
    assert.equal(proof?.receipts[receipt.receiptId]?.state, 'placed');
    assert.equal(f.faux.state.callCount, 2);
    const history = await f.root.context(ctx);
    assert.ok(history.messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(receipt.receiptId)));
  } finally { f.release(); await f.close(); }
});

test('stop withdraws queued receipt, writes it passively once, and keeps placed input in the transcript', async () => {
  const f = await busyFixture();
  try {
    await f.admit('execution'); const receipt = f.settle('execution');
    await f.receipts.deliver(context, 'execution', 1, receipt);
    await f.receipts.stop(context);
    const proof = await f.harness.snapshot(RuntimeReceipts, f.root.id, ctx);
    assert.equal(proof?.receipts[receipt.receiptId]?.state, 'written');
    assert.equal((await f.harness.snapshot(RuntimeStatus, f.root.id, ctx))?.state, 'stopped');
    await f.receipts.recover(); await f.receipts.deliver(context, 'execution', 1, receipt);
    const entries = await f.root.entries({}, 100, undefined, ctx);
    assert.equal(entries.items.filter(entry => entry.kind === 'aimo.receipt').length, 1);
    assert.equal(f.faux.state.callCount, 1);
  } finally { f.release(); await f.close(); }
});
