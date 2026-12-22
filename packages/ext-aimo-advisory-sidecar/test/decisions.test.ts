// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fc from 'fast-check';
import type { ToolExecutionApi } from '@earendil-works/pi-durable';
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { decide, judgeAnswer, AdvisoryDoc, ReviewObligationsDoc, createReviewTask, VISUAL_REVIEW_TIMEOUT_MS } from '../src/index.js';
import { ctx, item, obligation, runtime, settled } from './helpers.js';

it('typed decisions accept only listed options and finite threshold confidence', () => {
  fc.assert(fc.property(fc.anything(), answer => {
    const result = judgeAnswer(answer, ['fast', 'strong'], 0.85);
    if (result.option !== null) {
      assert.ok(['fast', 'strong'].includes(result.option));
      assert.ok(result.confidence! >= 0.85 && result.confidence! <= 1);
    }
  }), { seed: 4103, numRuns: 150 });
  for (const confidence of [undefined, NaN, Infinity, -Infinity, -1, 1.1, '0.9', 0.84]) {
    assert.equal(judgeAnswer({ option: 'pass', confidence }, ['pass', 'unknown'], 0.85).option, null);
  }
});

it('chat role uses completeSimple with a structured enum and persists a bounded trace', async () => {
  const f = await runtime();
  try {
    let request: unknown;
    f.reviewer.setResponses([(context) => { request = context; return fauxAssistantMessage('{"option":"fast","confidence":0.91}'); }]);
    const result = await f.call('aimo_review', { action: 'decision', gate: 'routing', state: { kind: 'code', estimatedTokens: 500 }, options: ['fast', 'strong'], fallback: 'strong' });
    assert.equal(result.isError, false);
    const submitted = JSON.parse(result.content.find(block => block.type === 'text')!.text);
    const advice = await settled(f, submitted.requestId);
    assert.equal(advice.trace!.option, 'fast'); assert.equal(advice.trace!.fallback, false);
    assert.match(advice.trace!.inputDigest, /^sha256:[a-f0-9]{64}$/);
    assert.deepEqual(advice.model, { role: 'classifier', provider: 'review-faux', id: 'reviewer', configRevision: 'config:1' });
    assert.ok(!JSON.stringify(request).includes('image')); assert.equal(f.deliveries, 0);
  } finally { await f.close(); }
});

it('native classifier role uses models.classify and never calls chat completion', async () => {
  const candidate = item(); candidate.role = 'classifier'; candidate.evidence = []; candidate.criteria = [];
  let classified = 0;
  const models = { getModelOfType: () => ({ type: 'classifier' }), getModel: () => { throw new Error('Unexpected chat lookup'); },
    classify: async (_model: unknown, input: unknown) => {
      classified++; assert.match(JSON.stringify(input), /"pass":"pass"/);
      assert.ok(!JSON.stringify(input).includes('images'));
      return { stopReason: 'stop', answers: { decision: { type: 'choice', choice: 'pass', confidence: 0.93 } } };
    }, completeSimple: () => { throw new Error('Unexpected chat call'); } } as unknown as ToolExecutionApi['models'];
  const trace = await decide(models, candidate, new AbortController().signal);
  assert.equal(trace.option, 'pass'); assert.equal(trace.fallback, false); assert.equal(classified, 1);
});

it('R2: malformed chat answers, unavailable roles and never-resolving calls settle unknown without blocking admission', async () => {
  for (const answer of ['{"option":"pass","confidence":"0.99"}', '{"option":"pass","confidence":2}', '{"option":"act","confidence":0.99}', '{"option":"pass","confidence":0.99,"write":"delete"}', 'not JSON', 'never']) {
    const f = await runtime();
    try {
      f.reviewer.setResponses([answer === 'never' ? () => new Promise(() => {}) : fauxAssistantMessage(answer)]);
      const started = Date.now();
      const result = await f.call('aimo_review', { action: 'review', obligationId: 'appearance', producingExecution: 'execution', targetRef: 'target', evidence: [{ artifactId: 'preview', version: 1 }], criteria: ['Matches brief'], timeoutMs: 15 });
      assert.equal(result.isError, false);
      const requestId = JSON.parse(result.content.find(block => block.type === 'text')!.text).requestId;
      const refused = await f.call('aimo_complete', { summary: 'Done', deliverables: [] });
      assert.equal(refused.isError, true); assert.equal(f.deliveries, 0);
      const advice = await settled(f, requestId);
      assert.equal(advice.status, 'unknown'); assert.equal(advice.trace!.option, 'unknown'); assert.equal(advice.trace!.fallback, true);
      assert.ok(Date.now() - started < 1500);
      const inspected = await f.harness.inspect(ctx);
      assert.ok(!inspected.tasks.some(task => task.record.kind === 'aimo.advisory.review' && task.record.state.status !== 'terminal'));
    } finally { await f.close(); }
  }
});

