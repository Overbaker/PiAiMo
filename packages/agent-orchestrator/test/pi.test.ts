// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentTools, getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { AgentOrchestrator, MemoryTaskStore } from '../src/core/index.js';
import { PiWorkerRunner, SseJsonResponseModelObserver } from '../src/pi/index.js';

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const scope = { principalId: 'owner', projectId: 'project', conversationId: 'conversation', runId: 'run' };
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

test('real Pi SDK sends overlapping requests to the two exact worker models without changing the parent runtime', { timeout: 15_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-sdk-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'AGENTS.md'), 'AMBIENT_CONTEXT_MUST_NOT_LOAD');
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, modelsStorePath: join(cwd, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-fixture'; const sent: { id: string; start: number; end?: number }[] = [];
  let release!: () => void; const barrier = new Promise<void>(resolve => { release = resolve; });
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: ['astra-parent', 'fast-one', 'fast-two'].map(id => ({ id, name: id, reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 })),
    streamSimple: (model, context) => {
      assert.notEqual(model.id, 'astra-parent');
      assert.doesNotMatch(getCurrentSystemPrompt(context.messages) ?? '', /AMBIENT_CONTEXT_MUST_NOT_LOAD/);
      assert.deepEqual(getCurrentTools(context.messages)?.map(tool => tool.name), ['aimo_read_skill']);
      const row = { id: model.id, start: Date.now(), end: undefined as number | undefined }; sent.push(row);
      if (sent.length === 2) release();
      const stream = createAssistantMessageEventStream();
      void barrier.then(async () => {
        await new Promise(resolve => setTimeout(resolve, 5)); row.end = Date.now();
        const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: model.id + ' complete' }], api: 'openai-completions' as const, provider, model: model.id, stopReason: 'stop' as const, timestamp: Date.now(), usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 0, totalTokens: 17, cost: { ...cost, total: 0 } } };
        stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: 'stop', message });
      });
      return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const parent = runtime.getModel(provider, 'astra-parent');
  const runner = new PiWorkerRunner({ runtime, environment: async task => ({ cwd, publicationHash: 'fixture:v1', skills: [], tools: [], context: task.input.instruction }) });
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash,
    validate: (_scope, _input, model) => runner.validateModel(model) });
  t.after(() => { release(); manager.shutdown(); });
  const models = ['fast-one', 'fast-two'].map(id => ({ provider, id }));
  const tasks = manager.submit(scope, 'first', models.map(model => ({ model, instruction: 'Independent ' + model.id, inputRefs: [] })), { allowed: models, revision: 'v1' });
  const results = await manager.wait(scope, tasks.map(task => task.id), 'all', 10_000);
  assert.equal(sent.length, 2); assert.ok(Math.max(...sent.map(row => row.start)) < Math.min(...sent.map(row => row.end!)));
  for (const result of results) {
    assert.equal(result.state, 'succeeded', JSON.stringify(result));
    assert.equal(result.modelVerification, 'unverified'); assert.equal(result.observedModel, undefined, 'Pi selected-model echo is not independent provider evidence');
    assert.equal(result.usage.input, 10); assert.equal(result.usage.cacheRead, 2); assert.equal(result.usage.cost, null);
  }
  assert.deepEqual(runtime.getModel(provider, 'astra-parent'), parent);
});

test('real Pi SDK records a mismatched response identity as model_mismatch without retrying Astra', { timeout: 15_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-mismatch-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-mismatch-fixture'; let requests = 0;
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: ['astra-parent', 'fast-worker'].map(id => ({ id, name: id, reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 })),
    streamSimple: model => {
      requests++;
      assert.equal(model.id, 'fast-worker', 'the request itself remains pinned to the worker model');
      const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'untrusted response' }], api: 'openai-completions' as const, provider, model: 'astra-parent', stopReason: 'stop' as const, timestamp: Date.now(), usage: { input: 4, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 6, cost: { ...cost, total: 0 } } };
      const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: 'stop', message }); return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const parent = runtime.getModel(provider, 'astra-parent');
  const worker = { provider, id: 'fast-worker' };
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'fixture:v1', skills: [], tools: [], context: 'bounded task' }) });
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash,
    validate: (_scope, _input, model) => runner.validateModel(model) });
  t.after(() => manager.shutdown());
  const [submitted] = manager.submit(scope, 'mismatch', [{ model: worker, instruction: 'Use only the selected worker', inputRefs: [] }], { allowed: [worker], fastModel: worker, revision: 'v1' });
  const [result] = await manager.wait(scope, [submitted!.id], 'all', 10_000);
  assert.equal(requests, 1, 'identity mismatch is terminal and does not trigger a fallback request');
  assert.equal(result!.state, 'failed'); assert.equal(result!.failureCode, 'model_mismatch');
  assert.equal(result!.modelVerification, 'mismatch'); assert.deepEqual(result!.requestedModel, worker);
  assert.deepEqual(result!.resolvedModel, worker); assert.deepEqual(result!.observedModel, { provider, id: 'astra-parent' });
  assert.deepEqual(runtime.getModel(provider, 'astra-parent'), parent, 'the parent model registration remains untouched');
});

