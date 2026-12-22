// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import { RuntimeQuestions } from '../src/runtime/interactions.js';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import {
  Harness, MemoryStorage, createRegistry, defineDoc, LiveDoc,
  type ConversationId, type EntryId, type EntryRecord, type TaskId,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { assertContract } from '@aimo/contracts';
import {
  DurableProjector, createDurableProjectionSource, type CompletedProjectionMessage, type RuntimeProjectionState,
} from '../src/projection/projector.js';
import { conversationId, projectionFixture, timestamp } from './durable-projector-fixture.js';

const { createModels } = await import('@earendil-works/pi-ai/models');
const { fauxProvider, fauxAssistantMessage } = await import('@earendil-works/pi-ai/providers/faux');

function assistant(id: number, taskId: number | undefined, text: string, stopReason: 'stop' | 'aborted' = 'stop', time = timestamp): EntryRecord {
  return { id: id as EntryId, conversationId: 1 as ConversationId, kind: 'pi.assistant',
    ...(taskId === undefined ? {} : { byTaskId: taskId as TaskId }),
    model: [fauxAssistantMessage(text, { stopReason, timestamp: time })] };
}
function live(text: string, attempt = 1, time = timestamp) {
  return { run: { taskId: 7, inputs: [] }, generation: { attempt, message: fauxAssistantMessage(text, { timestamp: time }) } };
}

test('P34: failed append after a Durable commit rolls back events, identities, cursor and checkpoint; startup repairs it', async () => {
  const f = projectionFixture();
  try {
    f.entries.push(assistant(10, 7, 'committed'));
    f.documents['aimo.status'] = { state: 'idle', revision: 1, stopRevision: 0, runningExecutions: 0 };
    f.failure = true;
    await assert.rejects(f.projector.wake(), /injected/);
    assert.deepEqual(f.store.replay(conversationId, 0), []);
    assert.equal(f.eventStore.checkpoint(conversationId).lastEntryId, 0);
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM durable_event_identity').get()!.n, 0);
    f.failure = false;
    await f.restart(); await f.projector.start(); await f.wake();
    const events = f.store.replay(conversationId, 0);
    assert.equal(events.length, 2);
    assert.equal(events[0]!.eventId, `${conversationId}:e:10:message.completed`);
    assert.equal(f.eventStore.checkpoint(conversationId).lastEntryId, 10);
    assert.deepEqual(events.map(event => event.sequence), [1, 2]);
  } finally { await f.close(); }
});

test('P34: a real Durable SQLite commit survives a crash before append and both databases reopen with one projected entry', async () => {
  const f = projectionFixture();
  const path = join(f.directory, 'durable.sqlite');
  let storage = await openNodeSqliteStorage(path);
  let harness = await Harness.open(storage, { settings: { progress: { persistWithinMs: 0 } }, models: createModels(), registry: createRegistry() }, BACKGROUND_CONTEXT);
  let projector: DurableProjector | undefined;
  const status = defineDoc({ checkpointWhen: () => false, kind: 'aimo.status', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ state: 'idle', revision: 0, stopRevision: 0, runningExecutions: 0 }) });
  const links = defineDoc({ checkpointWhen: () => false, kind: 'aimo.execution_links', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ links: {} }) });
  const snapshot = defineDoc({ checkpointWhen: () => false, kind: 'aimo.snapshot', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({}) });
  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    const committed = await harness.commit(async tx => {
      await tx.doc(status, root.id);
      return tx.appendEntry(root.id, { kind: 'pi.user', model: [{ role: 'user', content: 'committed before crash', timestamp }] });
    }, BACKGROUND_CONTEXT);
    const source = () => createDurableProjectionSource({ harness, storage, conversationId: root.id,
      documents: { 'aimo.status': status, 'aimo.execution_links': links, 'aimo.snapshot': snapshot, 'pi.live': LiveDoc, 'aimo.questions': RuntimeQuestions },
      context: BACKGROUND_CONTEXT, pageSize: 1 });
    f.failure = true;
    projector = new DurableProjector(conversationId, source(), f.eventStore, f.mapping);
    await assert.rejects(projector.wake(), /injected/);
    await projector.stop(); await harness.close(BACKGROUND_CONTEXT); await f.restart();
    storage = await openNodeSqliteStorage(path);
    harness = await Harness.open(storage, { settings: { progress: { persistWithinMs: 0 } }, models: createModels(), registry: createRegistry() }, BACKGROUND_CONTEXT);
    f.failure = false;
    projector = new DurableProjector(conversationId, source(), f.eventStore, f.mapping);
    await projector.start(); await projector.wake();
    const messages = f.store.replay(conversationId, 0).filter(event => event.type === 'message.completed');
    assert.equal(messages.length, 1); assert.equal(messages[0]!.payload.text, 'committed before crash');
    assert.equal(f.eventStore.checkpoint(conversationId).lastEntryId, committed.id);
  } finally { await projector?.stop(); await harness.close(BACKGROUND_CONTEXT); await f.close(); }
});

