// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { subscribeEvents } from '../src/events.js';

test('clean EOF is a disconnect, not a successful live subscription', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({ start(c) { c.close(); } })));
  let connected = false;
  await assert.rejects(subscribeEvents('conversation.one', 0, {
    signal: new AbortController().signal, onConnected: () => { connected = true; }, onSnapshot: () => {}, onEvent: () => {},
  }), /连接.*结束/);
  assert.equal(connected, true);
});

test('cancelled subscription ignores a delayed expired-cursor snapshot', async t => {
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async () => {
    controller.abort();
    return new Response(JSON.stringify({ snapshot: { conversationId: 'conversation.old', projectId: 'project.one', title: 'old', createdAt: '2026-09-08T00:00:00Z', updatedAt: '2026-09-08T00:00:00Z', messages: [], currentRun: null, eventCursor: 0 } }), { status: 409 });
  });
  let applied = false;
  await subscribeEvents('conversation.old', 0, { signal: controller.signal, onSnapshot: () => { applied = true; }, onEvent: () => {} });
  assert.equal(applied, false);
});