test('caller-owned response observer can verify a matching provider identity', { timeout: 15_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-observed-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-observed-fixture'; const worker = { provider, id: 'fast-worker' };
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: [{ id: worker.id, name: worker.id, reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 }],
    streamSimple: model => {
      const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'verified response' }], api: 'openai-completions' as const, provider, model: model.id, stopReason: 'stop' as const, timestamp: Date.now(), usage: { input: 3, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 5, cost: { ...cost, total: 0 } } };
      const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: 'stop', message }); return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'fixture:v1', skills: [], tools: [], context: 'bounded task' }), observeResponseModel: () => worker });
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash, validate: (_scope, _input, model) => runner.validateModel(model) });
  t.after(() => manager.shutdown());
  const [submitted] = manager.submit(scope, 'observed', [{ model: worker, instruction: 'Use the verified worker', inputRefs: [] }], { allowed: [worker], revision: 'v1' });
  const [result] = await manager.wait(scope, [submitted!.id], 'all', 10_000);
  assert.equal(result!.state, 'succeeded'); assert.equal(result!.modelVerification, 'matched'); assert.deepEqual(result!.observedModel, worker);
  assert.equal(result!.usage.input, 3); assert.equal(result!.usage.output, 2); assert.equal(result!.usage.cost, null);
});

test('per-request SSE observer verifies raw response identity and rejects a raw mismatch', { timeout: 15_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-sse-observed-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-sse-fixture'; const worker = { provider, id: 'fast-worker' }; let rawModel = 'fast-worker-runtime'; let requests = 0;
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'https://fixture.invalid', apiKey: 'test-only',
    models: [{ id: worker.id, name: worker.id, reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 }],
    streamSimple: (model, _context, options) => {
      requests++; assert.equal(options?.transport, 'sse'); assert.ok(options?.fetch);
      const stream = createAssistantMessageEventStream();
      void (async () => {
        const response = await options!.fetch!('https://fixture.invalid/response');
        await response.text();
        const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'transport observed' }], api: 'openai-completions' as const, provider, model: model.id, stopReason: 'stop' as const, timestamp: Date.now(), usage: { input: 4, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 6, cost: { ...cost, total: 0 } } };
        stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: 'stop', message });
      })();
      return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const fetch = async () => new Response(new ReadableStream({ start(controller) {
    const body = `data: {"type":"response.created","response":{"model":"${rawModel}"}}\n\ndata: [DONE]\n\n`;
    controller.enqueue(new TextEncoder().encode(body.slice(0, 23))); controller.enqueue(new TextEncoder().encode(body.slice(23))); controller.close();
  } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const observer = new SseJsonResponseModelObserver([{ provider, aliases: { 'fast-worker-runtime': worker.id } }]);
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'fixture:v1', skills: [], tools: [], context: 'bounded task' }), responseModelObserver: { begin: input => observer.begin({ ...input, fetch: fetch as typeof globalThis.fetch }) } });
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash, validate: (_scope, _input, model) => runner.validateModel(model) });
  t.after(() => manager.shutdown());
  const policy = { allowed: [worker], revision: 'v1' };
  const [matched] = manager.submit(scope, 'sse-match', [{ model: worker, instruction: 'Use the observed worker', inputRefs: [] }], policy);
  const [matchedResult] = await manager.wait(scope, [matched!.id], 'all', 10_000);
  assert.equal(matchedResult!.state, 'succeeded'); assert.equal(matchedResult!.modelVerification, 'matched'); assert.deepEqual(matchedResult!.observedModel, worker);
  assert.equal(matchedResult!.usage.input, 4); assert.equal(matchedResult!.usage.cost, null);

  rawModel = 'unexpected-runtime-model';
  const [mismatch] = manager.submit(scope, 'sse-mismatch', [{ model: worker, instruction: 'Reject a changed response identity', inputRefs: [] }], policy);
  const [mismatchResult] = await manager.wait(scope, [mismatch!.id], 'all', 10_000);
  assert.equal(mismatchResult!.state, 'failed'); assert.equal(mismatchResult!.failureCode, 'model_mismatch');
  assert.deepEqual(mismatchResult!.observedModel, { provider, id: rawModel }); assert.equal(requests, 2);
});

