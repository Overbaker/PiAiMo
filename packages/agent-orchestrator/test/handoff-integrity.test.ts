// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { AgentOrchestrator, MemoryTaskStore, TRANSPORT_RESUME_LIMIT, classifyTransportFailure, defaultOrchestratorLimits, transportResumeDelay } from '../src/core/index.js';
import type { TaskScope, TransportFailure, WorkerRunner } from '../src/core/index.js';
import { PiWorkerRunner, markedSteer, steerBody, steerDeliveries, steerToken, withTransportResume } from '../src/pi/index.js';

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const scope: TaskScope = { principalId: 'owner', projectId: 'project', conversationId: 'conversation', runId: 'run' };
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Deterministic generator for the property loops below (no dependency). */
function prng(seed: number): () => number {
  return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('transport classifier resumes only transient failures and honours retry-after within the cap', () => {
  const transient = ['fetch failed', 'TypeError: fetch failed', 'read ECONNRESET', 'socket hang up', 'Request timed out', '503 Service Unavailable', 'upstream 502 Bad Gateway', '429 Too Many Requests', 'rate limit reached, retry after 12s', 'Overloaded'];
  for (const errorMessage of transient) assert.equal(classifyTransportFailure({ stopReason: 'error', errorMessage }).class, 'transient', errorMessage);
  const never: [string, string][] = [['401 Unauthorized', 'auth'], ['Invalid API key provided', 'auth'], ['429 You exceeded your current quota (insufficient_quota)', 'quota'], ['400 Bad Request: invalid_request_error', 'invalid_request'], ['maximum context length exceeded', 'invalid_request'], ['something odd happened', 'unclassified']];
  for (const [errorMessage, kind] of never) assert.equal(classifyTransportFailure({ stopReason: 'error', errorMessage }).class, kind, errorMessage);
  assert.equal(classifyTransportFailure({ stopReason: 'aborted', errorMessage: 'fetch failed' }).class, 'aborted');
  assert.equal(classifyTransportFailure({ stopReason: 'length' }).class, 'length');
  assert.equal(classifyTransportFailure({ stopReason: 'error', errorMessage: '429 rate limited; Retry-After: 12' }).retryAfterMs, 12_000);
  assert.equal(transportResumeDelay(1), 2_000); assert.equal(transportResumeDelay(2), 5_000);
  assert.equal(transportResumeDelay(1, 12_000), 12_000); assert.equal(transportResumeDelay(2, 120_000), 30_000); assert.equal(transportResumeDelay(2, 100), 5_000);
  assert.equal(transportResumeDelay(3), undefined); assert.equal(transportResumeDelay(0), undefined);
});

test('property: resumes per package never exceed the limit across successors and restarts; non-transient failures resume zero times', () => {
  const kinds = ['fetch failed', 'ECONNRESET', '503 Service Unavailable', '429 Too Many Requests', '401 Unauthorized', 'insufficient_quota', '400 Bad Request', 'weird'];
  for (let seed = 1; seed <= 300; seed++) {
    const random = prng(seed);
    // The durable package counter: what the service persists, shared by successor workers and read again after restart.
    const persisted = new Map<string, number>();
    const reserve = (pkg: string, failure: TransportFailure) => {
      if (failure.class !== 'transient') return undefined;
      const used = persisted.get(pkg) ?? 0; const delayMs = transportResumeDelay(used + 1, failure.retryAfterMs);
      if (delayMs === undefined) return undefined;
      persisted.set(pkg, used + 1); return { attempt: used + 1, delayMs };
    };
    let nonTransientResumes = 0;
    for (let step = 0; step < 40; step++) {
      const pkg = 'pkg-' + Math.floor(random() * 3);
      if (random() < 0.1) { const snapshot = new Map(persisted); persisted.clear(); for (const [key, value] of snapshot) persisted.set(key, value); } // restart
      const failure = classifyTransportFailure({ stopReason: 'error', errorMessage: kinds[Math.floor(random() * kinds.length)]! });
      const grant = reserve(pkg, failure);
      if (grant && failure.class !== 'transient') nonTransientResumes++;
      if (grant) { assert.ok(grant.delayMs >= 2_000 && grant.delayMs <= 30_000); assert.ok(grant.attempt <= TRANSPORT_RESUME_LIMIT); }
    }
    assert.equal(nonTransientResumes, 0);
    for (const used of persisted.values()) assert.ok(used <= TRANSPORT_RESUME_LIMIT, 'seed ' + seed);
  }
});

type Turn = 'tool' | 'text' | 'fail-before' | 'fail-after';
async function fixture(t: import('node:test').TestContext, turns: Turn[], port: Parameters<typeof withTransportResume>[1]) {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-transport-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-transport-fixture-' + randomUUID().slice(0, 8); let requests = 0; let executed = 0;
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: [{ id: 'worker', name: 'worker', reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 }],
    streamSimple: model => {
      const turn = turns[requests++] ?? 'text';
      const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { ...cost, total: 0 } };
      const base = { role: 'assistant' as const, api: 'openai-completions' as const, provider, model: model.id, timestamp: Date.now(), usage };
      const stream = createAssistantMessageEventStream();
      if (turn === 'fail-before') {
        const partial = { ...base, content: [], stopReason: 'stop' as const };
        stream.push({ type: 'start', partial }); stream.push({ type: 'error', reason: 'error', error: { ...partial, stopReason: 'error', errorMessage: 'fetch failed' } }); return stream;
      }
      if (turn === 'fail-after') {
        const partial = { ...base, content: [{ type: 'text' as const, text: 'half' }], stopReason: 'stop' as const };
        stream.push({ type: 'start', partial: { ...partial, content: [] } }); stream.push({ type: 'text_start', contentIndex: 0, partial });
        stream.push({ type: 'text_delta', contentIndex: 0, delta: 'half', partial });
        stream.push({ type: 'error', reason: 'error', error: { ...partial, stopReason: 'error', errorMessage: 'socket hang up' } }); return stream;
      }
      const message = turn === 'tool'
        ? { ...base, content: [{ type: 'toolCall' as const, id: 'probe-' + requests, name: 'probe', arguments: {} }], stopReason: 'toolUse' as const }
        : { ...base, content: [{ type: 'text' as const, text: 'done' }], stopReason: 'stop' as const };
      stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: message.stopReason, message }); return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, maxTurns: 50,
    wrapStream: (_task, stream) => withTransportResume(stream, port, async () => {}),
    environment: async () => ({ cwd, publicationHash: 'fixture', skills: [], context: 'probe task',
      tools: [{ name: 'probe', label: 'Probe', description: 'Read-only probe', parameters: { type: 'object', properties: {} } as never,
        execute: async () => { executed++; return { content: [{ type: 'text', text: 'probe ok' }], details: {} }; } }] }) });
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash }); t.after(() => manager.shutdown());
  const model = { provider, id: 'worker' };
  const [task] = manager.submit(scope, 'call-' + randomUUID(), [{ instruction: 'Probe then report', inputRefs: [] }], { allowed: [model], fastModel: model, revision: 'v1' });
  const [result] = await manager.wait(scope, [task!.id], 'all', 10_000);
  return { result: result!, requests: () => requests, executed: () => executed };
}

