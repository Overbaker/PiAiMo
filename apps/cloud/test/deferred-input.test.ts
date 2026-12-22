// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * aimo-run-latency-economy tasks 4.8, 4.9 and 4.11: YOLO design questions do not block (D16) and a late answer is
 * delivered once to the running model, or refused with run_not_running after the run ended (D17). The property test
 * uses a seeded generator (`random`); a failure names its seed. The scripted model drains the notice inbox the way
 * EmbeddedPi's context handler does; the last test drives the real EmbeddedPi drain with a stub provider.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { AssistantMessage, Context } from '@earendil-works/pi-ai';
import type { InputQuestion, TargetAddress } from '@aimo/contracts';
import { EmbeddedPi, bundleRef, loadBundle } from '../src/pi.js';
import type { PiCallbacks, PiSession } from '../src/pi.js';
import type { AiMoSessionService } from '../src/sessions.js';
import { deferQuestions } from '../src/approval-mode.js';
import { id } from '../src/store.js';
import { actor, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';
import { deferred, random } from './worker-property-fixture.js';

const spacing: InputQuestion = { questionId: 'spacing', kind: 'choice', prompt: '百叶间距？', required: true, options: [{ optionId: 's150', label: '150 mm' }, { optionId: 's200', label: '200 mm' }], defaultOptionId: 's150' };
const note: InputQuestion = { questionId: 'note', kind: 'text', prompt: '其它要求？', required: false };
const code = (error: unknown) => (error as { error?: { code?: string } }).error?.code ?? String(error);

test('deferQuestions states the default, else the first option, and never trusts a model-supplied assumption', () => {
  const { questions, assumed } = deferQuestions([spacing, { ...spacing, questionId: 'b', defaultOptionId: 'missing', assumedOptionId: 's200' } as InputQuestion, { ...spacing, questionId: 'c', defaultOptionId: undefined } as InputQuestion, note]);
  assert.deepEqual(questions.map(question => question.kind === 'choice' ? [question.assumedOptionId, question.defaultOptionId] : null), [['s150', 's150'], ['s150', undefined], ['s150', undefined], null]);
  assert.deepEqual(assumed.map(value => value.label ?? value.kind), ['150 mm', '150 mm', '150 mm', 'text']);
  assert.throws(() => deferQuestions([{ questionId: 't', kind: 'target', prompt: 'Which?', required: true, targets: [{ kind: 'router_local', deviceId: 'd' }] }]), /always wait/);
});

async function fixture(work: (callbacks: PiCallbacks, service: AiMoSessionService, runId: string, signal: AbortSignal) => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-deferred-input-')); let service!: AiMoSessionService;
  const failures: unknown[] = [];
  const factory = new ManagedPiFactory(async (_manager, callbacks, context, signal) => { try { await work(callbacks, service, context.runId, signal); } catch (error) { failures.push(error); throw error; } });
  service = serviceAt(directory, factory, true);
  const auth = service.auth as unknown as Record<string, unknown>;
  auth.useDevice = (_principal: string, deviceId: string) => ({ deviceId, connectionState: 'online' });
  return { service, failures, close: async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('YOLO: choice/text questions return at once and the run stays running; a target question still waits; ask still waits', async () => {
  for (const [mode, questions, blocks] of [['yolo', [spacing, note], false], ['yolo', [spacing, { questionId: 't', kind: 'target', prompt: 'Which document?', required: true, targets: [{ kind: 'router_local', deviceId: 'dev' } as TargetAddress] }], true], ['ask', [spacing], true]] as const) {
    let result: unknown; const seen: string[] = [];
    const f = await fixture(async (callbacks, service, runId, signal) => {
      try { result = await callbacks.requestInput(questions as unknown as InputQuestion[], signal, 'ask-1'); } catch (error) { result = code(error); }
      seen.push(service.getRun(actor, runId).run.phase);
      await callbacks.complete('Done.', []);
    });
    try {
      const task = newTask(f.service); const receipt = f.service.submit(actor, task.conversation.conversationId, { ...task.intent, approvalMode: mode });
      if (blocks) {
        await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'waiting_input', 'Blocking question did not wait');
        assert.notEqual(f.service.getRun(actor, receipt.runId).run.inputRequest!.blocking, false);
        f.service.cancel(actor, receipt.runId, id());
      } else {
        await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'terminal', 'Deferred run did not finish');
        assert.deepEqual(seen, ['running']);
        const value = result as { deferred: boolean; questionIds: string[]; assumed: Array<{ questionId: string; optionId?: string }>; guidance: string };
        assert.equal(value.deferred, true); assert.deepEqual(value.questionIds, ['spacing', 'note']);
        assert.deepEqual(value.assumed.map(item => item.optionId ?? null), ['s150', null]); assert.match(value.guidance, /aimo\.input-answer/);
        const run = f.service.runView(actor, receipt.runId);
        assert.equal(run.inputRequest, undefined, 'blocking slot stays separate');
        assert.equal(run.taskActions, undefined, 'terminal deferred requests leave the projection');
        const stored = f.service.store.all<import('@aimo/contracts').InputRequest>('deferred_input_request')[0]!;
        assert.equal(stored.blocking, false);
        assert.equal((stored.questions[0] as Extract<InputQuestion, { kind: 'choice' }>).assumedOptionId, 's150');
        const events = f.service.store.replay(task.conversation.conversationId, 0).filter(event => event.type === 'input.requested');
        assert.equal(events.length, 1); assert.equal((events[0]!.payload as { blocking?: boolean }).blocking, false);
      }
    } finally { await f.close(); }
  }
});

// ---------------------------------------------------------------------------------------------------------------
// 4.11 — an answer while running is injected exactly once (between turns, while the final tool runs, or replayed);
// after the run ended it is refused with run_not_running and never injected.
// ---------------------------------------------------------------------------------------------------------------
test('PBT answer once: running answers are delivered exactly once; answers after the end are refused and never delivered', { timeout: 120_000 }, async () => {
  for (let seed = 1; seed <= 24; seed++) {
    const rng = random(seed * 7727), turns = 1 + rng.int(3);
    // Arrival: before drain k (k < turns), after the last drain while aimo_complete runs (turns), or after the end.
    const arrival = rng.pick([...Array.from({ length: turns + 1 }, (_, k) => k), 'terminal' as const]);
    const repeats = 1 + rng.int(3), fresh = rng.chance(0.5);
    const gates = Array.from({ length: turns + 1 }, () => deferred<void>()), waiting = new Set<number>();
    const drained: string[] = []; let completeRefusals = 0;
    const f = await fixture(async (callbacks, _service, _runId, signal) => {
      await callbacks.requestInput([spacing], signal, 'ask-1');
      const drain = () => { const items = (callbacks.noticeInbox?.() ?? []).filter(item => item.customType === 'aimo.input-answer'); drained.push(...items.map(item => item.id)); callbacks.noticeDelivered?.(items.map(item => item.id)); };
      for (let k = 0; k <= turns; k++) { waiting.add(k); await gates[k]!.promise; if (k < turns) drain(); }
      for (;;) { try { await callbacks.complete('Done with the assumed spacing.', []); break; } catch (error) { if (code(error) !== 'input_answer_pending') throw error; completeRefusals++; drain(); } }
    });
    try {
      const task = f.service; const t = newTask(task);
      const receipt = task.submit(actor, t.conversation.conversationId, { ...t.intent, approvalMode: 'yolo' });
      await eventually(() => task.runView(actor, receipt.runId).taskActions?.[0]?.status === 'open', `seed ${seed}: deferred question not published`);
      const input = task.runView(actor, receipt.runId).taskActions![0]!;
      const request = { clientRequestId: id(), inputRequestId: input.actionId, inputRevision: input.revision, answers: [{ questionId: 'spacing', kind: 'choice' as const, optionId: 's200' }] };
      const outcomes: string[] = [];
      const answer = () => { for (let i = 0; i < repeats; i++) { try { task.answer(actor, receipt.runId, i && fresh ? { ...request, clientRequestId: id() } : request); outcomes.push('ok'); } catch (error) { outcomes.push(code(error)); } } };
      for (let k = 0; k <= turns; k++) {
        await eventually(() => waiting.has(k), `seed ${seed}: model did not reach turn ${k}`);
        if (arrival === k) answer();
        gates[k]!.resolve();
      }
      await eventually(() => task.getRun(actor, receipt.runId).run.phase === 'terminal', `seed ${seed}: run did not finish`);
      if (arrival === 'terminal') answer();
      assert.deepEqual(f.failures, [], `seed ${seed}`);
      const where = `seed ${seed} arrival ${arrival} turns ${turns} repeats ${repeats} fresh ${fresh}`;
      if (arrival === 'terminal') {
        assert.deepEqual(outcomes, Array(repeats).fill('run_not_running'), where);
        assert.deepEqual(drained, [], where); assert.equal(task.store.all('deferred_input_answer').length, 0, where);
      } else {
        assert.equal(outcomes[0], 'ok', where);
        // A replay of the same request returns the receipt; a different request finds the question already answered.
        for (const value of outcomes.slice(1)) assert.equal(value, fresh ? 'input_stale' : 'ok', where);
        assert.equal(drained.length, 1, where + ': delivered exactly once'); assert.equal(completeRefusals, arrival === turns ? 1 : 0, where);
        assert.equal(task.store.all<{ deliveredAt?: string }>('deferred_input_answer').filter(value => value.deliveredAt).length, 1, where);
        assert.equal(task.getRun(actor, receipt.runId).run.outcome, 'succeeded', where);
      }
    } finally { await f.close(); }
  }
});

test('the injected aimo.input-answer names the answer and the assumption it replaces', async () => {
  let items: ReturnType<NonNullable<PiCallbacks['noticeInbox']>> = [];
  const gate = deferred<void>(), reached = deferred<void>();
  const f = await fixture(async (callbacks, _service, _runId, signal) => {
    await callbacks.requestInput([spacing], signal, 'ask-1'); reached.resolve(); await gate.promise;
    items = (callbacks.noticeInbox?.() ?? []).filter(item => item.customType === 'aimo.input-answer'); callbacks.noticeDelivered?.(items.map(item => item.id));
    await callbacks.complete('Done.', []);
  });
  try {
    const t = newTask(f.service); const receipt = f.service.submit(actor, t.conversation.conversationId, { ...t.intent, approvalMode: 'yolo' });
    await reached.promise; const input = f.service.runView(actor, receipt.runId).taskActions![0]!;
    f.service.answer(actor, receipt.runId, { clientRequestId: id(), inputRequestId: input.actionId, inputRevision: input.revision, answers: [{ questionId: 'spacing', kind: 'choice', optionId: 's200' }] });
    assert.equal(f.service.getRun(actor, receipt.runId).run.phase, 'running', 'answering does not stop or restart the run');
    gate.resolve(); await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'terminal', 'Run did not finish');
    assert.equal(items.length, 1);
    const body = JSON.parse(items[0]!.content);
    assert.deepEqual(body.answers, [{ questionId: 'spacing', prompt: '百叶间距？', optionId: 's200', label: '200 mm', assumed: '150 mm', changed: true }]);
  } finally { await f.close(); }
});