test('real Pi SDK keeps a synthetic zero-usage abort unverified but retains metered abort usage', { timeout: 15_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-abort-identity-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-abort-fixture';
  const priced = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: ['empty-abort', 'metered-abort'].map(id => ({ id, name: id, reasoning: false, input: ['text'], cost: priced, contextWindow: 32768, maxTokens: 1024 })),
    streamSimple: (model, _context, options) => {
      const stream = createAssistantMessageEventStream();
      const emptyUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...cost, total: 0 } };
      const partial = { role: 'assistant' as const, content: [{ type: 'text' as const, text: '' }], api: 'openai-completions' as const, provider, model: model.id, stopReason: 'pending' as const, timestamp: Date.now(), usage: emptyUsage };
      stream.push({ type: 'start', partial });
      const abort = () => {
        const metered = model.id === 'metered-abort';
        const usage = metered ? { input: 3, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 4, cost: { ...cost, input: 0.01, total: 0.01 } } : emptyUsage;
        stream.push({ type: 'error', reason: 'aborted', error: { ...partial, stopReason: 'aborted', errorMessage: 'scripted abort', usage } });
      };
      options?.signal?.addEventListener('abort', abort, { once: true }); if (options?.signal?.aborted) abort();
      return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'fixture:v1', skills: [], tools: [], context: 'bounded task' }) });
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash,
    validate: (_scope, _input, model) => runner.validateModel(model) });
  t.after(() => manager.shutdown());
  const allowed = ['empty-abort', 'metered-abort'].map(id => ({ provider, id }));

  const [empty] = manager.submit(scope, 'empty-abort', [{ model: allowed[0], instruction: 'Abort before a provider response', inputRefs: [] }], { allowed, revision: 'v1' });
  while (!manager.require(scope, empty!.id).modelRequestStartedAt) await new Promise(resolve => setTimeout(resolve, 1));
  manager.cancel(scope, empty!.id); await manager.settled();
  const emptyResult = manager.require(scope, empty!.id);
  assert.equal(emptyResult.state, 'cancelled'); assert.equal(emptyResult.modelVerification, 'unverified');
  assert.equal(emptyResult.observedModel, undefined); assert.equal(emptyResult.usage.cost, null);
  assert.deepEqual({ input: emptyResult.usage.input, output: emptyResult.usage.output, cacheRead: emptyResult.usage.cacheRead, cacheWrite: emptyResult.usage.cacheWrite }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

  const [metered] = manager.submit(scope, 'metered-abort', [{ model: allowed[1], instruction: 'Abort after metered provider work', inputRefs: [] }], { allowed, revision: 'v1' });
  while (!manager.require(scope, metered!.id).modelRequestStartedAt) await new Promise(resolve => setTimeout(resolve, 1));
  manager.cancel(scope, metered!.id); await manager.settled();
  const meteredResult = manager.require(scope, metered!.id);
  assert.equal(meteredResult.state, 'cancelled'); assert.equal(meteredResult.modelVerification, 'unverified');
  assert.equal(meteredResult.observedModel, undefined);
  assert.equal(meteredResult.usage.input, 3); assert.equal(meteredResult.usage.output, 1); assert.equal(meteredResult.usage.cost, 0.01);
});

test('missing worker credentials reject the whole admission before any model or parent fallback call', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-no-auth-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const workerProvider = 'aimo-worker-no-auth-fixture'; const parentProvider = 'aimo-parent-auth-fixture'; let requests = 0;
  runtime.registerProvider(workerProvider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1',
    models: [{ id: 'fast-worker', name: 'fast-worker', reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 }],
    streamSimple: () => { requests++; return createAssistantMessageEventStream(); },
  });
  runtime.registerProvider(parentProvider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'parent-test-only',
    models: [{ id: 'astra-parent', name: 'astra-parent', reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 }],
    streamSimple: () => { requests++; return createAssistantMessageEventStream(); },
  });
  await runtime.setRuntimeApiKey(parentProvider, 'parent-test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => { throw new Error('environment must not be opened'); } });
  const store = new MemoryTaskStore();
  const manager = new AgentOrchestrator({ store, runner, id: randomUUID, hash,
    validate: (_scope, _input, model) => runner.validateModel(model) });
  t.after(() => manager.shutdown());
  const worker = { provider: workerProvider, id: 'fast-worker' };
  assert.throws(() => manager.submit(scope, 'no-auth', [{ model: worker, instruction: 'Must use the worker', inputRefs: [] }], { allowed: [worker], revision: 'v1' }), /worker_model_not_authenticated/);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(store.list().length, 0, 'failed validation does not persist a partial batch');
  assert.equal(requests, 0, 'neither the unauthenticated worker nor authenticated Astra is called');
});

