// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '@aimo/contracts';
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { createDurableQuestionBridge, RuntimeQuestions } from '../../../packages/durable-host/src/runtime/index.js';
import { runtimeFixture, context, ctx } from '../../../packages/durable-host/test/durable-runtime-fixture.js';
import { ProjectionEventStore } from '../src/durable/projector-store.js';
import { DurableRuns } from '../src/durable/runs.js';
import { projectQuestionIdentities } from '../src/durable/question-ids.js';
import { ConversationGate } from '../src/host/conversation-gate.js';
import { createQuestionConversationPort, SessionQuestionService, type HostQuestionRecord } from '../src/host/question-service.js';
import type { RunRecord } from '../src/records.js';
import { fixture } from './durable-conversations-fixture.js';

const labels = ['Useful Form Export.3dm', 'Other model.3dm', '保留当前模型'];

for (const kind of ['authorization', 'preference'] as const) for (const selectedIndex of [0, 1, 2]) test(`${kind} questions round-trip ${labels[selectedIndex]} through valid projected IDs`, async () => {
  const f = await fixture();
  const durable = await runtimeFixture('stopped');
  const abort = new AbortController();
  try {
    const bridge = createDurableQuestionBridge(durable.harness, () => durable.root.id);
    const port = createQuestionConversationPort(bridge);
    let opened!: () => void;
    const ready = new Promise<void>(resolve => { opened = resolve; });
    const authority = { authorize: () => ({ ok: true as const, value: undefined }), device: () => ({ ok: true as const, value: undefined }), execution: () => ({ ok: true as const, value: undefined }) };
    const service = new SessionQuestionService(f.service.store, authority, new ConversationGate(), {
      ...port, async opened(...args) { await port.opened(...args); opened(); },
    }, { binding() { throw new Error('unused'); }, async prepareQuestionDecision() { throw new Error('unused'); }, async rebaseQuestion() { throw new Error('unused'); } });
    f.service.store.put('run', 'run', { run: { runId: 'run', conversationId: context.conversationId, revision: 0,
      phase: 'running', outcome: null, acceptedAt: new Date(0).toISOString() } } as RunRecord);
    f.service.store.put('durable_active_run', context.conversationId, 'run');
    const asking = service.ask({ ...context, signal: abort.signal }, { questions: [
      { id: '导出文件 / model.3dm', kind, prompt: 'Which file?', options: labels, default: labels[2] },
      { id: 'question-1', kind: 'information', prompt: 'Notes?' },
    ] });
    await ready;
    const record = f.service.store.all<HostQuestionRecord>('host_question')[0]!;
    const runtime = { host: { questions: service } };
    const runs = new DurableRuns(f.service, runtime as never);
    const events = new ProjectionEventStore(f.service.store);
    const document = await durable.harness.snapshot(RuntimeQuestions, durable.root.id, ctx);
    events.transaction(append => runs.questionEvents(context.conversationId, document!, () => '', new Date(0).toISOString()).forEach(append));
    const projected = f.service.store.replay(context.conversationId, 0)[0]!;
    assertContract('ProductEvent', projected);
    assert.equal(projected.type, 'input.requested');
    if (projected.type !== 'input.requested') throw new Error('Missing input event');
    const [choice, text] = projected.payload.questions;
    assert.equal(choice.kind, 'choice');
    if (choice.kind !== 'choice') throw new Error('Missing choice');
    assert.deepEqual(choice.options.map(option => option.optionId), ['option-1', 'option-2', 'option-3']);
    assert.deepEqual(choice.options.map(option => option.label), labels);
    assert.equal(choice.defaultOptionId, 'option-3');
    assert.equal(choice.assumedOptionId, kind === 'preference' ? 'option-3' : undefined);
    assert.notEqual(choice.questionId, text!.questionId);
    assert.equal(text!.questionId, 'question-1');
    assert.equal(f.service.store.require<RunRecord>('run', 'run').run.inputRequest?.inputRequestId, record.requestId);
    const restarted = new DurableRuns(f.service, runtime as never);
    const answer = { inputRequestId: record.requestId, inputRevision: record.revision, clientRequestId: 'answer', answers: [
      { questionId: choice.questionId, kind: 'choice', optionId: `option-${selectedIndex + 1}` },
      { questionId: text!.questionId, kind: 'text', text: 'Keep a copy.' },
    ] };
    const beforeStale = f.service.store.require<RunRecord>('run', 'run').run;
    await assert.rejects(restarted.answer(context, '', { ...answer, inputRevision: record.revision + 1 }),
      (error: any) => error.status === 409 && error.error.code === 'input_stale');
    assert.deepEqual(f.service.store.require<RunRecord>('run', 'run').run, beforeStale);
    assert.equal(f.service.store.require<HostQuestionRecord>('host_question', record.requestId).state, 'open');
    await assert.rejects(restarted.answer(context, '', { ...answer, answers: [{ ...answer.answers[0], optionId: 'option-99' }, answer.answers[1]] }), /Unknown option/);
    await restarted.answer(context, '', answer);
    const expected = [{ id: record.questions[0]!.id, answer: labels[selectedIndex] }, { id: 'question-1', answer: 'Keep a copy.' }];
    assert.deepEqual(f.service.store.require<HostQuestionRecord>('host_question', record.requestId).answers, expected);
    const asked = await asking;
    assert.ok(asked.ok);
    if (kind === 'authorization') assert.deepEqual(asked.value, { answers: expected });
    const entries = (await durable.root.entries({}, 100, undefined, ctx)).items;
    if (kind === 'preference') {
      assert.ok(JSON.stringify(entries).includes(labels[selectedIndex]!));
      durable.faux.setResponses([transcript => {
        assert.ok(JSON.stringify(transcript).includes(labels[selectedIndex]!));
        return fauxAssistantMessage('received choice');
      }]);
      const result = await (await durable.root.submit({ type: 'input', content: 'Continue with the answer.' }, ctx)).wait(ctx);
      assert.equal(result.status, 'done');
      assert.equal(durable.faux.state.callCount, 1);
    }
  } finally { abort.abort(); await durable.close(); await f.close(); }
});