it('visual review reads only authorized evidence images and cannot perform host actions', async () => {
  const f = await runtime();
  try {
    let images = 0;
    const read = f.host.artifacts.read;
    f.host.artifacts.read = async (...args) => { assert.equal(args[1].reader, 'worker'); return read(...args); };
    f.reviewer.setResponses([(context) => { images = context.messages.flatMap(message => Array.isArray(message.content) ? message.content : []).filter(block => block.type === 'image').length;
      return fauxAssistantMessage('{"option":"pass","confidence":0.99}'); }]);
    const result = await f.call('aimo_review', { action: 'review', obligationId: 'appearance', producingExecution: 'execution', targetRef: 'target', evidence: [{ artifactId: 'preview', version: 1 }], criteria: ['Matches brief'] });
    const advice = await settled(f, JSON.parse(result.content.find(block => block.type === 'text')!.text).requestId);
    assert.equal(advice.trace!.fallback, false); assert.equal(images, 1); assert.equal(f.deliveries, 0);
    assert.equal((await f.call('aimo_complete', { summary: 'Done', deliverables: [] })).isError, false);
  } finally { await f.close(); }
});

it('late old task results cannot overwrite a newer review obligation', async () => {
  const f = await runtime();
  try {
    const old = item(); old.trace = null; old.status = 'pending';
    const current = obligation(); current.requestId = 'request:new'; current.status = 'pending'; current.verdict = null;
    await f.seed(current, old);
    f.reviewer.setResponses([fauxAssistantMessage('{"option":"pass","confidence":0.99}')]);
    const definition = createReviewTask(f.host);
    const taskId = await f.root.commit(tx => tx.createTask(definition, { requestId: old.requestId }, { ownership: { kind: 'conversation' }, conversationId: f.root.id, background: true }), ctx);
    await f.harness.waitForTask(taskId, ctx);
    const after = (await f.harness.snapshot(ReviewObligationsDoc, f.root.id, ctx))!.obligations.appearance!;
    assert.equal(after.requestId, current.requestId); assert.equal(after.verdict, null);
    assert.equal((await f.harness.snapshot(AdvisoryDoc, f.root.id, ctx))!.items[old.requestId]!.status, 'done');
  } finally { await f.close(); }
});

it('declared fallback and trace are deterministic for unavailable roles and late responses', async () => {
  const f = await runtime();
  try {
    const candidate = item(); candidate.role = 'classifier'; candidate.model = null;
    const absent = await decide(f.models, candidate, new AbortController().signal);
    assert.equal(absent.option, 'unknown'); assert.equal(absent.reason, 'gate_unavailable'); assert.equal(f.reviewer.state.callCount, 0);
    candidate.model = item().model; candidate.timeoutMs = 5;
    let resolve!: (value: unknown) => void;
    const models = { getModelOfType: () => undefined, getModel: () => f.reviewer.getModel(), completeSimple: () => new Promise(done => { resolve = done; }) } as unknown as ToolExecutionApi['models'];
    const timeout = await decide(models, candidate, new AbortController().signal);
    resolve(fauxAssistantMessage('{"option":"pass","confidence":0.99}'));
    await new Promise(done => setImmediate(done));
    assert.equal(timeout.option, 'unknown'); assert.equal(timeout.reason, 'timeout');
  } finally { await f.close(); }
});