test('non-delegable capability fails before the Pi SDK sends a worker or Astra request', { timeout: 15_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-capability-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-capability-fixture'; let requests = 0;
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: ['astra-parent', 'fast-worker'].map(id => ({ id, name: id, reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 })),
    streamSimple: () => { requests++; return createAssistantMessageEventStream(); },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const worker = { provider, id: 'fast-worker' };
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({
    cwd, publicationHash: 'fixture:v1', skills: [], context: 'attempt a forbidden host write',
    tools: [{ name: 'aimo_execute', label: 'Host execution', description: 'Must remain parent-owned', parameters: { type: 'object', properties: {}, additionalProperties: false }, execute: async () => ({ content: [{ type: 'text', text: 'wrong' }], details: {} }) } as never],
  }) });
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash,
    validate: (_scope, _input, model) => runner.validateModel(model) });
  t.after(() => manager.shutdown());
  const [submitted] = manager.submit(scope, 'capability', [{ model: worker, instruction: 'Execute on the host', inputRefs: [], toolHints: ['aimo_execute'] }], { allowed: [worker], revision: 'v1' });
  const [result] = await manager.wait(scope, [submitted!.id], 'all', 10_000);
  assert.equal(result!.state, 'failed'); assert.equal(result!.failureCode, 'worker_tool_not_delegable');
  assert.equal(result!.modelVerification, 'unverified'); assert.equal(result!.observedModel, undefined);
  assert.equal(requests, 0, 'capability rejection cannot fall through to either registered model');
});

test('real Pi tool loop reads a newly needed method during the same worker task', { timeout: 15_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-skills-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-method-fixture'; let turns = 0; const reads: string[] = [];
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: [{ id: 'fast', name: 'fast', reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 }],
    streamSimple: (model, context) => {
      ++turns;
      const content = turns <= 2 ? [{ type: 'toolCall' as const, id: 'read-aesthetic-' + turns, name: 'aimo_read_skill', arguments: { name: 'composition', ...(turns === 2 ? { resource: 'details' } : {}) } }] : [{ type: 'text' as const, text: 'Use the provided composition method.' }];
      if (turns === 1) {
        assert.match(getCurrentSystemPrompt(context.messages) ?? '', /composition: Proportion and depth/);
        assert.doesNotMatch(getCurrentSystemPrompt(context.messages) ?? '', /INDEX_ONLY|SPECIFIC_DEPTH_GUIDANCE/);
        assert.deepEqual(getCurrentTools(context.messages)?.map(tool => tool.name), ['aimo_read_skill']);
      }
      else if (turns === 2) assert.match(JSON.stringify(context.messages), /INDEX_ONLY/);
      else assert.match(JSON.stringify(context.messages), /SPECIFIC_DEPTH_GUIDANCE/);
      const message = { role: 'assistant' as const, content, api: 'openai-completions' as const, provider, model: model.id, stopReason: turns <= 2 ? 'toolUse' as const : 'stop' as const, timestamp: Date.now(), usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { ...cost, total: 0 } } };
      const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: message.stopReason, message }); return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'v1', context: 'repair the facade', tools: [], skills: [{ name: 'composition', description: 'Proportion and depth', content: 'INDEX_ONLY: use resource details for depth.', contentHash: 'sha256:index', resources: [{ name: 'details', content: 'SPECIFIC_DEPTH_GUIDANCE', contentHash: 'sha256:resource' }] }], skillRead: name => { reads.push(name); } }) });
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, hash, id: randomUUID }); t.after(() => manager.shutdown());
  const model = { provider, id: 'fast' }; const [task] = manager.submit(scope, 'call', [{ instruction: 'Repair with methods as needed', inputRefs: [] }], { allowed: [model], fastModel: model, revision: 'v1' });
  const [result] = await manager.wait(scope, [task!.id], 'all', 10000);
  assert.equal(result!.state, 'succeeded', JSON.stringify(result)); assert.deepEqual(reads, ['composition', 'composition/details']); assert.equal(turns, 3);
});

