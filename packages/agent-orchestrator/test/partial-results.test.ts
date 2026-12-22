// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { AgentOrchestrator, MemoryTaskStore } from '../src/core/index.js';
import type { TaskStore, WorkerRunner } from '../src/core/index.js';

// Review 6.1 (F5, "partial never succeeds", LB-2): what a stopped or partial worker leaves behind.
const model = { provider: 'fixture', id: 'fast' };
const policy = { allowed: [model], fastModel: model, revision: 'v1' };
const scope = { principalId: 'a', projectId: 'b', conversationId: 'c', runId: 'd' };
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const fixture = (runner: WorkerRunner, store: TaskStore = new MemoryTaskStore()) => new AgentOrchestrator({ store, runner, id: randomUUID, hash });

test('an aborted runner returning partial refs after cancel keeps them as partial and stays unacceptable', async () => {
  const manager = fixture({ run: (_task, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => resolve({ text: 'half', artifactRefs: ['cand'], partial: true, failureCode: 'worker_aborted' }), { once: true });
  }) });
  const [task] = manager.submit(scope, 'k', [{ instruction: 'x', inputRefs: [] }], policy);
  await tick();
  manager.cancel(scope, task!.id); await manager.settled();
  const done = manager.require(scope, task!.id);
  assert.equal(done.state, 'cancelled');
  assert.equal(done.result?.partial, true);
  assert.deepEqual(done.result?.artifactRefs, ['cand']);
  assert.throws(() => manager.decide(scope, task!.id, 'accepted', done.revision, () => {}), /worker_result_unavailable/);
});

test('F5: a complete result that lands after cancel keeps its refs, marked partial, and the task stays cancelled', async () => {
  let finish!: () => void;
  const manager = fixture({ run: () => new Promise(resolve => { finish = () => resolve({ text: 'done', artifactRefs: ['cand'] }); }) });
  const [task] = manager.submit(scope, 'k', [{ instruction: 'x', inputRefs: [] }], policy);
  await tick();
  finish(); manager.cancel(scope, task!.id); // the runner resolved in the same tick the cancel committed
  await manager.settled();
  const done = manager.require(scope, task!.id);
  assert.equal(done.state, 'cancelled');
  assert.equal(done.result?.partial, true, 'late complete result is retained as partial evidence');
  assert.deepEqual(done.result?.artifactRefs, ['cand']);
  assert.throws(() => manager.decide(scope, task!.id, 'accepted', done.revision, () => {}), /worker_result_unavailable/);
});

test('a runner result flagged partial never makes the task succeeded', async () => {
  const manager = fixture({ run: async () => ({ text: 'half', artifactRefs: ['cand'], partial: true }) });
  const [task] = manager.submit(scope, 'k', [{ instruction: 'x', inputRefs: [] }], policy);
  const [done] = await manager.wait(scope, [task!.id]);
  assert.notEqual(done!.state, 'succeeded');
  assert.equal(done!.state, 'failed');
  assert.ok(done!.failureCode, 'a partial stop carries a failure code');
  assert.equal(done!.result?.partial, true);
  assert.throws(() => manager.decide(scope, task!.id, 'accepted', done!.revision, () => {}), /worker_result_unavailable/);
});

test('LB-2: shutdown walks in-flight records only, not the full history', () => {
  const inner = new MemoryTaskStore(); let lists = 0;
  const store: TaskStore = { transaction: work => inner.transaction(work), get: key => inner.get(key), put: task => inner.put(task),
    listScope: value => inner.listScope(value), listLive: () => inner.listLive(), list: () => { lists++; return inner.list(); } };
  const manager = fixture({ run: async () => ({ text: '' }) }, store);
  assert.equal(lists, 1, 'restart recovery is the one full scan');
  manager.shutdown();
  assert.equal(lists, 1, 'shutdown does not scan the full history');
});
