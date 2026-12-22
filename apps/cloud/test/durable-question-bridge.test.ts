// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDurableStorage } from '../../../packages/durable-host/src/storage.js';
import { createDurableQuestionBridge, RuntimeStatus } from '../../../packages/durable-host/src/runtime/index.js';
import { runtimeFixture, context, ctx } from '../../../packages/durable-host/test/durable-runtime-fixture.js';
import { busyFixture } from '../../../packages/durable-host/test/durable-busy-fixture.js';
import { ConversationGate } from '../src/host/conversation-gate.js';
import { Store } from '../src/store.js';
import { SessionQuestionService, createQuestionConversationPort } from '../src/host/question-service.js';

const question = { requestId: 'q', revision: 1, blocking: false, state: 'answered',
  questions: [{ id: 'color', kind: 'preference' as const, prompt: 'Color?', options: ['blue', 'red'] }],
  answers: [{ id: 'color', answer: 'red' }] };
const delivery = { requestId: 'question-answer:q:1', content: 'red', question, whenBusy: 'steer' as const };

for (const state of ['stopped', 'delivered'] as const) test(`question answer after ${state} is a deduplicated passive entry`, async () => {
  const f = await runtimeFixture(state);
  try {
    const bridge = createDurableQuestionBridge(f.harness, () => f.root.id);
    await f.gate.run(context, () => bridge.submit(context, delivery));
    await f.gate.run(context, () => bridge.write(context, delivery));
    assert.equal((await f.root.entries({}, 100, undefined, ctx)).items.filter(entry => entry.kind === 'aimo.question-answer').length, 1);
    assert.equal(f.faux.state.callCount, 0);
  } finally { await f.close(); }
});

test('question startup recovery after the Durable answer commit writes no duplicate and makes no provider request', async () => {
  const directory = mkdtempSync(join(import.meta.dirname, './.questions-'));
  const storagePath = join(directory, 'questions.sqlite');
  const f = await runtimeFixture('stopped', await openDurableStorage(storagePath) as never);
  let active = f;
  let store = new Store(directory, true);
  try {
    const bridge = createDurableQuestionBridge(f.harness, () => f.root.id);
    const port = createQuestionConversationPort(bridge);
    const authority = { authorize: () => ({ ok: true as const, value: undefined }), device: () => ({ ok: true as const, value: undefined }), execution: () => ({ ok: true as const, value: undefined }) };
    const scope = { binding() { throw new Error('unused'); }, async prepareQuestionDecision() { throw new Error('unused'); }, async rebaseQuestion() { throw new Error('unused'); } };
    const first = new SessionQuestionService(store, authority, new ConversationGate(), { ...port,
      async deliver(...args) { await port.deliver(...args); throw new Error('Crash before local delivery acknowledgement'); } }, scope);
    const asked = await first.ask(context, { questions: question.questions });
    assert.ok(asked.ok && 'requestId' in asked.value);
    const record = store.all<import('../src/host/question-service.js').HostQuestionRecord>('host_question')[0]!;
    await assert.rejects(first.answer(context, { requestId: record.requestId, expectedRevision: record.revision, answers: question.answers }), /local delivery acknowledgement/);
    assert.equal(store.get<typeof record>('host_question', record.requestId)?.delivery, 'pending');
    await f.close();
    store.close(); store = new Store(directory);
    active = await runtimeFixture('stopped', await openDurableStorage(storagePath) as never);
    const recovered = new SessionQuestionService(store, authority, new ConversationGate(), createQuestionConversationPort(createDurableQuestionBridge(active.harness, () => active.root.id)), scope);
    assert.equal((await recovered.recover(context)).ok, true);
    assert.equal(store.get<typeof record>('host_question', record.requestId)?.delivery, 'delivered');
    assert.equal((await active.root.entries({}, 100, undefined, ctx)).items.filter(entry => entry.kind === 'aimo.question-answer').length, 1);
    assert.equal(active.faux.state.callCount, 0);
  } finally { await active.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

for (const state of ['stopped', 'delivered'] as const) test(`a queued question answer becomes passive at ${state} and is not replayed`, async () => {
  const f = await busyFixture();
  try {
    const bridge = createDurableQuestionBridge(f.harness, () => f.root.id);
    await f.gate.run(context, () => bridge.submit(context, delivery));
    assert.equal((await f.harness.commit(tx => tx.submissionByRequest(f.root.id, delivery.requestId), ctx))?.status, 'queued');
    if (state === 'stopped') await f.receipts.stop(context);
    else await f.harness.commit(async tx => { (await tx.doc(RuntimeStatus, f.root.id)).state = 'delivered'; }, ctx);
    await f.gate.run(context, () => bridge.recoverPassive(context));
    await f.gate.run(context, () => bridge.recoverPassive(context));
    const submission = await f.harness.commit(tx => tx.submissionByRequest(f.root.id, delivery.requestId), ctx);
    assert.equal(submission?.status, 'unanswered'); assert.equal(submission?.entry, undefined);
    assert.equal((await f.root.entries({}, 100, undefined, ctx)).items.filter(entry => entry.kind === 'aimo.question-answer').length, 1);
    assert.equal(f.faux.state.callCount, 1);
  } finally { f.release(); await f.close(); }
});
