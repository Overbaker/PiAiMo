// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { SessionQuestionService, type HostQuestionRecord, type QuestionConversationPort } from '../src/host/question-service.js';
import { context, deferred, interactionFixture, value } from './host-interaction-fixture.js';

function runtime() {
  const opened: HostQuestionRecord[] = [], delivered: { record: HostQuestionRecord; resumeTool: boolean }[] = [];
  let next = deferred<HostQuestionRecord>();
  const ids = new Set<string>();
  let fail = false;
  const port: QuestionConversationPort = {
    opened: async (_context, record) => { opened.push(record); next.resolve(record); },
    deliver: async (_context, record, resumeTool) => {
      const id = `question-answer:${record.requestId}:${record.revision}`;
      if (!ids.has(id)) { ids.add(id); delivered.push({ record, resumeTool }); }
      if (fail) { fail = false; throw new Error('crash after Durable answer commit'); }
    },
  };
  return { port, opened, delivered, ids, next: () => next.promise, reset: () => { next = deferred(); }, crash: () => { fail = true; } };
}

test('P12: only the current authorized revision accepts one complete answer, including after service restart', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.record({ newQuestion: fc.boolean(), hostile: fc.boolean(), stale: fc.boolean(), restart: fc.boolean() }), { minLength: 1, maxLength: 20 }), async actions => {
    const f = interactionFixture(), r = runtime();
    let service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
    const all: HostQuestionRecord[] = [];
    let accepted = 0;
    try {
      for (const action of actions) {
        if (action.newQuestion || !all.length) {
          value(await service.ask(context, { questions: [{ id: 'color', kind: 'preference', prompt: 'Color?', default: 'blue', options: ['blue', 'red'] }] }));
          all.push(r.opened.at(-1)!);
        }
        if (action.restart) { service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope); value(await service.recover(context)); }
        const record = all.at(-1)!;
        const previous = value(service.read(context, record.requestId));
        const result = await service.answer(action.hostile ? { ...context, tenant: 'foreign' } : context, {
          requestId: record.requestId, expectedRevision: record.revision - Number(action.stale), answers: [{ id: 'color', answer: 'red' }],
        });
        const valid = !action.hostile && !action.stale && previous.state === 'open';
        assert.equal(result.ok, valid); if (valid) accepted++;
        const old = all[0]!;
        if (old !== record) assert.equal((await service.answer(context, { requestId: old.requestId, expectedRevision: old.revision, answers: [{ id: 'color', answer: 'red' }] })).ok, false);
      }
      assert.equal(r.delivered.length, accepted);
      assert.equal(r.ids.size, accepted);
    } finally { f.close(); }
  }), { seed: 5612, numRuns: 70 });
});

test('blocking questions ignore defaults, suspend, and stay open after stop; a later answer becomes user input', async () => {
  for (const kind of ['authorization', 'target'] as const) {
    const f = interactionFixture(), r = runtime(), stop = new AbortController();
    const service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
    try {
      let settled = false;
      const ask = service.ask({ ...context, signal: stop.signal }, { questions: [{ id: 'q', kind, prompt: 'Proceed?', default: 'yes', options: ['yes', 'no'] }] }).then(result => { settled = true; return result; });
      const record = await r.next();
      assert.equal(settled, false); assert.equal(value(service.read(context, record.requestId)).state, 'open');
      stop.abort(); assert.equal((await ask).ok, false);
      assert.equal(value(service.read(context, record.requestId)).state, 'open');
      value(await service.answer(context, { requestId: record.requestId, expectedRevision: record.revision, answers: [{ id: 'q', answer: 'no' }] }));
      assert.equal(r.delivered.length, 1); assert.equal(r.delivered[0]!.resumeTool, false);
    } finally { stop.abort(); f.close(); }
  }
});

