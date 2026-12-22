// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { aimoDocuments } from '../src/documents.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CompleteResult } from '@aimo/host-api';
import { DeliveryDoc } from '../src/tools/complete.js';
import { ctx, fakeHost, openCore } from './helpers.js';

test('aimo_complete commits a delivery entry and delivered status atomically using Pi Durable', async () => {
  const host = fakeHost();
  host.delivery.complete = async (_context, _input, commit) => {
    const delivery: CompleteResult = { deliveryId: 'delivery-1', status: 'delivered' };
    await commit(delivery); await commit(delivery);
    return { ok: true, value: delivery };
  };
  const core = await openCore(host);
  try {
    await core.root.commit(async tx => { (await tx.doc(aimoDocuments['aimo.status'], core.root.id)).state = 'answering'; }, ctx);
    const result = await core.call('aimo_complete', { summary: 'Saved work', deliverables: [] });
    assert.equal(result.isError, false);
    assert.equal((await core.harness.snapshot(aimoDocuments['aimo.status'], core.root.id, ctx))!.state, 'delivered');
    const delivery = (await core.harness.snapshot(DeliveryDoc, core.root.id, ctx))!.deliveries['delivery-1']!;
    const entry = await core.root.commit(tx => tx.entry(delivery.entryId), ctx);
    assert.equal(entry!.kind, 'aimo.delivery');
    assert.deepEqual(entry!.data, { deliveryId: 'delivery-1', status: 'delivered', summary: 'Saved work', deliverables: [] });
    const entries = await core.root.commit(tx => tx.scanEntries({ conversationId: core.root.id }, 100), ctx);
    assert.equal(entries.items.filter(entry => entry.kind === 'aimo.delivery').length, 1);
  } finally { await core.close(); }
});

test('a failed completion commit never creates a delivered status or a delivery entry', async () => {
  const host = fakeHost();
  host.delivery.complete = async (_context, _input, commit) => { const value = { deliveryId: 'failed', status: 'delivered' as const }; await commit(value); return { ok: true, value }; };
  const core = await openCore(host);
  try {
    await core.root.commit(async tx => { Object.assign(await tx.doc(aimoDocuments['aimo.status'], core.root.id), { state: 'answering', runningExecutions: 1 }); }, ctx);
    assert.equal((await core.call('aimo_complete', { summary: 'Not ready', deliverables: [] })).isError, true);
    assert.equal((await core.harness.snapshot(aimoDocuments['aimo.status'], core.root.id, ctx))!.state, 'answering');
    assert.equal(await core.harness.snapshot(DeliveryDoc, core.root.id, ctx), undefined);
  } finally { await core.close(); }
});

test('scope proposals expose binding data and aimo_ask forwards that binding to L0', async () => {
  const host = fakeHost(); let bindings: unknown;
  host.scope.propose = async () => ({ ok: true, value: { proposalId: 'proposal', expectedRevision: 4, changes: [], result: { revision: 4, entries: [], decision: 'pending_user' } } });
  host.questions.ask = async (_context, _input, bound) => { bindings = bound; return { ok: true, value: { answers: [{ id: 'scope', answer: 'accept' }] } }; };
  const core = await openCore(host);
  try {
    const result = await core.call('aimo_scope', { action: 'propose', expectedRevision: 4, changes: [] });
    const data = JSON.parse(result.content.find(block => block.type === 'text')!.text);
    assert.equal(data.proposalId, 'proposal'); assert.equal(data.expectedScopeRevision, 4);
    assert.equal((await core.call('aimo_ask', { questions: [{ id: 'scope', kind: 'scope', prompt: 'Expand?', proposalId: data.proposalId, expectedScopeRevision: data.expectedScopeRevision }] })).isError, false);
    assert.deepEqual(bindings, { scope: { proposalId: 'proposal', expectedScopeRevision: 4 } });
  } finally { await core.close(); }
});

test('aimo_complete forwards the L0 commit context to the real Durable storage boundary', async () => {
  const { MemoryStorage } = await import('@earendil-works/pi-durable');
  const { createContextKey, withContextValue } = await import('@earendil-works/chord/context');
  const marker = createContextKey<boolean>('delivery guard test');
  const guarded = withContextValue(marker, true, ctx);
  const original = MemoryStorage.prototype.commit;
  let guardedWrites = 0;
  MemoryStorage.prototype.commit = function (batches, receive, context) {
    if (context.value(marker)) guardedWrites++;
    return original.call(this, batches, receive, context);
  };
  const host = fakeHost();
  host.delivery.complete = async (_context, _input, commit) => {
    const delivery = { deliveryId: 'guarded-delivery', status: 'delivered' as const };
    await commit(delivery, guarded);
    return { ok: true, value: delivery };
  };
  const core = await openCore(host);
  try {
    await core.root.commit(async tx => { (await tx.doc(aimoDocuments['aimo.status'], core.root.id)).state = 'answering'; }, ctx);
    assert.equal((await core.call('aimo_complete', { summary: 'Saved', deliverables: [] })).isError, false);
    assert.equal(guardedWrites, 1);
    assert.equal((await core.harness.snapshot(aimoDocuments['aimo.status'], core.root.id, ctx))!.state, 'delivered');
  } finally { await core.close(); MemoryStorage.prototype.commit = original; }
});