test('an unknown optional skill hint emits a diagnostic while the general worker still succeeds', { timeout: 15_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-optional-hint-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-optional-hint-fixture';
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: [{ id: 'fast', name: 'fast', reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 }],
    streamSimple: model => {
      const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Completed without the optional method.' }], api: 'openai-completions' as const, provider, model: model.id, stopReason: 'stop' as const, timestamp: Date.now(), usage: { input: 2, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 4, cost: { ...cost, total: 0 } } };
      const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: 'stop', message }); return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'fixture:v1', context: 'general task', tools: [], skills: [] }) });
  const diagnostics: string[] = [];
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, hash, id: randomUUID,
    validate: (_scope, _input, model) => runner.validateModel(model),
    changed: task => { if (task.failureCode) diagnostics.push(task.failureCode); } });
  t.after(() => manager.shutdown());
  const model = { provider, id: 'fast' };
  const [task] = manager.submit(scope, 'optional-hint', [{ model, instruction: 'Complete the bounded task', inputRefs: [], skillHints: ['not-published'] }], { allowed: [model], revision: 'v1' });
  const [result] = await manager.wait(scope, [task!.id], 'all', 10_000);
  assert.equal(result!.state, 'succeeded'); assert.equal(result!.failureCode, undefined);
  assert.ok(diagnostics.includes('worker_optional_skill_missing'));
});

test('live tracker mirrors thinking, text and partial tool arguments into bounded tails', async () => {
  const { trackLive } = await import('../src/pi/runner.js');
  let listener!: (event: unknown) => void; let unsubscribed = false;
  const session = { subscribe: (fn: (event: unknown) => void) => { listener = fn; return () => { unsubscribed = true; }; } };
  const views: { thinking: string; output: string; activity: string }[] = [];
  const stop = trackLive(session as never, live => views.push(live));
  const update = (assistantMessageEvent: unknown) => listener({ type: 'message_update', assistantMessageEvent });
  update({ type: 'thinking_start', contentIndex: 0, partial: { content: [] } });
  update({ type: 'thinking_delta', contentIndex: 0, delta: 'plan', partial: { content: [] } });
  update({ type: 'text_delta', contentIndex: 1, delta: 'Saving candidate.', partial: { content: [] } });
  const call = { type: 'toolCall', name: 'aimo_create_candidate', arguments: { name: 'a.cs', content: 'class A {' } };
  update({ type: 'toolcall_start', contentIndex: 2, partial: { content: [{}, {}, call] } });
  update({ type: 'toolcall_delta', contentIndex: 2, delta: '{"x', partial: { content: [{}, {}, call] } });
  listener({ type: 'tool_execution_start', toolName: 'aimo_create_candidate' });
  update({ type: 'thinking_delta', contentIndex: 0, delta: 'x'.repeat(9000), partial: { content: [] } });
  const last = views.at(-1)!;
  assert.equal(views[1]!.thinking, 'plan');
  assert.match(views[4]!.output, /Saving candidate\.\n\[aimo_create_candidate\]\nclass A \{/);
  assert.equal(views[4]!.activity, 'tool:aimo_create_candidate');
  assert.equal(views[5]!.activity, 'calling:aimo_create_candidate');
  assert.equal(last.thinking.length, 8000);
  stop(); assert.ok(unsubscribed);
});

test('a request enlarged by a large tool result is sent without token preflight (no token caps, 2026-09-24)', { timeout: 15000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-preflight-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-preflight-fixture', worker = { provider, id: 'worker' }; let requests = 0; let saved = false;
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: [{ id: worker.id, name: worker.id, reasoning: false, input: ['text'], cost, contextWindow: 1000000, maxTokens: 1024 }],
    streamSimple: (model, context) => {
      requests++;
      if (requests === 2) assert.ok(JSON.stringify(context.messages).includes('r'.repeat(161160)), 'the whole tool result reaches transport');
      const content = requests === 1 ? [{ type: 'toolCall' as const, id: 'report', name: 'read_report', arguments: {} }] : [{ type: 'text' as const, text: 'Report read' }];
      const stopReason = requests === 1 ? 'toolUse' as const : 'stop' as const;
      const message = { role: 'assistant' as const, content,
        api: 'openai-completions' as const, provider, model: model.id, stopReason, timestamp: Date.now(),
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { ...cost, total: 0 } } };
      const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'fixture', skills: [], context: 'short task',
    resultRefs: () => saved ? ['durable-ready-candidate'] : [],
    tools: [{ name: 'read_report', label: 'Read', description: 'Read report', parameters: { type: 'object', properties: {} } as never,
      execute: async () => { saved = true; return { content: [{ type: 'text', text: 'r'.repeat(161160) }], details: {} }; } }],
  }) });
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash }); t.after(() => manager.shutdown());
  const [task] = manager.submit(scope, 'preflight', [{ instruction: 'Read report', inputRefs: [] }], { allowed: [worker], fastModel: worker, revision: 'v1' });
  const [result] = await manager.wait(scope, [task!.id], 'all', 10000);
  assert.equal(requests, 2, 'the enlarged second request reaches transport');
  assert.equal(result!.failureCode, undefined); assert.equal(result!.state, 'succeeded');
  assert.equal(result!.result?.partial, undefined); assert.deepEqual(result!.result?.artifactRefs, ['durable-ready-candidate']);
  assert.equal(result!.usage.input, 20); assert.equal(result!.usage.cost, null); assert.equal(result!.stop?.reason, undefined);
});