test('a fetch failure after a host probe resumes the same session once without replaying the probe', { timeout: 15_000 }, async t => {
  const grants: { attempt: number; delayMs: number }[] = []; let used = 0;
  const { result, requests, executed } = await fixture(t, ['tool', 'fail-before', 'text'], {
    reserve: failure => { assert.equal(failure.class, 'transient'); const delayMs = transportResumeDelay(++used)!; grants.push({ attempt: used, delayMs }); return { attempt: used, delayMs }; },
  });
  assert.equal(result.state, 'succeeded', JSON.stringify(result));
  assert.equal(result.result?.text, 'done');
  assert.deepEqual(grants, [{ attempt: 1, delayMs: 2_000 }]);
  assert.equal(executed(), 1, 'the probe ran once; the resume re-sent the request only');
  assert.equal(requests(), 3);
});

test('a third transient failure in the package stops the worker with its tool results intact', { timeout: 15_000 }, async t => {
  let used = 0; const observed: boolean[] = [];
  const { result, executed } = await fixture(t, ['tool', 'fail-before', 'fail-before', 'fail-before', 'text'], {
    reserve: failure => { const delayMs = transportResumeDelay(used + 1, failure.retryAfterMs); if (delayMs === undefined) return undefined; used++; return { attempt: used, delayMs }; },
    observe: value => observed.push(value.resumed),
  });
  assert.equal(result.state, 'failed'); assert.equal(result.stop?.reason, 'provider_error');
  assert.equal(used, 2); assert.deepEqual(observed, [true, true, false]); assert.equal(executed(), 1);
});