test('P34: A→B→A and removal/recreation advance persisted document sequences across database reopen', async () => {
  const f = projectionFixture();
  try {
    for (const state of ['idle', 'answering', 'idle', undefined, 'idle']) {
      f.documents['aimo.status'] = state ? { state, runningExecutions: 0, stopRevision: 0, revision: 0 } : undefined;
      await f.projector.wake(); await f.restart();
    }
    const events = f.store.replay(conversationId, 0);
    assert.equal(events.length, 5);
    assert.deepEqual(events.map(event => event.eventId), [1, 2, 3, 4, 5].map(seq => `${conversationId}:d:aimo.status:${seq}:conversation.runtime`));
    assert.equal(f.eventStore.checkpoint(conversationId).documents['aimo.status']!.sequence, 5);
    assert.equal((events[3]!.payload as RuntimeProjectionState).status, null);
  } finally { await f.close(); }
});

test('P34: offsets survive restart, aborted entries finish their attempt, and retries get separate messages', async () => {
  const f = projectionFixture();
  try {
    f.documents['pi.live'] = live('hel'); await f.projector.wake();
    await f.restart();
    f.documents['pi.live'] = live('hello'); await f.projector.wake();
    f.entries.push(assistant(10, 7, 'hello', 'aborted'));
    f.documents['pi.live'] = live('new', 2, timestamp + 1); await f.projector.wake();
    await f.restart();
    f.entries.push(assistant(11, 7, 'new answer', 'stop', timestamp + 1));
    f.documents['pi.live'] = undefined; await f.projector.wake(); await f.projector.wake();
    const events = f.store.replay(conversationId, 0);
    assert.equal(events.length, 5);
    const deltas = events.filter(event => event.type === 'message.delta');
    assert.deepEqual(deltas.map(event => [event.payload.offset, event.payload.delta]), [[0, 'hel'], [3, 'lo'], [0, 'new']]);
    assert.equal(deltas[0]!.payload.messageId, `${conversationId}:m:7:1`);
    assert.equal(deltas[2]!.payload.messageId, `${conversationId}:m:7:2`);
    const completed = events.filter(event => event.type === 'message.completed');
    assert.equal((completed[0]!.payload as CompletedProjectionMessage).aborted, true);
    assert.equal(completed[0]!.payload.messageId, deltas[0]!.payload.messageId);
    assert.equal(completed[1]!.payload.messageId, deltas[2]!.payload.messageId);
  } finally { await f.close(); }
});

test('P34: Pi recovery reuses its provider attempt number but projection starts a fresh attempt; stale live cannot reopen a completed answer', async () => {
  const f = projectionFixture();
  try {
    f.documents['pi.live'] = live('old'); await f.projector.wake();
    f.entries.push(assistant(10, undefined, 'old', 'aborted'));
    await f.projector.wake();
    assert.equal(f.store.replay(conversationId, 0).length, 2);
    await f.restart();
    f.documents['pi.live'] = live('retry', 1, timestamp + 1); await f.projector.wake();
    const event = f.store.replay(conversationId, 0).at(-1)!;
    assert.equal(event.eventId, `${conversationId}:l:7:2:0`);
  } finally { await f.close(); }
});

