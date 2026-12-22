// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AgentOrchestrator, MemoryTaskStore } from '../src/core/index.js';
import type { RunnerEvent, TaskScope, WorkerRunner } from '../src/core/index.js';
const scope: TaskScope = { principalId: 'u', projectId: 'p', conversationId: 'c', runId: 'r' };
const model = { provider: 'fixture', id: 'worker' };
const policy = { allowed: [model], serviceFastModel: model, revision: '1' };
const input = (instruction: string) => ({ instruction, inputRefs: [] });
const usage = (input: number, cacheRead = 0) => ({ input, output: 0, cacheRead, cacheWrite: 0, cost: null });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function setup(runner: WorkerRunner) {
 const store = new MemoryTaskStore();
 const options = { store, runner, id: randomUUID, hash: JSON.stringify };
 return { store, options, manager: new AgentOrchestrator(options) };
}
// No token caps (2026-09-24): `projectedTokens` is accepted for compatibility and ignored; no request is refused for usage.
test('a zero-cache 161160 projected request is sent like its sibling: no request is refused for token usage', async () => {
 const sent: string[] = [];
 const { manager } = setup({ run: async (task, _signal, emit) => {
   emit({ type: 'model-start', projectedTokens: task.input.instruction === 'reports' ? 161160 : 12000 });
   sent.push(task.input.instruction); emit({ type: 'model-end', usage: usage(1000) });
   return { text: 'ready', artifactRefs: ['candidate'] };
 }});
 const tasks = manager.submit(scope, 'batch', [input('reports'), input('sibling')], policy);
 await manager.wait(scope, tasks.map(t => t.id));
 assert.deepEqual([...sent].sort(), ['reports', 'sibling']);
 assert.ok(tasks.every(task => manager.require(scope, task.id).state === 'succeeded'));
 assert.equal(manager.usage(scope).inputEquivalent, 2000);
 manager.shutdown();
});
test('concurrent large requests are all sent; usage is the sum of what was reported (H8)', async () => {
 const emits = new Map<string, (event: RunnerEvent) => void>(); let release!: () => void;
 const gate = new Promise<void>(r => release = r);
 const { manager } = setup({ run: async (task, _signal, emit) => { emits.set(task.input.instruction, emit); await gate; return { text: 'done' }; } });
 const tasks = manager.submit(scope, 'batch', [input('a'), input('b')], policy); await tick();
 emits.get('a')!({ type: 'model-start', projectedTokens: 112000 });
 emits.get('b')!({ type: 'model-start', projectedTokens: 1_000_000 });
 emits.get('b')!({ type: 'model-start', projectedTokens: 1_000_000 });
 assert.equal(manager.usage(scope).inputEquivalent, 0, 'a projection is not usage');
 emits.get('a')!({ type: 'model-end', usage: usage(112000) });
 emits.get('b')!({ type: 'model-end', usage: usage(900000) });
 assert.equal(manager.usage(scope).inputEquivalent, 1_012_000);
 release(); await manager.settled();
 assert.ok(tasks.every(task => manager.require(scope, task.id).state === 'succeeded'));
 manager.shutdown();
});
test('cached reports keep raw usage and unknown cost distinct from input-equivalent usage', async () => {
 const { manager } = setup({ run: async (_task, _signal, emit) => {
   emit({ type: 'model-start', projectedTokens: 125112 });
   emit({ type: 'model-end', usage: { ...usage(45381, 78720), output: 1011 }, budgetTokens: 54264,
     budgetWeights: { input: 1, output: 1, cacheRead: .1, cacheWrite: 1, source: 'model-price' } });
   return { text: 'ready' };
 }});
 const [task] = manager.submit(scope, 'one', [input('cached')], policy); await manager.wait(scope, [task!.id]);
 assert.equal(manager.usage(scope).rawUsed, 125112); assert.equal(manager.usage(scope).inputEquivalent, 54264);
 assert.equal(manager.require(scope, task!.id).usage.cost, null); assert.equal(manager.usage(scope).cost, null);
 assert.equal(manager.usage(scope).taskWeights[0]!.cacheRead, .1);
 manager.shutdown();
});
test('cancel/restart keeps durable partial refs without success revival and never blocks a retry for usage', async () => {
 let release!: () => void; const gate = new Promise<void>(r => release = r);
 const { manager, options } = setup({ run: async (_task, _signal, emit) => {
   emit({ type: 'model-start', projectedTokens: 100000 }); await gate;
   return { text: 'saved before abort', artifactRefs: ['durable-candidate'], partial: true, failureCode: 'worker_aborted' };
 }});
 const [task] = manager.submit(scope, 'one', [input('candidate')], policy); await tick(); manager.cancel(scope, task!.id);
 release(); await manager.settled();
 const record = manager.require(scope, task!.id);
 assert.equal(record.state, 'cancelled'); assert.equal(record.result?.partial, true);
 assert.deepEqual(record.result?.artifactRefs, ['durable-candidate']);
 assert.equal(record.pendingRequestTokens, undefined, 'no reservation is written');
 assert.equal(manager.usage(scope).inputEquivalent, 0, 'an unsettled projection is not charged'); assert.equal(manager.usage(scope).rawUsed, 0);
 manager.shutdown();
 const restored = new AgentOrchestrator(options); restored.reopenRun(scope);
 assert.equal(restored.require(scope, task!.id).state, 'cancelled');
 assert.equal(restored.submit(scope, 'retry', [input('one'), input('two')], policy).length, 2);
 restored.shutdown(); await restored.settled();
});