// ---------------------------------------------------------------------------------------------------------------
// The real EmbeddedPi context handler injects an aimo.input-answer item once, and never again after a reopen.
// ---------------------------------------------------------------------------------------------------------------
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const providerId = 'aimo-input-answer', modelId = 'capture';
function reply(content: AssistantMessage['content'], reason: 'stop' | 'toolUse' = 'stop') {
  const message: AssistantMessage = { role: 'assistant', content, stopReason: reason, api: 'openai-completions', provider: providerId, model: modelId, timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } } };
  const events = createAssistantMessageEventStream(); events.push({ type: 'start', partial: message }); events.push({ type: 'done', reason, message }); return events;
}
const answers = (context: Context) => context.messages.filter(m => m.role === 'user' && /input-answer:run:/.test(JSON.stringify(m.content)));

test('EmbeddedPi delivers an aimo.input-answer once, at the next request, and not again after reopening', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-input-answer-pi-'));
  let session: PiSession | undefined;
  const inbox: Array<{ id: string; customType: 'aimo.input-answer'; content: string }> = [], contexts: Context[] = [], acknowledged: string[] = [];
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(providerId, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: modelId, name: 'capture', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (_model, context) => {
      contexts.push(JSON.parse(JSON.stringify(context)) as Context);
      if (contexts.length === 1) {
        // The person answers while the first tool call runs.
        const itemId = 'input-answer:run:q1';
        inbox.push({ id: itemId, customType: 'aimo.input-answer', content: JSON.stringify({ id: itemId, answers: [{ questionId: 'spacing', label: '200 mm' }] }) });
        return reply([{ type: 'toolCall', id: id(), name: 'aimo_read_skill', arguments: { name: 'aimo' } }], 'toolUse');
      }
      return reply([{ type: 'text', text: 'Adjusted to 200 mm.' }]);
    } });
    await runtime.setRuntimeApiKey(providerId, 'test-only');
    const bundle = loadBundle();
    // Retain delivered items too: repeated inbox snapshots must not repeat successful acknowledgements.
    const callbacks: PiCallbacks = { toolSurface: async () => ({ target: null, preference: 'auto' }), discover: async () => ({}), execute: async () => ({}), requestInput: async () => [], createCode: async () => ({ artifactId: id(), version: 1 }),
      complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {}, noticeInbox: () => inbox, noticeDelivered: ids => acknowledged.push(...ids) };
    const context = { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Build it.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [], approvalMode: 'yolo' as const } };
    session = await new EmbeddedPi({ provider: providerId, model: modelId, modelRuntime: runtime }).open({ transcriptPath: join(directory, 'session.jsonl'), workingDirectory: directory, bundle, callbacks });
    await session.prompt('Build it.', context);
    assert.equal(contexts.length, 2);
    assert.equal(answers(contexts[0]!).length, 0);
    assert.equal(answers(contexts[1]!).length, 1, 'delivered with the next model request');
    assert.deepEqual(acknowledged, ['input-answer:run:q1']);
    await session.continue!('Continue before reopening.');
    assert.equal(answers(contexts.at(-1)!).length, 1);
    assert.deepEqual(acknowledged, ['input-answer:run:q1'], 'retained inbox item is acknowledged only once in this session');
    session.dispose(); session = undefined;
    // Even if the service offered it again, the reopened session knows from its transcript that it was delivered.
    acknowledged.length = 0;
    const reopened = await new EmbeddedPi({ provider: providerId, model: modelId, modelRuntime: runtime }).open({ transcriptPath: join(directory, 'session.jsonl'), workingDirectory: directory, bundle, callbacks });
    session = reopened; await reopened.continue!('Continue.');
    assert.equal(answers(contexts.at(-1)!).length, 1, 'the one delivered message stays in place and is not appended again');
    assert.deepEqual(acknowledged, ['input-answer:run:q1'], 'reconcile the crash window after transcript flush but before acknowledgement');
    await reopened.continue!('Continue after reconciliation.');
    assert.equal(answers(contexts.at(-1)!).length, 1);
    assert.deepEqual(acknowledged, ['input-answer:run:q1'], 'successful recovery acknowledgement is not repeated');
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});