test('an active blocking ask resumes through its answer without a duplicate injected input', async () => {
  const f = interactionFixture(), r = runtime();
  const service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
  try {
    const ask = service.ask(context, { questions: [{ id: 'q', kind: 'target', prompt: 'Which target?' }] });
    const record = await r.next();
    value(await service.answer(context, { requestId: record.requestId, expectedRevision: record.revision, answers: [{ id: 'q', answer: 'target A' }] }));
    assert.deepEqual(value(await ask), { answers: [{ id: 'q', answer: 'target A' }] });
    assert.equal(r.delivered[0]!.resumeTool, true);
  } finally { f.close(); }
});

test('late assumable answers recover exactly once after a crash between delivery and acknowledgment', async () => {
  const f = interactionFixture(), r = runtime();
  let service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
  try {
    const assumed = value(await service.ask(context, { questions: [{ id: 'q', kind: 'information', prompt: 'Any details?', default: 'none' }] }));
    assert.equal('status' in assumed && assumed.status, 'assumed');
    const record = r.opened[0]!; r.crash();
    await assert.rejects(service.answer(context, { requestId: record.requestId, expectedRevision: record.revision, answers: [{ id: 'q', answer: 'new details' }] }), /crash/);
    assert.equal(value(service.read(context, record.requestId)).delivery, 'pending');
    service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
    value(await service.recover(context)); value(await service.recover(context));
    assert.equal(r.delivered.length, 1); assert.equal(value(service.read(context, record.requestId)).delivery, 'delivered');
  } finally { f.close(); }
});

test('scope answers bind a proposal and commit scope acceptance atomically; stale scope supersedes the question', async () => {
  const f = interactionFixture(), r = runtime(), stop = new AbortController();
  const service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
  try {
    assert.equal((await service.ask(context, { questions: [{ id: 's', kind: 'scope', prompt: 'Expand?', default: 'accept' }] })).ok, false);
    f.observed.add(f.refs[0]!);
    const proposal = value(await f.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef: f.refs[0]!, op: 'add', role: 'editable' }] }));
    const ask = service.ask({ ...context, signal: stop.signal }, { questions: [{ id: 's', kind: 'scope', prompt: 'Expand?', proposalId: proposal.proposalId, expectedScopeRevision: proposal.expectedRevision }] });
    const first = await r.next();
    value(await f.scope.propose(context, { expectedRevision: 0, changes: [] }));
    const stale = await service.answer(context, { requestId: first.requestId, expectedRevision: first.revision, answers: [{ id: 's', answer: 'accept' }] });
    assert.equal(stale.ok, false); if (!stale.ok) assert.equal(stale.error.code, 'scope_stale');
    const next = r.opened.at(-1)!;
    assert.equal(next.revision > first.revision, true); assert.equal(next.bindings.s!.expectedScopeRevision, 1);
    assert.deepEqual(value(await f.scope.read(context)).entries, []);
    value(await service.answer(context, { requestId: next.requestId, expectedRevision: next.revision, answers: [{ id: 's', answer: 'accept' }] }));
    assert.equal(value(await f.scope.read(context)).entries[0]!.targetRef, f.refs[0]);
    assert.deepEqual(value(await ask), { answers: [{ id: 's', answer: 'accept' }] });
    assert.equal(value(service.read(context, next.requestId)).state, 'answered');
    assert.equal((await service.answer(context, { requestId: next.requestId, expectedRevision: next.revision, answers: [{ id: 's', answer: 'accept' }] })).ok, false);
  } finally { stop.abort(); f.close(); }
});

test('scope mutation rolls back with the answer when its L0 transaction fails', async () => {
  const f = interactionFixture(), r = runtime(), stop = new AbortController();
  const service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
  try {
    f.observed.add(f.refs[0]!);
    const proposal = value(await f.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef: f.refs[0]!, op: 'add', role: 'editable' }] }));
    const ask = service.ask({ ...context, signal: stop.signal }, { questions: [{ id: 's', kind: 'scope', prompt: 'Expand?', proposalId: proposal.proposalId, expectedScopeRevision: 0 }] });
    const record = await r.next();
    const put = f.store.put.bind(f.store);
    f.store.put = (...args) => { if (args[0] === 'host_question') throw new Error('write failure'); return put(...args); };
    await assert.rejects(service.answer(context, { requestId: record.requestId, expectedRevision: record.revision, answers: [{ id: 's', answer: 'accept' }] }), /write failure/);
    f.store.put = put;
    assert.deepEqual(value(await f.scope.read(context)).entries, []); assert.equal(value(service.read(context, record.requestId)).state, 'open');
    stop.abort(); await ask;
  } finally { stop.abort(); f.close(); }
});