it('a never-resolving reviewer leaves preparation and host admission available before its deadline', async () => {
  const f = await runtime();
  try {
    f.reviewer.setResponses([() => new Promise(() => {})]);
    const result = await f.call('aimo_review', { action: 'review', obligationId: 'appearance', producingExecution: 'execution', targetRef: 'target', evidence: [{ artifactId: 'preview', version: 1 }], criteria: ['Matches brief'], timeoutMs: 60_000 });
    assert.equal(result.isError, false);
    const requestId = JSON.parse(result.content.find(block => block.type === 'text')!.text).requestId;
    const pending = (await f.harness.snapshot(AdvisoryDoc, f.root.id, ctx))!.items[requestId]!;
    assert.equal(pending.status, 'pending');
    let admitted = 0;
    f.host.admission.prepare = async (_context, identity, input) => ({ ok: true, value: { input, identity, identityKey: 'key', commandDigest: 'digest', normalizedCommand: {} } });
    f.host.admission.admit = async () => { admitted++; return { ok: true, value: { executionId: 'execution', targetRef: 'target', identityKey: 'key', status: 'admitted' } }; };
    assert.equal((await f.call('aimo_execute', { targetRef: 'target', call: { kind: 'operation', name: 'op', version: '1', expectedGeneration: 0 } })).isError, false);
    assert.equal(admitted, 1);
    assert.equal((await f.call('aimo_complete', { summary: 'Done', deliverables: [] })).isError, true);
    await f.harness.abortTask(pending.taskId!, ctx);
    await f.harness.waitForTask(pending.taskId!, ctx);
  } finally { await f.close(); }
});

it('missing native classifier never silently uses a chat model with the same identity', async () => {
  const candidate = item(); candidate.model = { ...candidate.model!, type: 'classifier' }; candidate.role = 'classifier';
  let calls = 0;
  const models = { getModelOfType: () => undefined, getModel: () => { calls++; return {}; } } as unknown as ToolExecutionApi['models'];
  const trace = await decide(models, candidate, new AbortController().signal);
  assert.equal(trace.reason, 'gate_unavailable'); assert.equal(calls, 0);
});

it('resolved role hints preserve thinking level, context window and model type in resumable advice', async () => {
  const f = await runtime();
  try {
    const { createExtension } = await import('../src/index.js');
    f.registry.install(createExtension(f.host, { modelRoles: { classifier: { role: 'classifier', provider: 'review-faux', id: 'reviewer', configRevision: 'config:1',
      type: 'chat', model: { provider: 'review-faux', modelId: 'reviewer' }, thinkingLevel: 'high', contextWindow: 12000 } } }));
    f.reviewer.setResponses([(_context, options, _state, model) => { assert.equal(model.contextWindow, 12000); assert.equal(options?.reasoning, 'high'); return fauxAssistantMessage('{"option":"fast","confidence":0.99}'); }]);
    const result = await f.call('aimo_review', { action: 'decision', gate: 'routing', state: { kind: 'code' }, options: ['fast', 'strong'], fallback: 'strong' });
    const advice = await settled(f, JSON.parse(result.content.find(block => block.type === 'text')!.text).requestId);
    assert.equal(advice.model!.thinkingLevel, 'high'); assert.equal(advice.model!.contextWindow, 12000); assert.equal(advice.model!.type, 'chat');
    assert.equal(advice.trace!.option, 'fast');
  } finally { await f.close(); }
});

it('read on a conversation that never planned or reviewed returns null documents instead of failing', async () => {
  const f = await runtime();
  try {
    const result = await f.call('aimo_review', { action: 'read' });
    assert.equal(result.isError, false);
    const read = JSON.parse(result.content.find(block => block.type === 'text')!.text);
    assert.deepEqual(Object.keys(read).sort(), ['advice', 'obligations', 'plan']);
  } finally { await f.close(); }
});

it('visual review defaults to an image-sized deadline while enumerated decisions keep 1.5 s', async () => {
  const f = await runtime();
  try {
    f.reviewer.setResponses([fauxAssistantMessage('{"option":"pass","confidence":0.99}'), fauxAssistantMessage('{"option":"a","confidence":0.99}')]);
    const review = JSON.parse((await f.call('aimo_review', { action: 'review', obligationId: 'appearance', producingExecution: 'execution', targetRef: 'target', evidence: [{ artifactId: 'preview', version: 1 }], criteria: ['Matches brief'] }))
      .content.find(block => block.type === 'text')!.text).requestId;
    const decision = JSON.parse((await f.call('aimo_review', { action: 'decision', gate: 'choice', state: {}, options: ['a', 'b'], fallback: 'b' }))
      .content.find(block => block.type === 'text')!.text).requestId;
    assert.equal((await settled(f, review)).timeoutMs, VISUAL_REVIEW_TIMEOUT_MS);
    assert.equal((await settled(f, decision)).timeoutMs, 1500);
  } finally { await f.close(); }
});