test('an answer accepted after complete invalidates it and forces another turn before finalization', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-answer-barrier-'));
  const completed = deferred<void>(), finish = deferred<void>();
  let continued = 0, delivered = 0;
  const factory = new ManagedPiFactory(async (_manager, callbacks) => {
    await callbacks.requestInput([spacing], undefined, 'ask');
    await callbacks.requestInput([note], undefined, 'ask-note');
    await callbacks.complete('Original assumption.', []);
    completed.resolve(); await finish.promise;
  });
  let sealedAnswer = '';
  const service = serviceAt(directory, { history: path => factory.history(path), open: async options => ({
    ...await factory.open(options),
    continue: async () => {
      continued++;
      const items = options.callbacks.noticeInbox!(); delivered += items.length;
      options.callbacks.noticeDelivered!(items.map(item => item.id));
      await options.callbacks.complete('Adjusted to answer.', []);
    },
    seal: runId => {
      const input = service.store.all<import('@aimo/contracts').InputRequest>('deferred_input_request').find(a => a.runId === runId && a.questions[0]?.questionId === 'note')!;
      try { service.answer(actor, runId, { clientRequestId: id(), inputRequestId: input.inputRequestId, inputRevision: 0, answers: [] }); } catch (error) { sealedAnswer = code(error); }
    },
  }) }, true);
  try {
    const t = newTask(service), receipt = service.submit(actor, t.conversation.conversationId, { ...t.intent, approvalMode: 'yolo' });
    await completed.promise;
    const input = service.runView(actor, receipt.runId).taskActions!.find(a => a.questions[0]?.questionId === 'spacing')!;
    service.answer(actor, receipt.runId, { clientRequestId: id(), inputRequestId: input.actionId, inputRevision: 0, answers: [{ questionId: 'spacing', kind: 'choice', optionId: 's200' }] });
    assert.equal(service.getRun(actor, receipt.runId).completion, undefined, 'acceptance invalidates previous completion');
    finish.resolve();
    await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'did not finalize');
    assert.equal(continued, 1); assert.equal(delivered, 1);
    assert.equal(sealedAnswer, 'run_not_running', 'finalization closes admission before sealing the transcript');
    assert.equal(service.getRun(actor, receipt.runId).run.outcome, 'succeeded');
  } finally { finish.resolve(); await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('deferred requests survive later publications and blocking input; tool-call replay is idempotent', async () => {
  const reached = deferred<void>();
  const f = await fixture(async (callbacks, _service, _run, signal) => {
    await callbacks.requestInput([spacing], signal, 'ask-a');
    await callbacks.requestInput([note], signal, 'ask-b');
    await callbacks.requestInput([spacing], signal, 'ask-a');
    reached.resolve();
    await callbacks.requestInput([{ questionId: 'target', kind: 'target', prompt: 'Which?', required: true, targets: [{ kind: 'router_local', deviceId: 'dev' }] }], signal, 'ask-target');
  });
  try {
    const t = newTask(f.service), receipt = f.service.submit(actor, t.conversation.conversationId, { ...t.intent, approvalMode: 'yolo' });
    await reached.promise;
    await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'waiting_input', 'blocking question missing');
    const actions = f.service.runView(actor, receipt.runId).taskActions!;
    assert.equal(actions.length, 3, 'all deferred and blocking questions remain visible');
    const action = actions.find(action => action.questions[0]?.questionId === 'spacing')!;
    f.service.decideTaskAction(actor, receipt.runId, action.actionId, { clientRequestId: id(), expectedRevision: action.revision, answers: [{ questionId: 'spacing', kind: 'choice', optionId: 's200' }] });
    assert.equal(f.service.getRun(actor, receipt.runId).run.phase, 'waiting_input');
    assert.equal(f.service.store.replay(t.conversation.conversationId, 0).filter(event => event.type === 'input.requested').length, 3);
    f.service.cancel(actor, receipt.runId, id());
  } finally { await f.close(); }
});