test('a failure after streamed content is not re-sent by the stream (it would duplicate output)', { timeout: 15_000 }, async t => {
  const observed: { resumed: boolean; afterContent: boolean }[] = [];
  const { result } = await fixture(t, ['fail-after', 'text'], { reserve: () => ({ attempt: 1, delayMs: 2_000 }), observe: value => observed.push({ resumed: value.resumed, afterContent: value.afterContent }) });
  assert.equal(result.state, 'failed');
  assert.deepEqual(observed, [{ resumed: false, afterContent: true }]);
});

test('steer deliveries are matched by enqueue token, never by text, and report the closing boundary', () => {
  const messages = [
    { role: 'user', content: 'again', timestamp: 1 }, // same text, no marker: not a steer
    { role: 'assistant', content: [], timestamp: 2 }, { role: 'toolResult', content: [], timestamp: 3 },
    { role: 'user', content: [{ type: 'text', text: markedSteer('tokenbbbb', 'again') }], timestamp: 4 },
    { role: 'assistant', content: [], timestamp: 5 }, { role: 'toolResult', content: [], timestamp: 6 },
    { role: 'user', content: [{ type: 'text', text: markedSteer('tokenaaaa', 'again') }], timestamp: 7 },
    { role: 'user', content: [{ type: 'text', text: markedSteer('tokenaaaa', 'again') }], timestamp: 8 },
  ];
  assert.deepEqual(steerDeliveries(messages, [{ steerId: 'b', seq: 2, token: 'tokenbbbb' }, { steerId: 'a', seq: 1, token: 'tokenaaaa' }, { steerId: 'c', seq: 3, token: 'tokencccc' }]),
    [{ steerId: 'b', seq: 2, index: 3, boundaryAt: 3 }, { steerId: 'a', seq: 1, index: 6, boundaryAt: 6 }]);
  assert.equal(steerBody(markedSteer('tokenaaaa', 'again\nmore')), 'again\nmore'); assert.equal(steerToken(markedSteer('tokenaaaa', 'x')), 'tokenaaaa');
  assert.equal(steerBody('plain'), 'plain');
});

test('a stream that fails to open or whose iterator throws is classified and resumed like a provider failure', async () => {
  const model = { api: 'openai-completions', provider: 'p', id: 'm' } as never;
  const ok = () => { const stream = createAssistantMessageEventStream(); const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'ok' }], api: 'openai-completions' as const, provider: 'p', model: 'm', stopReason: 'stop' as const, timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...cost, total: 0 } } }; stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: 'stop', message }); return stream; };
  const throwing = (after: 'open' | 'iterate' | 'auth') => {
    let calls = 0;
    return async () => {
      calls++;
      if (calls > 1) return ok();
      if (after === 'open') throw new TypeError('fetch failed');
      if (after === 'auth') throw new Error('401 Unauthorized');
      const message = { role: 'assistant', content: [], api: 'openai-completions', provider: 'p', model: 'm', stopReason: 'stop', timestamp: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...cost, total: 0 } } };
      return { async *[Symbol.asyncIterator]() { yield { type: 'start', partial: message }; throw new Error('socket hang up'); }, result: async () => message } as never;
    };
  };
  for (const kind of ['open', 'iterate', 'auth'] as const) {
    const observed: { code: string; resumed: boolean }[] = [];
    const wrapped = withTransportResume(throwing(kind) as never, { reserve: () => ({ attempt: 1, delayMs: 2000 }), observe: value => observed.push({ code: value.failure.code, resumed: value.resumed }) }, async () => {});
    const events: string[] = [];
    const stream = await wrapped(model, { messages: [] } as never, {});
    for await (const event of stream) events.push(event.type);
    const result = await stream.result();
    if (kind === 'auth') { assert.deepEqual(observed, [{ code: 'auth', resumed: false }]); assert.equal(result.stopReason, 'error'); assert.deepEqual(events, ['error']); }
    else { assert.deepEqual(observed, [{ code: kind === 'open' ? 'fetch_failed' : 'connection_reset', resumed: true }]); assert.equal(result.stopReason, 'stop'); assert.deepEqual(events, ['start', 'done'], 'one message after the resume'); }
  }
});

