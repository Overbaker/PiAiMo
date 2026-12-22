// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { context, ctx, runtimeFixture } from './durable-runtime-fixture.js';
import { RuntimeReceipts } from '../src/runtime/index.js';

test('receipt path compatibility preserves JSON normalization during duplicate delivery', async () => {
  const f = await runtimeFixture('stopped');
  try {
    await f.admit('execution');
    const receipt = f.settle('execution');
    receipt.report.optional = undefined;
    await f.receipts.deliver(context, 'execution', 1, receipt);
    await f.receipts.deliver(context, 'execution', 1, receipt);
    assert.equal((await f.root.entries({}, 100, undefined, ctx)).items.filter(entry => entry.kind === 'aimo.receipt').length, 1);
  } finally { await f.close(); }
});

test('pre-path notification and pending receipt recover with the current exact path once', async () => {
  const f = await runtimeFixture('stopped');
  try {
    await f.admit('execution');
    const legacy = f.settle('execution');
    legacy.artifacts = [{ artifactId: 'capture', version: 1 }];
    const current = { ...legacy, artifacts: [{ ...legacy.artifacts[0]!, readPath: '/aimo/artifacts/capture/1/Perspective.png' }] };
    f.records.get('execution')!.receipt = current;
    await f.harness.commit(async tx => {
      (await tx.doc(RuntimeReceipts, f.root.id)).receipts[legacy.receiptId] = {
        executionId: 'execution', settlementRevision: 1, state: 'pending', receipt: JSON.parse(JSON.stringify(legacy)),
      };
    }, ctx);
    await f.receipts.deliver(context, 'execution', 1, legacy);
    await f.receipts.deliver(context, 'execution', 1, current);
    const entries = (await f.root.entries({}, 100, undefined, ctx)).items.filter(entry => entry.kind === 'aimo.receipt');
    assert.equal(entries.length, 1);
    assert.ok(JSON.stringify(entries[0]!.model).includes('/aimo/artifacts/capture/1/Perspective.png'));
    assert.equal((await f.harness.snapshot(RuntimeReceipts, f.root.id, ctx))?.receipts[legacy.receiptId]?.state, 'written');
    assert.equal(f.faux.state.callCount, 0);
    await assert.rejects(f.receipts.deliver(context, 'execution', 1, { ...current, report: { forged: true } }), /conflicts/);
    await assert.rejects(f.receipts.deliver(context, 'execution', 1, { ...current, artifacts: [{ ...current.artifacts[0]!, readPath: '/aimo/artifacts/capture/1/wrong.png' }] }), /conflicts/);
  } finally { await f.close(); }
});