test('P34: paging uses exclusive checkpoint bounds and sorts Pi newest-first pages; faux provider generates valid web messages', async () => {
  const f = projectionFixture();
  const storage = new MemoryStorage();
  const models = createModels(); const faux = fauxProvider(); models.setProvider(faux.provider);
  faux.setResponses([fauxAssistantMessage('faux answer', { timestamp })]);
  const harness = await Harness.open(storage, { settings: { progress: { persistWithinMs: 0 } }, models, registry: createRegistry() }, BACKGROUND_CONTEXT);
  let projector: DurableProjector | undefined;
  const status = defineDoc({ checkpointWhen: () => false, kind: 'aimo.status', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ state: 'idle', revision: 0, stopRevision: 0, runningExecutions: 0 }) });
  const links = defineDoc({ checkpointWhen: () => false, kind: 'aimo.execution_links', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ links: {} }) });
  const snapshot = defineDoc({ checkpointWhen: () => false, kind: 'aimo.snapshot', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ snapshotId: 'snapshot', contentHash: 'sha256:' + 'a'.repeat(64) }) });
  try {
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } });
    const source = createDurableProjectionSource({ harness, storage, conversationId: root.id,
      documents: { 'aimo.status': status, 'aimo.execution_links': links, 'aimo.snapshot': snapshot, 'pi.live': LiveDoc, 'aimo.questions': RuntimeQuestions },
      context: BACKGROUND_CONTEXT, pageSize: 1 });
    projector = new DurableProjector(conversationId, source, f.eventStore, f.mapping);
    await projector.start();
    const submission = await root.submit({ type: 'input', content: 'hello' }, BACKGROUND_CONTEXT);
    await submission.wait(BACKGROUND_CONTEXT); await projector.wake();
    assert.equal(faux.state.callCount, 1);
    const entries = await source.entries(0);
    assert.ok(entries.length >= 2); assert.deepEqual(entries.map(entry => entry.id), entries.map(entry => entry.id).sort((a, b) => a - b));
    const tail = entries.at(-1)!.id;
    assert.equal((await source.entries(tail)).length, 0);
    const messages = f.store.replay(conversationId, 0).filter(event => event.type === 'message.completed');
    assert.deepEqual(messages.map(event => event.payload.text), ['hello', 'faux answer']);
    for (const event of messages) assertContract('ProductEvent', event);
    assert.equal(f.eventStore.checkpoint(conversationId).lastEntryId, tail);
  } finally { await projector?.stop(); await harness.close(BACKGROUND_CONTEXT); await f.close(); }
});

test('P34 property: committed entries, partials, dropped wakes and restarts converge to one client transcript', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.record({ text: fc.string({ minLength: 1, maxLength: 30 }), wake: fc.boolean(), restart: fc.boolean() }),
    { minLength: 1, maxLength: 20 }), async steps => {
    const f = projectionFixture();
    try {
      let id = 10;
      for (const [index, step] of steps.entries()) {
        f.documents['pi.live'] = live(step.text.slice(0, Math.ceil(step.text.length / 2)), index + 1, timestamp + index);
        if (step.wake) await f.projector.wake();
        f.entries.push(assistant(id++, 7, step.text, index % 3 === 0 ? 'aborted' : 'stop', timestamp + index));
        f.documents['pi.live'] = undefined;
        if (step.restart) await f.restart();
        if (step.wake) await f.projector.wake();
      }
      await f.projector.wake(); await f.projector.wake();
      const events = f.store.replay(conversationId, 0);
      assert.equal(new Set(events.map(event => event.eventId)).size, events.length);
      const client = new Map<string, string>();
      for (const event of events) {
        if (event.type === 'message.delta') {
          const prior = client.get(event.payload.messageId) ?? '';
          assert.equal(prior.length, event.payload.offset);
          client.set(event.payload.messageId, prior + event.payload.delta);
        } else if (event.type === 'message.completed') client.set(event.payload.messageId, event.payload.text);
      }
      assert.deepEqual([...client.values()], steps.map(step => step.text));
      assert.equal(f.eventStore.checkpoint(conversationId).lastEntryId, id - 1);
    } finally { await f.close(); }
  }), { seed: 20261007, numRuns: 70 });
});

