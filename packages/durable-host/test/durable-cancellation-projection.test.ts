// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { projectionFixture, conversationId } from './durable-projector-fixture.js';

const link = { executionId: 'execution', cancelState: 'requested' };

test('cancellation identities survive unrelated links, document regression, retention and restart', async () => {
  const f = projectionFixture(1);
  try {
    f.documents['aimo.execution_links'] = { links: { x: link } };
    await f.projector.wake();
    const first = f.store.replay(conversationId, 0)[0]!;
    assert.equal(first.eventId, `${conversationId}:c:execution:1:execution.cancel_requested`);
    await f.restart();
    f.documents['aimo.execution_links'] = { links: { x: link, unrelated: { executionId: 'unrelated', state: 'linked' } } };
    await f.projector.wake();
    f.documents['aimo.status'] = { state: 'idle', runningExecutions: 0, stopRevision: 0, revision: 0 }; await f.projector.wake();
    assert.equal(f.store.cursor(conversationId), 2);
    await f.restart();
    f.documents['aimo.execution_links'] = { links: { x: link } };
    await f.projector.wake();
    assert.equal(f.store.cursor(conversationId), 2);
    assert.equal(f.eventStore.checkpoint(conversationId).documents['aimo.execution_links']!.cancellations?.execution?.ordinal, 1);
    f.documents['aimo.execution_links'] = { links: { x: { ...link, cancelState: 'already_settled' } } };
    await f.projector.wake(); await f.restart();
    f.documents['aimo.execution_links'] = { links: { x: link } };
    await f.projector.wake();
    assert.equal(f.store.replay(conversationId, 2)[0]!.eventId, `${conversationId}:c:execution:2:execution.cancel_requested`);
    await f.restart(); await f.projector.wake(); assert.equal(f.store.cursor(conversationId), 3);
  } finally { await f.close(); }
});

test('a failed cancellation append rolls back its ordinal and retries with the same deterministic identity', async () => {
  const f = projectionFixture();
  try {
    f.documents['aimo.execution_links'] = { links: { x: link } };
    f.documents['aimo.status'] = { state: 'idle', runningExecutions: 0, stopRevision: 0, revision: 0 }; f.failure = true;
    await assert.rejects(f.projector.wake(), /injected/);
    assert.equal(f.eventStore.checkpoint(conversationId).documents['aimo.execution_links'], undefined);
    f.failure = false; await f.restart(); await f.projector.wake();
    assert.equal(f.store.replay(conversationId, 0).find(event => event.type === 'execution.cancel_requested')!.eventId, `${conversationId}:c:execution:1:execution.cancel_requested`);
    assert.equal(f.store.cursor(conversationId), 2);
  } finally { await f.close(); }
});