test('property: parent steers reach a running worker exactly once, in order, at a tool boundary, with every tool call paired', { timeout: 60_000 }, async t => {
  for (let seed = 1; seed <= 12; seed++) {
    const random = prng(seed * 7919);
    const toolTurns = 2 + Math.floor(random() * 4);
    const steerCount = 1 + Math.floor(random() * 4);
    const cwd = mkdtempSync(join(tmpdir(), 'aimo-steer-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    const provider = 'aimo-steer-fixture-' + seed; let request = 0;
    const requests: { role: string; content: unknown; timestamp?: number; toolCallId?: string }[][] = [];
    let steer: (message: string) => void = () => {};
    const injections: { message: string; request: number }[] = []; let injected = 0;
    // Identical texts on purpose: delivery is matched by the enqueue token, never by the words.
    const inject = () => { if (injected < steerCount && random() < 0.6) { const message = markedSteer('seed' + seed + 'steer' + injected++, 'same steer'); injections.push({ message, request }); steer(message); } };
    runtime.registerProvider(provider, {
      api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
      models: [{ id: 'worker', name: 'worker', reasoning: false, input: ['text'], cost, contextWindow: 65536, maxTokens: 1024 }],
      streamSimple: (model, context) => {
        const index = ++request;
        const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { ...cost, total: 0 } };
        const batch = 1 + Math.floor(random() * 2);
        const message = index <= toolTurns
          ? { role: 'assistant' as const, content: Array.from({ length: batch }, (_, call) => ({ type: 'toolCall' as const, id: 'call-' + index + '-' + call, name: 'work', arguments: {} })), api: 'openai-completions' as const, provider, model: model.id, stopReason: 'toolUse' as const, timestamp: Date.now(), usage }
          : { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'finished' }], api: 'openai-completions' as const, provider, model: model.id, stopReason: 'stop' as const, timestamp: Date.now(), usage };
        const stream = createAssistantMessageEventStream();
        stream.push({ type: 'start', partial: message });
        // A steer may arrive while the response is still streaming.
        setTimeout(() => { if (index <= toolTurns) inject(); stream.push({ type: 'done', reason: message.stopReason, message }); }, Math.floor(random() * 3));
        void context;
        return stream;
      },
    });
    await runtime.setRuntimeApiKey(provider, 'test-only');
    let taskId = '';
    const runner = new PiWorkerRunner({ runtime, maxTurns: 50,
      wrapStream: (_task, stream) => async (model, context, options) => { requests.push(context.messages.map(value => ({ ...value })) as never); return stream(model, context, options); },
      environment: async () => ({ cwd, publicationHash: 'fixture', skills: [], context: 'steer task',
        tools: [{ name: 'work', label: 'Work', description: 'One step', parameters: { type: 'object', properties: {} } as never,
          execute: async () => { inject(); await new Promise(resolve => setTimeout(resolve, Math.floor(random() * 4))); return { content: [{ type: 'text', text: 'step ok' }], details: {} }; } }] }) });
    const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash }); t.after(() => manager.shutdown());
    steer = message => { manager.steer(scope, taskId, message); };
    const model = { provider, id: 'worker' };
    const [task] = manager.submit(scope, 'steer-' + seed, [{ instruction: 'Work in steps', inputRefs: [] }], { allowed: [model], fastModel: model, revision: 'v1' });
    taskId = task!.id;
    const [result] = await manager.wait(scope, [taskId], 'all', 20_000);
    assert.equal(result!.state, 'succeeded', 'seed ' + seed);
    const records = result!.steering.map((item, index) => ({ steerId: item.id, seq: index + 1, token: steerToken(item.message)! }));
    assert.deepEqual(result!.steering.map(item => item.message), injections.map(item => item.message), 'persisted in order');
    const final = requests.at(-1)!;
    const delivered = steerDeliveries(final, records);
    assert.deepEqual(delivered.map(item => item.seq), records.map(record => record.seq), 'every steer delivered exactly once, in order (seed ' + seed + ')');
    for (const delivery of delivered) {
      const first = requests.findIndex(messages => steerDeliveries(messages, records).some(item => item.steerId === delivery.steerId)) + 1;
      const injection = injections[delivery.seq - 1]!;
      assert.ok(first > injection.request, 'consumed by a later request than the one it arrived during');
      const previous = final[delivery.index - 1]!;
      // A boundary is a completed tool batch, or the end of a turn that called no tool (one steer per boundary).
      const closedTurn = previous.role === 'assistant' && Array.isArray(previous.content) && !(previous.content as { type: string }[]).some(part => part.type === 'toolCall');
      assert.ok(previous.role === 'toolResult' || closedTurn, 'a steer follows a completed boundary (seed ' + seed + ')');
    }
    // Pairing: every tool call is answered before the next user message.
    for (let index = 0; index < final.length; index++) {
      const message = final[index]!;
      if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
      const calls = (message.content as { type: string; id?: string }[]).filter(part => part.type === 'toolCall').map(part => part.id);
      const results = [];
      for (let next = index + 1; next < final.length && final[next]!.role === 'toolResult'; next++) results.push(final[next]!.toolCallId);
      assert.deepEqual(results, calls, 'tool call/result pairing (seed ' + seed + ')');
    }
    await tick();
  }
});