test('projection identities survive retention and events are published only after commit', async () => {
  const f = projectionFixture(1);
  try {
    const draft = { eventId: 'deterministic', conversationId, occurredAt: new Date(timestamp).toISOString(),
      type: 'conversation.runtime' as const, payload: { conversationId, runtime: 'durable-1' as const, frozen: false } };
    const observed: number[] = [];
    f.store.events.on(conversationId, event => { assert.equal(f.store.db.isTransaction, false); observed.push(event.sequence); });
    f.eventStore.transaction(append => append(draft));
    f.eventStore.transaction(append => append({ ...draft, eventId: 'next' }));
    f.eventStore.transaction(append => append(draft));
    assert.deepEqual(observed, [1, 2]); assert.equal(f.store.cursor(conversationId), 2);
    assert.equal(f.store.replay(conversationId, 1)[0]!.eventId, 'next');
  } finally { await f.close(); }
});

test('P34: tool output resumes at its persisted offset and its result replaces the partial; Unicode delta chunks stay valid', async () => {
  const f = projectionFixture();
  const callId = 'opaque/call#' + 'x'.repeat(180);
  try {
    f.documents['pi.live'] = { run: { taskId: 7, inputs: [] }, tools: [{ callId, taskId: 8, status: 'running', output: 'part' }] };
    await f.projector.wake(); await f.restart();
    f.documents['pi.live'] = { run: { taskId: 7, inputs: [] }, tools: [{ callId, taskId: 8, status: 'running', output: 'partial output' }] };
    await f.projector.wake();
    f.entries.push({ id: 10 as EntryId, conversationId: 1 as ConversationId, kind: 'pi.tool-result', byTaskId: 8 as TaskId,
      model: [{ role: 'toolResult', toolCallId: callId, toolName: 'read', isError: false,
        content: [{ type: 'text', text: 'complete output' }], timestamp }] });
    f.documents['pi.live'] = live('x'.repeat(32767) + '😀 tail');
    await f.projector.wake();
    const events = f.store.replay(conversationId, 0);
    for (const event of events) assertContract('ProductEvent', event);
    const tools = events.filter(event => event.type === 'message.delta' && event.payload.messageId.includes(':m:tool:'));
    assert.deepEqual(tools.map(event => [event.payload.offset, event.payload.delta]), [[0, 'part'], [4, 'ial output']]);
    const completed = events.find(event => event.type === 'message.completed');
    assert.equal(completed?.payload.messageId, tools[0]!.payload.messageId);
    const chunks = events.filter(event => event.type === 'message.delta' && event.payload.messageId === `${conversationId}:m:7:1`);
    assert.deepEqual(chunks.map(event => event.payload.offset), [0, 32767]);
    assert.equal(chunks.map(event => event.payload.delta).join(''), 'x'.repeat(32767) + '😀 tail');
  } finally { await f.close(); }
});

test('projector adds cancellation and snapshot events without replacing the ledger execution.updated path', async () => {
  const f = projectionFixture();
  try {
    f.documents['aimo.execution_links'] = { links: { x: { executionId: 'execution', cancelState: 'requested' } } };
    f.documents['aimo.snapshot'] = { snapshotId: 'snapshot', contentHash: 'sha256:' + 'a'.repeat(64) };
    await f.projector.wake(); await f.restart(); await f.projector.wake();
    const events = f.store.replay(conversationId, 0);
    assert.deepEqual(events.map(event => event.type), ['execution.cancel_requested', 'snapshot.refreshed']);
    for (const event of events) assertContract('ProductEvent', event);
  } finally { await f.close(); }
});

test('concurrent projector starts share one watcher and stop during attachment disposes it', async () => {
  const f = projectionFixture();
  let release!: () => void;
  const attached = new Promise<void>(resolve => { release = resolve; });
  let watches = 0; let stopped = 0;
  f.source.watch = async () => { watches++; await attached; return async () => { stopped++; }; };
  try {
    const first = f.projector.start(); const second = f.projector.start();
    assert.equal(first, second); assert.equal(watches, 1);
    const stopping = f.projector.stop(); release();
    await Promise.all([first, second, stopping]);
    assert.equal(stopped, 1); assert.equal(f.store.cursor(conversationId), 0);
  } finally { await f.close(); }
});

test('passive question answers are projected into the persisted transcript', async () => {
  const f = projectionFixture();
  try {
    f.entries.push({ id: 1, conversationId, kind: 'aimo.question-answer', version: 1,
      createdAt: 1, seq: 1, model: [{ role: 'user', content: 'Late preference answer', timestamp }] } as never);
    await f.projector.start();
    const messages = f.store.all<{ text: string }>('durable_message');
    assert.equal(messages[0]?.text, 'Late preference answer');
    await f.restart(); await f.projector.start();
    assert.equal(f.store.all('durable_message').length, 1);
  } finally { await f.close(); }
});