test('late answer delivery chooses steer, follow-up or passive write and clears stop only for a blocking user answer', async () => {
  const { createQuestionConversationPort } = await import('../src/host/question-service.js');
  const { nextStatus } = await import('@aimo/host-api');
  for (const initial of ['answering', 'idle', 'waiting_input', 'stopping', 'stopped', 'delivered'] as const) {
    for (const blocking of [false, true]) {
      let state: import('@aimo/host-api').ConversationState = initial;
      const operations: string[] = [];
      const port = createQuestionConversationPort({
        status: async () => state,
        publish: async () => {},
        resume: async () => { operations.push('resume'); },
        submit: async (_context, delivery) => {
          assert.equal(delivery.whenBusy, 'steer'); assert.equal(delivery.requestId, 'question-answer:q:3');
          operations.push('submit'); if (delivery.event) state = nextStatus(state, delivery.event);
        },
        write: async () => { operations.push('write'); },
      });
      await port.deliver(context, { requestId: 'q', revision: 3, contextKey: '', principalId: 'user', questions: [], bindings: {}, blocking,
        state: 'answered', answers: [{ id: 'q', answer: 'late' }], delivery: 'pending' }, false);
      assert.deepEqual(operations, [!blocking && ['stopping', 'stopped', 'delivered'].includes(initial) ? 'write' : 'submit']);
      if (blocking && ['idle', 'waiting_input', 'stopped', 'delivered'].includes(initial)) assert.equal(state, 'answering');
      if (!blocking && ['stopped', 'delivered'].includes(initial)) assert.equal(state, initial);
    }
  }
});

test('open questions and accepted answers survive closing and reopening the SQLite store', async () => {
  const { Store } = await import('../src/store.js');
  const f = interactionFixture(), r = runtime();
  let reopened: InstanceType<typeof Store> | undefined;
  try {
    const first = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
    value(await first.ask(context, { questions: [{ id: 'q', kind: 'preference', prompt: 'Color?', default: 'blue' }] }));
    const question = r.opened[0]!;
    f.store.close(); reopened = new Store(f.directory);
    let service = new SessionQuestionService(reopened, f.authority, f.gate, r.port, f.scope);
    assert.equal(value(service.read(context, question.requestId)).state, 'open');
    value(await service.answer(context, { requestId: question.requestId, expectedRevision: question.revision, answers: [{ id: 'q', answer: 'green' }] }));
    reopened.close(); reopened = new Store(f.directory);
    service = new SessionQuestionService(reopened, f.authority, f.gate, r.port, f.scope);
    assert.equal(value(service.read(context, question.requestId)).state, 'answered');
    assert.equal((await service.answer(context, { requestId: question.requestId, expectedRevision: question.revision, answers: [{ id: 'q', answer: 'red' }] })).ok, false);
    value(await service.recover(context)); assert.equal(r.delivered.length, 1);
  } finally { reopened?.close(); f.close(); }
});

test('scope binding fields must be paired and match the bound L0 proposal', async () => {
  const f = interactionFixture(), r = runtime();
  const service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
  try {
    assert.equal((await service.ask(context, { questions: [{ id: 's', kind: 'scope', prompt: 'Expand?', proposalId: 'proposal' }] })).ok, false);
    assert.equal((await service.ask(context, { questions: [{ id: 's', kind: 'scope', prompt: 'Expand?', proposalId: 'proposal', expectedScopeRevision: 0 }] },
      { s: { proposalId: 'other-proposal', expectedScopeRevision: 0 } })).ok, false);
    assert.equal(r.opened.length, 0);
  } finally { f.close(); }
});

