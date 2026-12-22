// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { CheckpointDoc } from '../src/tools/checkpoint.js';
import { aimoDocuments } from '../src/documents.js';
import { ctx, fakeHost, openCore } from './helpers.js';

test('checkpoint persists once, rejects changed batch and never changes running status', async () => {
  const host = fakeHost();
  host.delivery.checkpoint = async (_context, _input, commit) => {
    const receipt = { deliveryId: 'batch-1', status: 'partial' as const };
    await commit(receipt); return { ok: true, value: receipt };
  };
  const core = await openCore(host);
  const input = { batchId: 'one', summary: 'First module', deliverables: [{ kind: 'file', artifactRef: { artifactId: 'file', version: 1 }, evidence: { sha256: 'sha256:' + 'a'.repeat(64), size: 2 } }] };
  try {
    await core.root.commit(async tx => { Object.assign(await tx.doc(aimoDocuments['aimo.status'], core.root.id), { state: 'answering', runningExecutions: 2 }); }, ctx);
    assert.equal((await core.call('aimo_checkpoint', input)).isError, false);
    assert.equal((await core.call('aimo_checkpoint', input)).isError, false);
    assert.equal((await core.call('aimo_checkpoint', { ...input, summary: 'Changed' })).isError, true);
    const status = await core.harness.snapshot(aimoDocuments['aimo.status'], core.root.id, ctx);
    assert.equal(status!.state, 'answering'); assert.equal(status!.runningExecutions, 2);
    const doc = await core.harness.snapshot(CheckpointDoc, core.root.id, ctx);
    const entry = await core.root.commit(tx => tx.entry(doc!.batches['batch-1']!.entryId), ctx);
    assert.equal(entry!.kind, 'aimo.checkpoint'); assert.ok((entry!.data as any).taskId);
    const entries = await core.root.commit(tx => tx.scanEntries({ conversationId: core.root.id }, 100), ctx);
    assert.equal(entries.items.filter(e => e.kind === 'aimo.checkpoint').length, 1);
  } finally { await core.close(); }
});