test('recovery reusing provider attempt numbers never reuses completed message identities without a prior partial', async () => {
  const f = projectionFixture();
  const assistant = (id: number, time: number) => ({ id, conversationId: 1, byTaskId: 7, kind: 'pi.assistant',
    model: [{ role: 'assistant', content: [{ type: 'text', text: `attempt-${id}` }], timestamp: time, stopReason: 'stop' }],
  }) as unknown as EntryRecord;
  try {
    f.entries.push(assistant(1, timestamp));
    f.documents['pi.live'] = { run: { taskId: 7 }, generation: { attempt: 1, message: { timestamp, content: [] } } };
    await f.projector.wake(); await f.restart();
    f.entries.push(assistant(2, timestamp + 1));
    f.documents['pi.live'] = { run: { taskId: 7 }, generation: { attempt: 1, message: { timestamp: timestamp + 1, content: [] } } };
    await f.projector.wake();
    const completed = f.store.replay(conversationId, 0).filter(event => event.type === 'message.completed');
    assert.deepEqual(completed.map(event => event.payload.messageId), [`${conversationId}:m:7:1`, `${conversationId}:m:7:2`]);
    assert.equal(f.store.all('durable_message').length, 2);
  } finally { await f.close(); }
});

test('projector wake failures are reported and retried with bounded backoff until the checkpoint commits', async () => {
  const f = projectionFixture();
  const scheduled: { work: () => void; delay: number; cancelled: boolean }[] = [];
  const errors: unknown[] = [];
  const projector = new DurableProjector(conversationId, f.source, f.eventStore, f.mapping, () => timestamp,
    error => errors.push(error), { initialDelayMs: 10, maxDelayMs: 20, schedule(work, delay) {
      const item = { work, delay, cancelled: false }; scheduled.push(item); return () => { item.cancelled = true; };
    } });
  try {
    await projector.start();
    f.documents['aimo.status'] = { state: 'idle', runningExecutions: 0, stopRevision: 0, revision: 0 }; f.failure = true;
    await f.wake();
    assert.equal(errors.length, 1); assert.equal(scheduled[0]!.delay, 10);
    scheduled[0]!.work(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(errors.length, 2); assert.equal(scheduled[1]!.delay, 20);
    scheduled[1]!.work(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(errors.length, 3); assert.equal(scheduled[2]!.delay, 20);
    f.failure = false; scheduled[2]!.work(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.store.cursor(conversationId), 1);
    f.documents['aimo.status'] = { state: 'answering', runningExecutions: 0, stopRevision: 0, revision: 1 }; f.failure = true; await f.wake();
    assert.equal(scheduled[3]!.delay, 10);
    await projector.stop(); assert.equal(scheduled[3]!.cancelled, true);
    scheduled[3]!.work(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(errors.length, 4);
  } finally { await projector.stop(); await f.close(); }
});

test('projector reports wake errors even without an error callback', async t => {
  const reported: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { reported.push(args); });
  const f = projectionFixture();
  try {
    f.failure = true; f.documents['aimo.status'] = { state: 'idle' };
    await assert.rejects(f.projector.wake(), /injected/);
    assert.equal(reported.length, 1); assert.match(String(reported[0]![1]), /injected/);
  } finally { await f.close(); }
});

test('Pi 1.1.0 timings tolerate strict product contracts and preserve projection identity across restart', async () => {
  const f = projectionFixture();
  try {
    const answer: EntryRecord = { ...assistant(1, 7, 'answer'),
      model: [fauxAssistantMessage('answer', { timestamp, durationMs: 123 })] };
    f.entries.push(answer, { id: 2 as EntryId, conversationId: 1 as ConversationId, byTaskId: 8 as TaskId,
      kind: 'pi.tool-result', model: [{ role: 'toolResult', toolCallId: 'timed-tool', toolName: 'aimo_execute',
        content: [{ type: 'text', text: 'receipt' }], isError: false, timestamp, durationMs: 45 }] });
    await f.projector.wake();
    const events = f.store.replay(conversationId, 0);
    assert.equal(events.length, 2);
    for (const event of events) assertContract('ProductEvent', event);
    const identities = events.map(event => event.eventId);
    f.documents['pi.live'] = live('answer');
    await f.restart(); await f.projector.wake();
    assert.deepEqual(f.store.replay(conversationId, 0).map(event => event.eventId), identities);
    assert.equal(f.store.all('durable_message').length, 2);
  } finally { await f.close(); }
});


test('a blocking question document commit wakes projection before any tool result or model continuation', async () => {
  const storage = new MemoryStorage(), models = createModels(), faux = fauxProvider(); models.setProvider(faux.provider);
  const harness = await Harness.open(storage, { settings: { progress: { persistWithinMs: 0 } }, models, registry: createRegistry() }, BACKGROUND_CONTEXT);
  let unwatch: (() => Promise<void>) | undefined;
  try {
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } } });
    const placeholder = defineDoc({ checkpointWhen: () => false, kind: 'test.projection', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({}) });
    const source = createDurableProjectionSource({ harness, storage, conversationId: root.id, context: BACKGROUND_CONTEXT,
      documents: { 'aimo.status': placeholder, 'aimo.execution_links': placeholder, 'aimo.snapshot': placeholder, 'pi.live': LiveDoc, 'aimo.questions': RuntimeQuestions } });
    let observed = false;
    unwatch = await source.watch(async () => { observed = !!(await source.documents())['aimo.questions']?.requests?.pending; });
    await root.commit(async tx => { (await tx.doc(RuntimeQuestions, root.id)).requests.pending = { requestId: 'pending', revision: 1, blocking: true, state: 'open', questions: [{ id: 'approve', kind: 'authorization', prompt: 'Approve?' }] }; }, BACKGROUND_CONTEXT);
    const deadline = Date.now() + 2000;
    while (!observed && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(observed, true, 'custom question documents must be visible while the ask is blocked');
    assert.equal((await source.entries(0)).length, 0, 'no model entry was needed to wake projection');
    assert.equal(faux.state.callCount, 0);
  } finally { await unwatch?.(); await harness.close(BACKGROUND_CONTEXT); }
});
test('checkpoint projects a visible partial summary with exact artifacts once across replay', async () => {
  const f = projectionFixture();
  try {
    const artifactRef = { artifactId: 'checkpoint-artifact', version: 1 };
    f.entries.push({ id: 10 as EntryId, conversationId: 1 as ConversationId, kind: 'aimo.checkpoint',
      data: { deliveryId: 'batch', status: 'partial', taskId: '7', summary: 'Verified module', deliverables: [{ artifactRef }] } });
    await f.projector.wake(); await f.projector.wake();
    const events = f.store.replay(conversationId, 0).filter(e => e.type === 'message.completed');
    assert.equal(events.length, 1);
    const message = events[0]!.payload as CompletedProjectionMessage;
    assert.match(message.text, /^Partial result/); assert.deepEqual(message.artifactRefs, [artifactRef]);
    assert.equal(message.runId, '7');
    assertContract('Message', message);
  } finally { await f.close(); }
});


