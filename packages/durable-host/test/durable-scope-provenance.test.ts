// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { defineDoc, type JsonObject } from '@earendil-works/pi-durable';
import { RuntimeConversations } from '../src/runtime/conversations.js';
import { context, ctx, runtimeFixture } from './durable-runtime-fixture.js';

const Scope = defineDoc<JsonObject>({ checkpointWhen: () => false, kind: 'aimo.scope', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({ revision: 0, entries: [] }) });
test('scope synchronization retains the current decision provenance and clears it after a scope change without that provenance', async () => {
  const f = await runtimeFixture();
  try {
    const conversations = new RuntimeConversations(f.harness, () => f.root.id);
    const decisionSource = { source: 'auto_review' as const, model: 'faux/fast', confidence: 0.97, latencyMs: 12 };
    await conversations.sync(context, { scope: { revision: 1, entries: [{ targetRef: 'target', role: 'editable' }], decisionSource }, unresolved: {}, createdTargets: {} });
    assert.deepEqual((await f.harness.snapshot(Scope, f.root.id, ctx))?.decisionSource, decisionSource);
    await conversations.sync(context, { scope: { revision: 2, entries: [] }, unresolved: {}, createdTargets: {} });
    const scope = await f.harness.snapshot(Scope, f.root.id, ctx);
    assert.equal(scope?.revision, 2); assert.deepEqual(scope?.entries, []); assert.ok(scope && !('decisionSource' in scope));
    assert.equal(f.faux.state.callCount, 0);
  } finally { await f.close(); }
});