test('deferred capacity reserves a blocking slot, answers free slots, and projection follows publication order', async () => {
  const published = deferred<void>(), refill = deferred<void>();
  const errors: string[] = [];
  const f = await fixture(async (callbacks, _service, _run, signal) => {
    for (let i = 0; i < 17; i++) {
      try { await callbacks.requestInput([{ ...note, questionId: `q${i}` }], signal, `ask-${i}`); }
      catch (error) { errors.push(code(error)); assert.match((error as Error).message, /assumptions.*earlier.*answered/i); }
    }
    // Retrying a published tool call at capacity must not consume another slot or fail.
    await callbacks.requestInput([{ ...note, questionId: 'q0' }], signal, 'ask-0');
    published.resolve(); await refill.promise;
    for (let i = 17; i < 19; i++) await callbacks.requestInput([{ ...note, questionId: `q${i}` }], signal, `ask-${i}`);
    await callbacks.requestInput([{ questionId: 'target', kind: 'target', prompt: 'Which?', required: true, targets: [{ kind: 'router_local', deviceId: 'dev' }] }], signal, 'ask-target');
  });
  try {
    const t = newTask(f.service), receipt = f.service.submit(actor, t.conversation.conversationId, { ...t.intent, approvalMode: 'yolo' });
    await published.promise;
    assert.deepEqual(errors, ['deferred_input_capacity', 'deferred_input_capacity']);
    const actions = f.service.runView(actor, receipt.runId).taskActions!;
    assert.equal(actions.length, 15);
    assert.deepEqual(actions.map(a => a.questions[0]!.questionId), Array.from({ length: 15 }, (_, i) => `q${i}`));
    assert.equal(f.service.store.all('deferred_input_request').length, 15);
    assert.equal(f.service.store.replay(t.conversation.conversationId, 0).filter(e => e.type === 'input.requested').length, 15, 'capacity failures publish nothing');
    for (const action of actions.slice(0, 2)) f.service.decideTaskAction(actor, receipt.runId, action.actionId, { clientRequestId: id(), expectedRevision: action.revision, answers: [{ questionId: action.questions[0]!.questionId, kind: 'text', text: 'Proceed with the assumption.' }] });
    assert.equal(f.service.runView(actor, receipt.runId).taskActions!.length, 13);
    assert.equal(f.service.store.all<{ status: string }>('deferred_input_request').filter(i => i.status === 'answered').length, 2, 'answers remain in history');
    refill.resolve();
    await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'waiting_input', 'blocking question missing');
    const combined = f.service.runView(actor, receipt.runId).taskActions!;
    assert.equal(combined.length, 16, '15 deferred plus one blocking request is contract-valid');
    assert.deepEqual(combined.map(a => a.questions[0]!.questionId), [...Array.from({ length: 13 }, (_, i) => `q${i + 2}`), 'q17', 'q18', 'target']);
    f.service.cancel(actor, receipt.runId, id());
    await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'terminal', 'run did not close');
    assert.equal((f.service.runView(actor, receipt.runId).taskActions ?? []).filter(a => a.blocking === false).length, 0);
    assert.equal(f.service.store.all('deferred_input_request').length, 17, 'terminal closure preserves history');
  } finally { refill.resolve(); await f.close(); }
});
