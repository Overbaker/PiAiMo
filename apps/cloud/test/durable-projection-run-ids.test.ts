// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mapProjectionRun } from '../src/durable/projection-run-ids.js';
import type { ProjectionEventDraft } from '../src/durable/projector-store.js';

const message: ProjectionEventDraft = { eventId: 'event', conversationId: 'conversation', runId: '23',
  occurredAt: new Date(0).toISOString(), type: 'message.completed',
  payload: { messageId: 'message', role: 'assistant', text: 'Reply', artifactRefs: [], runId: '23', createdAt: new Date(0).toISOString() } };
const store = (conversationId: string) => ({ get(bucket: string, key: string) {
  if (bucket === 'durable_task_run' && key === '23') return 'web-run';
  if (bucket === 'run' && key === 'web-run') return { run: { conversationId } };
  return undefined;
} });

test('projected native task ids resolve to the persisted web run in both event and message', () => {
  const projected = mapProjectionRun(store('conversation') as never, 'conversation', message);
  assert.equal(projected.runId, 'web-run');
  assert.equal((projected.payload as { runId?: string }).runId, 'web-run');
  assert.equal(message.runId, '23');
  const delta: ProjectionEventDraft = { ...message, type: 'message.delta', payload: { messageId: 'message', delta: 'Reply', offset: 0 } };
  assert.equal(mapProjectionRun(store('conversation') as never, 'conversation', delta).runId, 'web-run');
});

test('forked history does not claim a web run of its source conversation', () => {
  const projected = mapProjectionRun(store('source') as never, 'fork', message);
  assert.equal(projected.runId, undefined);
  assert.equal((projected.payload as { runId?: string }).runId, undefined);
});

test('unbound live output is deferred without throwing', () => {
  const delta: ProjectionEventDraft = { ...message, type: 'message.delta', payload: { messageId: 'message', delta: 'Reply', offset: 0 } };
  assert.equal(mapProjectionRun(store('foreign') as never, 'conversation', delta), undefined);
});


test('a deferred delta leaves offsets unchanged and is projected once its run binding arrives', async () => {
  const { projectionFixture, conversationId, timestamp } = await import('../../../packages/durable-host/test/durable-projector-fixture.js');
  const f = projectionFixture();
  let bound = false;
  f.mapping.event = event => mapProjectionRun((bound ? store(conversationId) : { get: () => undefined }) as never, conversationId, event);
  f.documents['pi.live'] = { run: { taskId: 23 }, generation: { attempt: 1, message: { timestamp, content: [{ type: 'text', text: 'Reply' }] } } };
  try {
    await f.projector.wake();
    assert.equal(f.store.cursor(conversationId), 0);
    assert.deepEqual(f.eventStore.checkpoint(conversationId).liveOffsets, {});
    bound = true;
    await f.projector.wake(); await f.projector.wake();
    const events = f.store.replay(conversationId, 0);
    assert.equal(events.length, 1); assert.equal(events[0]!.runId, 'web-run');
    assert.equal((events[0]!.payload as { delta: string }).delta, 'Reply');
  } finally { await f.close(); }
});

test('deferred streaming is retried with backoff even when no new Durable publication arrives', async () => {
  const { projectionFixture, conversationId, timestamp } = await import('../../../packages/durable-host/test/durable-projector-fixture.js');
  const { DurableProjector } = await import('@aimo/durable-host');
  const f = projectionFixture();
  let bound = false;
  const retry: (() => void)[] = [];
  f.mapping.event = event => mapProjectionRun((bound ? store(conversationId) : { get: () => undefined }) as never, conversationId, event);
  f.documents['pi.live'] = { run: { taskId: 23 }, generation: { attempt: 1, message: { timestamp, content: [{ type: 'text', text: 'Reply' }] } } };
  const projector = new DurableProjector(conversationId, f.source, f.eventStore, f.mapping, () => timestamp, error => { throw error; }, {
    schedule(work) { retry.push(work); return () => {}; },
  });
  try {
    await projector.start(); assert.equal(f.store.cursor(conversationId), 0); assert.equal(retry.length, 1);
    bound = true; retry[0]!(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.store.cursor(conversationId), 1);
    assert.equal(f.store.replay(conversationId, 0)[0]!.runId, 'web-run');
  } finally { await projector.stop(); await f.close(); }
});