test('three real SDK siblings are sent concurrently with Pi-chosen output limits and price-weighted usage', { timeout: 15000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-output-cap-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-output-cap-fixture', worker = { provider, id: 'worker' };
  const prices = { input: 10, output: 60, cacheRead: 1, cacheWrite: 10 };
  const caps: (number | undefined)[] = [];
  let release!: () => void; const barrier = new Promise<void>(resolve => release = resolve);
  let manager!: AgentOrchestrator;
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: [{ id: worker.id, name: worker.id, reasoning: false, input: ['text'], cost: prices, contextWindow: 1000000, maxTokens: 8192 }],
    streamSimple: (model, _context, options) => {
      caps.push(options?.maxTokens);
      assert.equal(model.id, worker.id);
      if (caps.length === 3) release();
      const stream = createAssistantMessageEventStream();
      void barrier.then(() => {
        const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'ready' }],
          api: 'openai-completions' as const, provider, model: model.id, stopReason: 'stop' as const, timestamp: Date.now(),
          usage: { input: 10, output: 5, cacheRead: 20, cacheWrite: 0, totalTokens: 35, cost: { input: .0001, output: .0003, cacheRead: .00002, cacheWrite: 0, total: .00042 } } };
        stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: 'stop', message });
      });
      return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'fixture', skills: [], tools: [], context: 'short task' }) });
  manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash });
  t.after(async () => { release(); manager.shutdown(); await manager.settled(); });
  const tasks = manager.submit(scope, 'siblings', ['a', 'b', 'c'].map(instruction => ({ instruction, inputRefs: [] })), { allowed: [worker], fastModel: worker, revision: 'v1' });
  const results = await manager.wait(scope, tasks.map(task => task.id), 'all', 5000);
  assert.equal(caps.length, 3, 'one and only one transport request per sibling');
  assert.equal(new Set(caps).size, 1, 'no sibling output limit is negotiated down by a token reservation');
  assert.ok(results.every(result => result.state === 'succeeded'));
  assert.equal(manager.usage(scope).rawUsed, 105); assert.equal(manager.usage(scope).inputEquivalent, 126);
  assert.ok(manager.usage(scope).taskWeights.every(weight => weight.output === 6 && weight.cacheRead === .1 && weight.source === 'model-price'));
});

/** Real PNG pixels with correct chunks/CRC, not an image-shaped arbitrary payload. */
function noisyPng(width: number, height: number): string {
  const crc = (bytes: Buffer) => { let value = 0xffffffff; for (const byte of bytes) { value ^= byte; for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0); } return (value ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), head = Buffer.alloc(4), tail = Buffer.alloc(4); head.writeUInt32BE(data.length); tail.writeUInt32BE(crc(body)); return Buffer.concat([head, body, tail]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const pixels = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), randomBytes(width * 4)])));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

