// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Harness, MemoryStorage, createRegistry, defineExtension, createModels, BACKGROUND_CONTEXT as context, type Storage } from '../../../packages/durable-host/test/pi-support.js';
import { openDurableStorage } from '../../../packages/durable-host/src/storage.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createFastCanvasTask, type FastCanvasTaskInput, type FastCanvasTaskPorts } from '../src/durable/fast-canvas-task.js';
import { FAST_CANVAS_COHORT_V2 } from './support/fast-canvas-cohort-v2.js';

const input: FastCanvasTaskInput = { identity: { tenant: 'tenant', principalId: 'account', projectId: 'project', conversationId: 'logical-conversation' }, runId: 'run', requestId: 'user:request', input: FAST_CANVAS_COHORT_V2[0]!.input,
  model: { provider: 'qualified-test', id: 'fast', configRevision: 'frozen-1' } };
function ports(overrides: Partial<FastCanvasTaskPorts> = {}) {
  const calls = { plan: 0, apply: 0, complete: 0, fallback: 0 };
  const value: FastCanvasTaskPorts = {
    active: async () => true,
    plan: async value => { calls.plan++; assert.deepEqual(value.model, input.model); return { text: JSON.stringify(FAST_CANVAS_COHORT_V2[0]!.expected), model: 'qualified-test/fast', usage: { input: 20, output: 30 } }; },
    apply: async (_input, _plan, call) => { calls.apply++; return { status: 'applied', result: { callId: call.callId, status: 'suggested' } }; },
    complete: async () => { calls.complete++; },
    fallback: async value => { calls.fallback++; assert.equal(value.requestId, 'user:request'); }, ...overrides,
  };
  return { calls, value };
}
async function fixture(ports: FastCanvasTaskPorts, storage: Storage = new MemoryStorage()) {
  const task = createFastCanvasTask(ports), registry = createRegistry();
  registry.install(defineExtension({ name: 'canvas-task-test', tasks: [task] }));
  const models = createModels();
  const harness = await Harness.open(storage, { models, registry }, context);
  const conversation = await harness.createConversation({ ownership: { kind: 'ownerless' } }, context);
  const id = await conversation.commit(tx => tx.createTask(task, input, { ownership: { kind: 'conversation' } }), context);
  return { harness, id, storage, models, registry, conversation };
}
test('same-conversation task persists raw model answer/usage and completes without any generation task', async () => {
  const p = ports(), f = await fixture(p.value);
  try {
    f.harness.resume(); const result = await f.harness.waitForTask(f.id, context);
    assert.equal(result.state.outcome.status, 'completed');
    if (result.state.outcome.status !== 'completed') assert.fail();
    assert.equal(result.state.outcome.result.route, 'canvas');
    assert.deepEqual(result.state.outcome.result.usage, { input: 20, output: 30 });
    assert.deepEqual(p.calls, { plan: 1, apply: 1, complete: 1, fallback: 0 });
    assert.equal((await f.storage.scanTasks({ kind: 'pi.generation' }, 100, undefined, context)).items.length, 0);
    assert.equal(result.conversationId, f.conversation.id);
  } finally { await f.harness.close(context); }
});
test('defer falls back with original request identity once and does not mutate or complete', async () => {
  const p = ports({ plan: async () => ({ text: '{"status":"defer","reasonCode":"out_of_scope"}', model: 'qualified-test/fast', usage: { output: 10 } }) }), f = await fixture(p.value);
  try {
    f.harness.resume(); const result = await f.harness.waitForTask(f.id, context);
    assert.equal(result.state.outcome.status, 'completed');
    if (result.state.outcome.status !== 'completed') assert.fail();
    assert.equal(result.state.outcome.result.route, 'ordinary');
    assert.equal(p.calls.fallback, 1); assert.equal(p.calls.apply, 0); assert.equal(p.calls.complete, 0);
  } finally { await f.harness.close(context); }
});
test('cancelling blocked planning prevents apply, completion and ordinary fallback', async () => {
  let started!: () => void; const seen = new Promise<void>(resolve => { started = resolve; });
  const p = ports({ plan: async (_input, signal) => { started(); return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })); } }), f = await fixture(p.value);
  try {
    f.harness.resume(); await seen; await f.harness.abortTask(f.id, context);
    const result = await f.harness.waitForTask(f.id, context);
    assert.equal(result.state.outcome.status, 'aborted');
    assert.equal(p.calls.apply + p.calls.complete + p.calls.fallback, 0);
  } finally { await f.harness.close(context); }
});
test('pending task reopens under the same identity and does not invent an Astra session', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-fast-task-')), path = join(directory, 'durable.sqlite');
  const p = ports(), f = await fixture(p.value, await openDurableStorage(path));
  await f.harness.close(context);
  const storage = await openDurableStorage(path), reopened = await Harness.open(storage, { models: f.models, registry: f.registry }, context);
  try {
    reopened.resume(); const result = await reopened.waitForTask(f.id, context);
    assert.equal(result.state.outcome.status, 'completed');
    assert.deepEqual(p.calls, { plan: 1, apply: 1, complete: 1, fallback: 0 });
    assert.equal((await storage.scanConversations({}, 100, undefined, context)).items.filter(value => value.id === f.conversation.id).length, 1);
  } finally { await reopened.close(context); rmSync(directory, { recursive: true, force: true }); }
});