test('native checkpoint projects only proven preview references and preserves native-only batches', async () => {
  const f = projectionFixture();
  try {
    const previewRef = { artifactId: 'native-preview', version: 1 };
    f.entries.push({ id: 11 as EntryId, conversationId: 1 as ConversationId, kind: 'aimo.checkpoint',
      data: { deliveryId: 'native-batch', status: 'partial', taskId: '7', summary: 'Saved native module',
        deliverables: [{ kind: 'rhino_document', targetRef: 'rhino' }, { kind: 'gh_document', targetRef: 'gh' }],
        localDocuments: [{ previewRef }, { previewRef }] } });
    f.entries.push({ id: 12 as EntryId, conversationId: 1 as ConversationId, kind: 'aimo.checkpoint',
      data: { deliveryId: 'native-no-preview', status: 'partial', taskId: '7', summary: 'Saved native module',
        deliverables: [{ kind: 'rhino_document', targetRef: 'rhino' }] } });
    await f.projector.wake();
    const messages = f.store.replay(conversationId, 0).filter(e => e.type === 'message.completed').map(e => e.payload as CompletedProjectionMessage);
    assert.deepEqual(messages.map(m => m.artifactRefs), [[previewRef], []]);
    for (const message of messages) assertContract('Message', message);
  } finally { await f.close(); }
});