test('question normalization preserves protocol IDs and prevents collisions with positional fallbacks', () => {
  const identities = projectQuestionIdentities([
    { id: '中文', kind: 'information', prompt: 'First?' },
    { id: 'question-1', kind: 'information', prompt: 'Second?' },
    { id: 'space in id', kind: 'information', prompt: 'Third?' },
    { id: 'x'.repeat(129), kind: 'information', prompt: 'Fourth?' },
  ]);
  assert.equal(new Set(identities.map(identity => identity.questionId)).size, 4);
  for (const identity of identities) assertContract('ProtocolId', identity.questionId);
  assert.equal(identities[1]!.questionId, 'question-1');
});

test('reprojecting an earlier valid text-as-ID question publishes its new positional choices', async () => {
  const f = await fixture();
  const conversationId = 'conversation', runId = 'run', occurredAt = new Date(0).toISOString();
  try {
    const inputRequest = { inputRequestId: 'question', inputRevision: 1, runId, createdAt: occurredAt,
      status: 'open' as const, blocking: true, questions: [{ questionId: 'scope', kind: 'choice' as const, prompt: 'Accept?', required: true,
        options: [{ optionId: 'accept', label: 'accept' }, { optionId: 'reject', label: 'reject' }] }] };
    const events = new ProjectionEventStore(f.service.store);
    events.transaction(append => append({ eventId: `${conversationId}:q:question:1:open`, conversationId, runId, occurredAt,
      type: 'input.requested', payload: inputRequest } as never));
    f.service.store.put('run', runId, { run: { runId, conversationId, revision: 0, phase: 'running', outcome: null,
      acceptedAt: occurredAt, inputRequest } } as RunRecord);
    f.service.store.put('durable_active_run', conversationId, runId);
    const runs = new DurableRuns(f.service, {} as never);
    events.transaction(append => runs.questionEvents(conversationId, { requests: { question: { requestId: 'question', revision: 1,
      state: 'open', blocking: true, questions: [{ id: 'scope', kind: 'scope', prompt: 'Accept?', options: ['accept', 'reject'] }] } } },
    () => '', occurredAt).forEach(append));
    const projected = f.service.store.replay(conversationId, 0);
    assert.equal(projected.length, 2);
    assert.notEqual(projected[0]!.eventId, projected[1]!.eventId);
    assert.equal(projected[1]!.type, 'input.requested');
    if (projected[1]!.type === 'input.requested' && projected[1]!.payload.questions[0].kind === 'choice') {
      assert.deepEqual(projected[1]!.payload.questions[0].options.map(option => option.optionId), ['option-1', 'option-2']);
    }
  } finally { await f.close(); }
});