test('property: without handoff-integrity acceptance a run never has more than 4 workers in flight; with it, 6; explicit limits win', async () => {
  assert.equal(defaultOrchestratorLimits().perRun, 4); assert.equal(defaultOrchestratorLimits(true).perRun, 6);
  for (const accepted of [false, true, undefined]) assert.deepEqual({ ...defaultOrchestratorLimits(accepted), perRun: 0 }, { concurrent: 16, perRun: 0, perPrincipal: 8, perProvider: 8, queued: 256, perRunQueued: 32 });
  for (let seed = 1; seed <= 40; seed++) {
    const random = prng(seed);
    const flag = seed % 3 === 0 ? true : seed % 3 === 1 ? false : undefined;
    const explicit = seed % 5 === 0 ? 3 : undefined;
    const bound = explicit ?? (flag ? 6 : 4);
    const live = new Map<string, number>(); let peak = 0; const releases: (() => void)[] = [];
    const runner: WorkerRunner = { run: async (task, _signal, emit) => {
      emit({ type: 'model-start' });
      const count = (live.get(task.scope.runId) ?? 0) + 1; live.set(task.scope.runId, count); peak = Math.max(peak, count);
      await new Promise<void>(resolve => releases.push(resolve));
      live.set(task.scope.runId, live.get(task.scope.runId)! - 1);
      return { text: 'ok' };
    } };
    const models = [{ provider: 'p' + seed % 4, id: 'm' }];
    const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash, ...(flag !== undefined ? { handoffIntegrityAccepted: flag } : {}), ...(explicit ? { limits: { perRun: explicit } } : {}) });
    assert.equal(manager.limits.perRun, bound);
    const runScope = { ...scope, runId: 'run-' + seed };
    const ids: string[] = [];
    for (let batch = 0; batch < 4; batch++) {
      const size = 1 + Math.floor(random() * 8);
      ids.push(...manager.submit(runScope, 'batch-' + batch, Array.from({ length: size }, (_, index) => ({ instruction: 'task ' + batch + '.' + index, inputRefs: [] })), { allowed: models, fastModel: models[0], revision: 'v1' }).map(task => task.id));
      await tick();
      if (random() < 0.5) for (const release of releases.splice(0, Math.floor(random() * 3))) release();
      await tick();
    }
    while (manager.list(runScope).some(task => task.state === 'queued' || task.state === 'running')) { for (const release of releases.splice(0)) release(); await tick(); }
    assert.ok(peak <= bound, 'seed ' + seed + ': peak ' + peak + ' > ' + bound);
    assert.ok(peak >= Math.min(bound, 1));
    manager.shutdown();
  }
});