test('a four-question answer can accept one bound proposal once, while contradictory answers have no scope effect', async () => {
  const f = interactionFixture(), r = runtime(), stop = new AbortController();
  const service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
  try {
    f.observed.add(f.refs[0]!);
    const proposal = value(await f.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef: f.refs[0]!, role: 'editable', op: 'add' }] }));
    const ask = service.ask({ ...context, signal: stop.signal }, { questions: [
      { id: 's1', kind: 'scope', prompt: 'Expand?', proposalId: proposal.proposalId, expectedScopeRevision: 0 },
      { id: 's2', kind: 'scope', prompt: 'Confirm?', proposalId: proposal.proposalId, expectedScopeRevision: 0 },
      { id: 'p', kind: 'preference', prompt: 'Color?', default: 'blue' },
      { id: 'i', kind: 'information', prompt: 'Details?' },
    ] });
    const record = await r.next();
    const answers = [{ id: 's1', answer: 'accept' }, { id: 's2', answer: 'reject' }, { id: 'p', answer: 'red' }, { id: 'i', answer: 'details' }];
    assert.equal((await service.answer(context, { requestId: record.requestId, expectedRevision: record.revision, answers })).ok, false);
    assert.equal(value(await f.scope.read(context)).revision, 0);
    answers[1]!.answer = 'accept';
    value(await service.answer(context, { requestId: record.requestId, expectedRevision: record.revision, answers }));
    assert.deepEqual(value(await ask), { answers });
    assert.equal(value(await f.scope.read(context)).revision, 1);
  } finally { stop.abort(); f.close(); }
});

test('replaying a blocking tool after restart reuses its request revision and its accepted answer', async () => {
  const f = interactionFixture(), r = runtime(), interrupted = new AbortController();
  const invocation = { ...context, questionIdentity: { taskId: 'task', callId: 'ask-call' } };
  let service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
  const input = { questions: [{ id: 'q', kind: 'target' as const, prompt: 'Choose target' }] };
  try {
    const first = service.ask({ ...invocation, signal: interrupted.signal }, input);
    const request = await r.next(); interrupted.abort(); assert.equal((await first).ok, false);
    service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
    r.reset(); const restored = service.ask(invocation, input);
    const same = await r.next(); assert.equal(same.requestId, request.requestId); assert.equal(same.revision, request.revision);
    value(await service.answer(context, { requestId: same.requestId, expectedRevision: same.revision, answers: [{ id: 'q', answer: 'target A' }] }));
    assert.deepEqual(value(await restored), { answers: [{ id: 'q', answer: 'target A' }] });
    service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
    assert.deepEqual(value(await service.ask(invocation, input)), { answers: [{ id: 'q', answer: 'target A' }] });
    assert.equal(r.delivered.length, 1);
    assert.equal((await service.ask(invocation, { questions: [{ id: 'q', kind: 'target', prompt: 'Different target question' }] })).ok, false);
  } finally { interrupted.abort(); f.close(); }
});

test('recovery cannot inject a second input after a blocking resume was durably delivered before a crash', async () => {
  const f = interactionFixture(), r = runtime(), interrupted = new AbortController();
  let service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
  try {
    const ask = service.ask({ ...context, signal: interrupted.signal }, { questions: [{ id: 'q', kind: 'authorization', prompt: 'Authorize?' }] });
    const question = await r.next(); r.crash();
    await assert.rejects(service.answer(context, { requestId: question.requestId, expectedRevision: question.revision, answers: [{ id: 'q', answer: 'yes' }] }), /crash/);
    interrupted.abort(); await ask;
    service = new SessionQuestionService(f.store, f.authority, f.gate, r.port, f.scope);
    value(await service.recover(context));
    assert.equal(r.delivered.length, 1); assert.equal(r.delivered[0]!.resumeTool, true);
    assert.equal(value(service.read(context, question.requestId)).delivery, 'delivered');
  } finally { interrupted.abort(); f.close(); }
});
