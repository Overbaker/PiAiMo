// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Conversation, ProductEvent } from '@aimo/contracts';
import type { PiCallbacks } from '../../apps/cloud/src/pi.js';
import { AiMoSessionService } from '../../apps/cloud/src/sessions.js';
import { CloudHttp } from '../../apps/cloud/src/http.js';
import { EventProjection } from '../../apps/web/src/events.js';
import { account, actor, assistant, eventually, ManagedPiFactory, newTask, waitForAbort } from '../../apps/cloud/test/support/round2.js';

/** Actual HTTP/SSE and SQLite with a controlled Pi stream; both ends use the same events. */
async function streaming(retainedEvents = 20) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-stream-snapshot-'));
  let callbacks: PiCallbacks | undefined;
  let finish!: (text: string) => void;
  const finished = new Promise<string>(resolve => { finish = resolve; });
  const messageId = 'streamed-message';
  const factory = new ManagedPiFactory(async (manager, cb, _context, signal) => {
    callbacks = cb;
    const text = await Promise.race([finished, waitForAbort(signal)]);
    const message = assistant([{ type: 'text', text }]);
    manager.appendCustomEntry('aimo.message', { messageId, role: 'assistant', timestamp: message.timestamp });
    manager.appendMessage(message); cb.syncHistory(); await cb.complete('Stream checked.', []);
  });
  let service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [account], piFactory: factory, retainedEvents });
  let http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
  const task = newTask(service);
  const run = service.submit(actor, task.conversation.conversationId, task.intent);
  await eventually(() => !!callbacks, 'Controlled Pi stream did not start');
  await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const login = service.auth.login('round2', 'round2-test-only');
  const headers = { Cookie: 'aimo_session=' + login.sessionId };
  const base = 'http://127.0.0.1:' + address.port;
  const conversationId = task.conversation.conversationId;
  return {
    directory, task, run, messageId, headers, base,
    get service() { return service; },
    emit(delta: string, offset: number) { callbacks!.delta(messageId, delta, offset); },
    finish,
    async snapshot() { const response = await fetch(base + '/api/v1/conversations/' + conversationId, { headers }); assert.equal(response.status, 200); return await response.json() as Conversation; },
    async reopen() {
      await http.close();
      const recovered = new ManagedPiFactory();
      service = new AiMoSessionService({ dataDirectory: directory, publicUrl: 'http://127.0.0.1:3000', accounts: [account], piFactory: recovered, retainedEvents });
      http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
      return recovered;
    },
    async close() { await http.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}

async function readEvent(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<ProductEvent> {
  let text = ''; const decoder = new TextDecoder();
  while (true) {
    const chunk = await reader.read(); if (chunk.done) throw new Error('SSE ended before the expected event');
    text += decoder.decode(chunk.value, { stream: true });
    const line = text.split('\n').find(line => line.startsWith('data: '));
    if (line && text.includes('\n\n')) return JSON.parse(line.slice(6)) as ProductEvent;
  }
}

test('H1-event-replay/H7-snapshot-race: an in-flight snapshot bridges the next SSE fragment without gaps', { timeout: 10_000 }, async () => {
  const h = await streaming(); const abort = new AbortController();
  try {
    h.emit('你好，', 0);
    const snapshotResponse = await fetch(h.base + '/api/v1/conversations/' + h.task.conversation.conversationId, { headers: h.headers });
    // The server has produced the snapshot, but the consumer has not read it yet.
    h.emit('世', 3);
    const snapshot = await snapshotResponse.json() as Conversation;
    assert.equal(snapshot.messages.find(message => message.messageId === h.messageId)?.text, '你好，');
    const projection = new EventProjection(snapshot);
    const response = await fetch(h.base + '/api/v1/conversations/' + snapshot.conversationId + '/events?after=' + snapshot.eventCursor, { headers: h.headers, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5_000)]) });
    assert.equal(response.status, 200); const reader = response.body!.getReader();
    const next = await readEvent(reader);
    assert.equal(next.sequence, snapshot.eventCursor + 1);
    assert.equal(projection.accept(next), 'applied');
    assert.equal(projection.accept(next), 'duplicate');
    assert.equal(projection.messages.find(message => message.messageId === h.messageId)?.text, '你好，世');
    h.emit('界', 4);
    assert.equal(projection.accept(await readEvent(reader)), 'applied');
    assert.equal(projection.messages.find(message => message.messageId === h.messageId)?.text, '你好，世界');
    await reader.cancel();
    h.finish('你好，世界'); await eventually(() => h.service.getRun(actor, h.run.runId).run.phase === 'terminal', 'Stream did not finish');
    const final = await h.snapshot();
    assert.equal(final.messages.filter(message => message.messageId === h.messageId).length, 1);
    assert.equal(final.messages.find(message => message.messageId === h.messageId)?.text, '你好，世界');
    assert.equal(h.service.store.all('stream_projection').length, 0);
    h.emit('stale fragment', 0);
    assert.equal(h.service.store.cursor(snapshot.conversationId), final.eventCursor);
  } finally { abort.abort(); await h.close(); }
});