test('real SDK image requests send bounded vision input, retain originals, and reject unsupported/unknown images before transport', { timeout: 30000 }, async t => {
  const original = noisyPng(1536, 48);
  assert.ok(Buffer.from(original, 'base64').length > 100 * 1024);
  for (const scenario of ['two-images', 'malformed', 'text-model'] as const) await t.test(scenario, async t => {
    const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-vision-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    const provider = 'aimo-worker-vision-' + scenario, worker = { provider, id: 'worker' }; let requests = 0;
    const rawImages = scenario === 'malformed' ? ['not-a-decodable-image'] : [original, original];
    const toolResult = { content: rawImages.map(data => ({ type: 'image' as const, mimeType: 'image/png', data })), details: {} };
    let manager!: AgentOrchestrator;
    runtime.registerProvider(provider, {
      api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
      models: [{ id: worker.id, name: worker.id, reasoning: false, input: scenario === 'text-model' ? ['text'] : ['text', 'image'], cost, contextWindow: 128000, maxTokens: 1024 }],
      streamSimple: (model, context) => {
        requests++;
        if (requests === 2) {
          const images = context.messages.flatMap(message => typeof message.content === 'string' ? [] : message.content.filter(block => block.type === 'image'));
          assert.equal(images.length, 2);
          for (const image of images) {
            assert.equal(image.type, 'image'); if (image.type !== 'image') continue;
            assert.notEqual(image.data, original, 'only outgoing images are resized');
          }
          const notices = context.messages.flatMap(message => typeof message.content === 'string' ? [] : message.content.filter(block => block.type === 'text').map(block => block.text));
          assert.ok(notices.some(text => text.includes('original 1536x48; transmitted 1024x32')));
        }
        const content = requests === 1 ? [{ type: 'toolCall' as const, id: 'images', name: 'read_images', arguments: {} }] : [{ type: 'text' as const, text: 'Both images inspected' }];
        const stopReason = requests === 1 ? 'toolUse' as const : 'stop' as const;
        const message = { role: 'assistant' as const, content, api: 'openai-completions' as const, provider, model: model.id, stopReason, timestamp: Date.now(), usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { ...cost, total: 0 } } };
        const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
      },
    });
    await runtime.setRuntimeApiKey(provider, 'test-only');
    const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'fixture', skills: [], context: 'Inspect authorized images',
      tools: [{ name: 'read_images', label: 'Read images', description: 'Read authorized images', parameters: { type: 'object', properties: {} } as never, execute: async () => toolResult }],
    }) });
    manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash }); t.after(async () => { manager.shutdown(); await manager.settled(); });
    const [task] = manager.submit(scope, 'image', [{ instruction: 'Inspect images', inputRefs: [] }], { allowed: [worker], fastModel: worker, revision: 'v1' });
    const [result] = await manager.wait(scope, [task!.id], 'all', 10000);
    assert.equal(requests, scenario === 'two-images' ? 2 : 1);
    assert.equal(result!.state, scenario === 'two-images' ? 'succeeded' : 'failed');
    if (scenario !== 'two-images') { assert.equal(result!.failureCode, scenario === 'malformed' ? 'worker_image_dimensions_unknown' : 'worker_image_budget_unsupported'); assert.equal(manager.usage(scope).inputEquivalent, 15, 'the rejected request was never sent and adds no usage'); }
    assert.deepEqual(toolResult.content.map(image => image.data), rawImages, 'authorized artifact content/transcript input is never rewritten');
  });
});

test('unusually expensive cache-read input is price-weighted in recorded usage and never refuses the request (H4)', { timeout: 15000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-cache-price-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-expensive-cache', worker = { provider, id: 'worker' }; let requests = 0;
  runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: [{ id: worker.id, name: worker.id, reasoning: false, input: ['text'], cost: { input: 1, output: 1, cacheRead: 3, cacheWrite: 1 }, contextWindow: 128000, maxTokens: 1024 }],
    streamSimple: model => {
      requests++;
      const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'done' }], api: 'openai-completions' as const, provider, model: model.id, stopReason: 'stop' as const, timestamp: Date.now(),
        usage: { input: 100, output: 10, cacheRead: 5000, cacheWrite: 0, totalTokens: 5110, cost: { input: .0001, output: .00001, cacheRead: .015, cacheWrite: 0, total: .01511 } } };
      const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: 'stop', message }); return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'fixture', skills: [], tools: [], context: 'short task' }) });
  // Legacy token fields from an old workers.json are accepted and ignored.
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash, limits: { runTokens: 10000, reservationTokens: 1000 } as never }); t.after(() => manager.shutdown());
  const [task] = manager.submit(scope, 'price', [{ instruction: 'short task', inputRefs: [] }], { allowed: [worker], fastModel: worker, revision: 'v1' });
  const [result] = await manager.wait(scope, [task!.id], 'all', 10000);
  assert.equal(requests, 1); assert.equal(result!.state, 'succeeded'); assert.equal(result!.failureCode, undefined);
  assert.equal(manager.usage(scope).rawUsed, 5110); assert.equal(manager.usage(scope).inputEquivalent, 100 + 10 + 3 * 5000);
  assert.equal(manager.usage(scope).taskWeights[0]!.cacheRead, 3);
});