test('restart after an applied effect reuses its receipt and retained model answer', { timeout: 15000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-fast-effect-')), path = join(directory, 'durable.sqlite');
  let effectReady!: () => void;
  const ready = new Promise<void>(resolve => { effectReady = resolve; });
  let mutations = 0, invocations = 0;
  const receipts = new Map<string, { status: 'applied'; result: { callId: string } }>();
  const p = ports({ apply: async (_input, _plan, call, signal) => {
    invocations++;
    const previous = receipts.get(call.callId);
    if (previous) return previous;
    mutations++; receipts.set(call.callId, { status: 'applied', result: { callId: call.callId } }); effectReady();
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('shutdown after effect')), { once: true }));
  } });
  const f = await fixture(p.value, await openDurableStorage(path));
  f.harness.resume(); await ready; await f.harness.close(context);
  const reopened = await Harness.open(await openDurableStorage(path), { models: f.models, registry: f.registry }, context);
  try {
    reopened.resume(); const result = await reopened.waitForTask(f.id, context);
    assert.equal(result.state.outcome.status, 'completed');
    assert.equal(mutations, 1); assert.equal(invocations, 2); assert.equal(p.calls.plan, 1); assert.equal(p.calls.complete, 1); assert.equal(p.calls.fallback, 0);
  } finally { await reopened.close(context); rmSync(directory, { recursive: true, force: true }); }
});

test('unknown mutation outcome faults without switching to ordinary generation', async () => {
  let attempts = 0;
  const p = ports({ apply: async () => { attempts++; throw new Error('canvas_effect_outcome_unknown'); } }), f = await fixture(p.value);
  try {
    f.harness.resume(); const result = await f.harness.waitForTask(f.id, context);
    assert.equal(result.state.outcome.status, 'faulted');
    assert.equal(attempts, 1); assert.equal(p.calls.complete, 0); assert.equal(p.calls.fallback, 0);
  } finally { await f.harness.close(context); }
});

test('restart after fallback submission reuses the original request rather than admitting it twice', { timeout: 15000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-fast-fallback-')), path = join(directory, 'durable.sqlite');
  let submitted!: () => void; const seen = new Promise<void>(resolve => { submitted = resolve; });
  const submissions = new Set<string>(); let invocations = 0;
  const p = ports({ plan: async () => ({ text: '{"status":"defer","reasonCode":"out_of_scope"}', model: 'qualified-test/fast', usage: {} }),
    fallback: async (value, _reason, signal) => {
      invocations++;
      if (submissions.has(value.requestId)) return;
      submissions.add(value.requestId); submitted();
      await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('shutdown after submission')), { once: true }));
    },
  });
  const f = await fixture(p.value, await openDurableStorage(path));
  f.harness.resume(); await seen; await f.harness.close(context);
  const reopened = await Harness.open(await openDurableStorage(path), { models: f.models, registry: f.registry }, context);
  try {
    reopened.resume(); const result = await reopened.waitForTask(f.id, context);
    assert.equal(result.state.outcome.status, 'completed');
    assert.deepEqual([...submissions], ['user:request']); assert.equal(invocations, 2); assert.equal(p.calls.apply, 0); assert.equal(p.calls.complete, 0);
  } finally { await reopened.close(context); rmSync(directory, { recursive: true, force: true }); }
});