test('H7 snapshot checkpoint and event cursor roll back together when persistence fails', async t => {
  const h = await streaming();
  try {
    h.emit('before', 0); const before = await h.snapshot();
    const put = h.service.store.put.bind(h.service.store); let published = 0;
    h.service.store.events.on(before.conversationId, () => { published++; });
    const fault = t.mock.method(h.service.store, 'put', (bucket: string, key: string, value: unknown) => {
      if (bucket === 'stream_projection') throw new Error('Injected checkpoint storage failure');
      return put(bucket, key, value);
    });
    assert.throws(() => h.emit(' after', 6), /Injected checkpoint storage failure/);
    fault.mock.restore();
    assert.equal(published, 0);
    assert.equal(h.service.store.cursor(before.conversationId), before.eventCursor);
    assert.equal((await h.snapshot()).messages.find(message => message.messageId === h.messageId)?.text, 'before');
    h.emit(' after', 6);
    assert.equal((await h.snapshot()).messages.find(message => message.messageId === h.messageId)?.text, 'before after');
  } finally { await h.close(); }
});

test('H1-expired-cursor: resync snapshot retains the streamed prefix even after its events are evicted', async () => {
  const h = await streaming(4);
  try {
    for (let i = 0; i < 8; i++) h.emit(String(i), i);
    const response = await fetch(h.base + '/api/v1/conversations/' + h.task.conversation.conversationId + '/events?after=0', { headers: h.headers });
    assert.equal(response.status, 409);
    const body = await response.json() as { error: { code: string }; snapshot: Conversation };
    assert.equal(body.error.code, 'resync_required');
    const projection = new EventProjection(body.snapshot);
    assert.equal(projection.messages.find(message => message.messageId === h.messageId)?.text, '01234567');
    h.emit('8', 8);
    const next = h.service.store.replay(body.snapshot.conversationId, body.snapshot.eventCursor);
    assert.equal(projection.accept(next[0]!), 'applied');
    assert.equal(projection.messages.find(message => message.messageId === h.messageId)?.text, '012345678');
  } finally { await h.close(); }
});

test('H7-cloud-restart: persisted stream projection is readable without starting a new model', async () => {
  const h = await streaming();
  try {
    h.emit('保留已看到的片段', 0);
    const restored = await h.reopen();
    const snapshot = h.service.conversation(actor, h.task.conversation.conversationId);
    assert.equal(snapshot.messages.find(message => message.messageId === h.messageId)?.text, '保留已看到的片段');
    assert.equal(restored.opens, 0); assert.equal(restored.prompts.length, 0);
    assert.notEqual(snapshot.currentRun?.outcome, 'succeeded');
  } finally { await h.close(); }
});

test('H7-projection-duplicate: an identical streamed fragment cannot create duplicate text or a gap', async () => {
  const h = await streaming();
  try {
    h.emit('same', 0); h.emit('same', 0);
    const snapshot = await h.snapshot();
    assert.equal(snapshot.messages.filter(message => message.messageId === h.messageId).length, 1);
    assert.equal(snapshot.messages.find(message => message.messageId === h.messageId)?.text, 'same');
    const before = snapshot.eventCursor;
    assert.throws(() => h.emit('gap', 9));
    assert.equal(h.service.store.cursor(snapshot.conversationId), before);
    assert.equal((await h.snapshot()).messages.find(message => message.messageId === h.messageId)?.text, 'same');
  } finally { await h.close(); }
});