for (const api of ['anthropic-messages', 'bedrock-converse-stream'] as const) test('real SDK ' + api + ' payload carries an explicit caller output cap plus the SDK thinking budget', { timeout: 15000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-thinking-ceiling-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-ceiling-' + api, worker = { provider, id: 'anthropic.claude-3-7-sonnet' };
  runtime.registerProvider(provider, { api, baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: worker.id, name: 'Claude 3.7 Sonnet', reasoning: true, input: ['text'], cost, contextWindow: 128000, maxTokens: 64000 }] });
  await runtime.setRuntimeApiKey(provider, 'test-only'); let manager!: AgentOrchestrator; let observedMax: number | undefined;
  const runner = new PiWorkerRunner({ runtime, thinkingLevel: 'high', maxOutputTokens: 8192,
    environment: async () => ({ cwd, publicationHash: 'fixture', skills: [], tools: [], context: 'bounded task' }),
    wrapStream: (_task, stream) => (model, context, options) => stream(model, context, { ...options, env: { ...options?.env, AWS_BEDROCK_SKIP_AUTH: '1', AWS_REGION: 'us-east-1' },
      onPayload: payload => {
        const request = payload as { max_tokens?: number; inferenceConfig?: { maxTokens?: number } };
        observedMax = request.max_tokens ?? request.inferenceConfig?.maxTokens;
        // Stop before network: the production SDK has already built the actual provider payload.
        throw new Error('fixture payload inspected before transport');
      },
    }),
  });
  manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash }); t.after(async () => { manager.shutdown(); await manager.settled(); });
  const [task] = manager.submit(scope, 'thinking', [{ instruction: 'bounded task', inputRefs: [] }], { allowed: [worker], fastModel: worker, revision: 'v1' });
  await manager.wait(scope, [task!.id], 'all', 10000);
  assert.equal(observedMax, 24576, 'SDK adds high thinking budget16384 to answer ceiling8192');
  assert.equal(manager.usage(scope).inputEquivalent, 0, 'a request that never reached the provider adds no usage');
});

for (const inputTokens of [0, 10]) test('partial SDK response with incomplete usage records only the reported usage, across restart: input=' + inputTokens, { timeout: 15000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-worker-incomplete-usage-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'aimo-worker-incomplete-' + inputTokens, worker = { provider, id: 'worker' }; let manager!: AgentOrchestrator; let pending: number | undefined = -1;
  runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: worker.id, name: worker.id, reasoning: false, input: ['text'], cost, contextWindow: 128000, maxTokens: 1024 }],
    streamSimple: model => {
      pending = manager.list(scope)[0]!.pendingRequestTokens;
      const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Partially saved candidate' }], api: 'openai-completions' as const, provider, model: model.id,
        stopReason: 'error' as const, errorMessage: 'stream disconnected before final usage', timestamp: Date.now(), usage: { input: inputTokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: inputTokens, cost: { ...cost, total: 0 } } };
      const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'error', reason: 'error', error: message }); return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'fixture', skills: [], tools: [], context: 'bounded task', resultRefs: () => ['durable-candidate'] }) });
  const options = { store: new MemoryTaskStore(), runner, id: randomUUID, hash }; manager = new AgentOrchestrator(options); t.after(async () => { manager.shutdown(); await manager.settled(); });
  const [task] = manager.submit(scope, 'partial', [{ instruction: 'write candidate', inputRefs: [] }], { allowed: [worker], fastModel: worker, revision: 'v1' });
  const [result] = await manager.wait(scope, [task!.id], 'all', 10000); await manager.settled();
  assert.equal(pending, undefined, 'no worst-case reservation is written before transport');
  assert.equal(manager.usage(scope).inputEquivalent, inputTokens, 'recorded usage is what the response reported'); assert.equal(result!.stop?.reason, 'provider_error');
  assert.equal(result!.usage.input, inputTokens); assert.equal(result!.result?.partial, true); assert.match(result!.result!.text, /Partially saved/); assert.deepEqual(result!.result?.artifactRefs, ['durable-candidate']);
  const restored = new AgentOrchestrator(options); t.after(() => restored.shutdown()); assert.equal(restored.usage(scope).inputEquivalent, inputTokens);
});
