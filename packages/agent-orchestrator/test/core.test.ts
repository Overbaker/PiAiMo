// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { AgentOrchestrator, MemoryTaskStore, resolveWorkerModel } from '../src/core/index.js';
import type { OrchestratorLimits, TaskScope, TaskStore, WorkerRunner } from '../src/core/index.js';

const scope: TaskScope = { principalId: 'user', projectId: 'project', conversationId: 'conversation', runId: 'run' };
const models = [{ provider: 'fixture', id: 'fast-one' }, { provider: 'fixture', id: 'fast-two' }];
const policy = { allowed: models, fastModel: models[0], aliases: { quick: models[0]! }, revision: 'v1' };
const input = (instruction = 'implement this part') => ({ instruction, inputRefs: [] });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function fixture(runner: WorkerRunner, limits: Partial<OrchestratorLimits> = {}, store = new MemoryTaskStore()) {
  return { store, manager: new AgentOrchestrator({ store, runner, id: randomUUID, hash: value => createHash('sha256').update(JSON.stringify(value)).digest('hex'), limits }) };
}

test('explicit model/alias and user lock never fall back to parent', () => {
  assert.deepEqual(resolveWorkerModel(policy, 'quick').model, models[0]);
  assert.deepEqual(resolveWorkerModel(policy, models[1]).model, models[1]);
  assert.throws(() => resolveWorkerModel(policy, 'fast'), /worker_model_unavailable/);
  assert.throws(() => resolveWorkerModel({ ...policy, lockedModel: models[0] }, models[1]), /policy_conflict/);
  assert.throws(() => resolveWorkerModel({ allowed: models, revision: 'v1' }), /fast_model_not_configured/);
});

test('code preset records the selected Sol-style medium thinking separately from model identity', async t => {
  const { manager } = fixture({ run: async task => { assert.equal(task.thinkingLevel, 'medium'); return { text: 'code' }; } });
  t.after(() => manager.shutdown());
  const [task] = manager.submit(scope, 'code', [{ ...input(), preset: 'code' }], { allowed: models, presets: { code: { model: models[0]!, thinkingLevel: 'medium' } }, revision: 'v2' });
  assert.equal(task!.thinkingLevel, 'medium');
  await manager.wait(scope, [task!.id]);
});

test('two children reach an actual runner barrier concurrently on separately specified models', async t => {
  const seen: string[] = []; let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const { manager } = fixture({ run: async (task, _signal, emit) => {
    seen.push(task.resolvedModel.id); emit({ type: 'model-start' });
    if (seen.length === 2) release();
    await barrier;
    await new Promise(resolve => setTimeout(resolve, 5));
    return { text: task.input.instruction };
  } });
  t.after(() => manager.shutdown());
  const tasks = manager.submit(scope, 'call', [{ ...input('one'), model: models[0] }, { ...input('two'), model: models[1] }], policy);
  const results = await manager.wait(scope, tasks.map(task => task.id), 'all', 1000);
  assert.deepEqual(seen.sort(), ['fast-one', 'fast-two']);
  assert.ok(results.every(task => task.state === 'succeeded'));
  assert.ok(Math.max(...results.map(task => task.modelRequestStartedAt!)) < Math.min(...results.map(task => task.finishedAt!)));
  assert.deepEqual(manager.submit(scope, 'call', [{ ...input('one'), model: models[0] }, { ...input('two'), model: models[1] }], policy).map(task => task.id), tasks.map(task => task.id));
  assert.equal(seen.length, 2, 'replay does not start more work');
  assert.throws(() => manager.submit(scope, 'call', [input('changed')], policy), /submission_conflict/);
});

test('one admission queue enforces run, principal, provider and global limits while rotating eligible runs', async t => {
  const labels = ['a1', 'a2', 'a3', 'b1', 'b2', 'c1', 'c2'];
  const releases = new Map<string, () => void>();
  const gates = new Map(labels.map(label => [label, new Promise<void>(resolve => releases.set(label, resolve))]));
  const started: string[] = [];
  const workerModels = ['provider-a', 'provider-b', 'provider-c'].map(provider => ({ provider, id: 'fast' }));
  const workerPolicy = { allowed: workerModels, fastModel: workerModels[0], revision: 'limits-v1' };
  const { manager } = fixture({ run: async (task, _signal, emit) => {
    started.push(task.input.instruction); emit({ type: 'model-start' }); await gates.get(task.input.instruction); return { text: task.input.instruction };
  } }, { concurrent: 4, perRun: 2, perPrincipal: 3, perProvider: 2 });
  t.after(async () => { for (const release of releases.values()) release(); manager.shutdown(); await manager.settled(); });
  const scopeA = { ...scope, runId: 'run-a', conversationId: 'conversation-a' };
  const scopeB = { ...scope, runId: 'run-b', conversationId: 'conversation-b' };
  const scopeC = { ...scope, principalId: 'other-user', runId: 'run-c', conversationId: 'conversation-c' };
  manager.submit(scopeA, 'a', [
    { ...input('a1'), model: workerModels[0] }, { ...input('a2'), model: workerModels[1] }, { ...input('a3'), model: workerModels[2] },
  ], workerPolicy);
  manager.submit(scopeB, 'b', [{ ...input('b1'), model: workerModels[0] }, { ...input('b2'), model: workerModels[1] }], workerPolicy);
  manager.submit(scopeC, 'c', [{ ...input('c1'), model: workerModels[0] }, { ...input('c2'), model: workerModels[1] }], workerPolicy);
  await tick();
  assert.deepEqual(started, ['a1', 'b1', 'a2', 'c2'], 'ready tasks rotate across runs while every capacity axis is saturated');
  const initialRunning = [...manager.list(scopeA), ...manager.list(scopeB), ...manager.list(scopeC)].filter(task => task.state === 'running');
  assert.equal(initialRunning.length, 4);
  assert.equal(initialRunning.filter(task => task.resolvedModel.provider === 'provider-a').length, 2);
  assert.equal(initialRunning.filter(task => task.resolvedModel.provider === 'provider-b').length, 2);
  assert.equal(manager.list(scopeA).filter(task => task.state === 'running').length, 2);
  assert.equal([...manager.list(scopeA), ...manager.list(scopeB)].filter(task => task.state === 'running').length, 3);

  releases.get('a1')!(); await tick();
  assert.equal(started.at(-1), 'a3', 'the next eligible run receives the released slot');
  releases.get('a2')!(); await tick();
  assert.equal(started.at(-1), 'b2', 'rotation continues instead of refilling only the previous run');
  releases.get('b1')!(); await tick();
  assert.equal(started.at(-1), 'c1', 'a provider-limited task starts only after that provider has capacity');
});

test('a queued deadline removes work without ever entering the runner', async t => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const started: string[] = [];
  const { manager } = fixture({ run: async task => { started.push(task.input.instruction); await gate; return { text: 'done' }; } },
    { concurrent: 1, queueTimeoutMs: 25, taskTimeoutMs: 1000 });
  t.after(() => { release(); manager.shutdown(); });
  const [first, queued] = manager.submit(scope, 'queue-deadline', [input('running'), input('never-started')], policy);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(started, ['running']);
  assert.equal(manager.require(scope, queued!.id).state, 'timed_out');
  assert.equal(manager.require(scope, queued!.id).modelRequestStartedAt, undefined);
  release(); await manager.wait(scope, [first!.id], 'all', 1000);
});

test('a running deadline does not release its physical slot until the runner really settles', async t => {
  const releases: (() => void)[] = []; const started: string[] = [];
  const { manager } = fixture({ run: async (task, _signal, emit) => {
    started.push(task.input.instruction); emit({ type: 'model-start' }); await new Promise<void>(resolve => releases.push(resolve)); return { text: 'late' };
  } }, { concurrent: 1, queueTimeoutMs: 1000, taskTimeoutMs: 25 });
  t.after(() => { for (const release of releases) release(); manager.shutdown(); });
  const [timed, next] = manager.submit(scope, 'run-deadline', [input('slow'), input('next')], policy);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(manager.require(scope, timed!.id).state, 'timed_out');
  assert.equal(manager.require(scope, next!.id).state, 'queued'); assert.deepEqual(started, ['slow']);
  releases[0]!();
  while (started.length < 2) await new Promise(resolve => setTimeout(resolve, 1));
  assert.deepEqual(started, ['slow', 'next']);
  releases[1]!(); await manager.settled();
});

test('invalid batch is atomic and another owner cannot control tasks', async t => {
  let runs = 0; const { manager, store } = fixture({ run: async () => { runs++; return { text: 'ok' }; } });
  t.after(() => manager.shutdown());
  assert.throws(() => manager.submit(scope, 'bad', [input(), { ...input(), model: 'missing' }], policy));
  assert.equal(store.list().length, 0); assert.equal(runs, 0);
  const [task] = manager.submit(scope, 'good', [input()], policy);
  assert.throws(() => manager.cancel({ ...scope, projectId: 'foreign' }, task!.id), /not_found/);
  await manager.wait(scope, [task!.id]);
});

test('cancellation retains physical capacity until underlying worker actually settles', async t => {
  let release!: () => void; let runs = 0;
  const blocker = new Promise<void>(resolve => { release = resolve; });
  const { manager } = fixture({ run: async () => { if (++runs === 1) await blocker; return { text: 'late' }; } }, { concurrent: 1 });
  t.after(() => { release(); manager.shutdown(); });
  const [first, second] = manager.submit(scope, 'batch', [input(), input()], policy);
  await tick();
  manager.cancel(scope, first!.id);
  assert.equal(manager.require(scope, second!.id).state, 'queued'); assert.equal(runs, 1);
  release(); await manager.wait(scope, [second!.id]);
  assert.equal(manager.require(scope, first!.id).state, 'cancelled'); assert.equal(runs, 2);
});

test('run cancellation never starts queued siblings while draining', async () => {
  let runs = 0; let release!: () => void;
  const { manager } = fixture({ run: async () => { runs++; await new Promise<void>(resolve => { release = resolve; }); return { text: 'late' }; } }, { concurrent: 1 });
  manager.submit(scope, 'batch', [input(), input(), input()], policy);
  await tick();
  manager.cancelRun(scope); release(); await manager.settled();
  assert.equal(runs, 1); assert.ok(manager.list(scope).every(task => task.state === 'cancelled'));
});

test('restart preserves terminal facts and interrupts unfinished records without model calls', async () => {
  let runs = 0; const store = new MemoryTaskStore(); let release!: () => void;
  const old = fixture({ run: async () => { runs++; await new Promise<void>(resolve => { release = resolve; }); return { text: 'late' }; } }, {}, store).manager;
  old.submit(scope, 'call', [input()], policy);
  await tick();
  const restarted = fixture({ run: async () => { runs++; return { text: 'wrong' }; } }, {}, store).manager;
  assert.equal(runs, 1); assert.equal(restarted.list(scope)[0]!.state, 'interrupted');
  release(); await old.settled(); restarted.shutdown(); old.shutdown();
  assert.equal(restarted.list(scope)[0]!.state, 'interrupted');
});

test('steer before session readiness is retained; cancelled waits do not consume results', async t => {
  let start!: () => void; let finish!: () => void; const steers: string[] = [];
  const starting = new Promise<void>(resolve => { start = resolve; }); const ending = new Promise<void>(resolve => { finish = resolve; });
  const { manager } = fixture({ run: async (_task, _signal, _emit, ready) => { await starting; ready({ steer: message => { steers.push(message); } }); await ending; return { text: 'done' }; } });
  t.after(() => { start(); finish(); manager.shutdown(); });
  const [task] = manager.submit(scope, 'call', [input()], policy);
  manager.steer(scope, task!.id, 'preserve the entrance'); start(); await tick();
  assert.deepEqual(steers, ['preserve the entrance']);
  const abort = new AbortController(); const waiting = manager.wait(scope, [task!.id], 'all', 1000, abort.signal); abort.abort(new Error('wait stopped'));
  await assert.rejects(waiting, /wait stopped/); finish();
  assert.equal((await manager.wait(scope, [task!.id]))[0]!.result!.text, 'done');
});

test('advisory work does not block completion and required candidates need explicit validation', async t => {
  const { manager } = fixture({ run: async () => ({ text: 'candidate' }) }); t.after(() => manager.shutdown());
  const [required] = manager.submit(scope, 'call', [{ ...input(), dependency: 'required' }], policy);
  await manager.wait(scope, [required!.id]); assert.throws(() => manager.completeRun(scope), /required_pending/);
  const task = manager.require(scope, required!.id);
  assert.throws(() => manager.decide(scope, task.id, 'accepted', task.revision, () => { throw Error('stale baseline'); }), /stale baseline/);
  manager.decide(scope, task.id, 'accepted', task.revision, () => {}); manager.completeRun(scope);
  assert.equal(manager.blockers(scope).length, 0);
});

test('an outer receipt transaction rollback cannot launch an unrecorded model task', async t => {
  let started = 0; const { manager, store } = fixture({ run: async () => { started++; return { text: 'must not run' }; } });
  t.after(() => manager.shutdown());
  assert.throws(() => store.transaction(() => { manager.submit(scope, 'rolled-back', [input()], policy); throw Error('receipt write failed'); }), /receipt write failed/);
  await tick(); assert.equal(started, 0); assert.equal(store.list().length, 0);
});

test('a failed running-state write closes admission without launching the reserved worker', async t => {
  const backing = new MemoryTaskStore(); let failTransaction = false; let runs = 0;
  const store: TaskStore = {
    transaction: work => { if (failTransaction) { failTransaction = false; throw new Error('store unavailable'); } return backing.transaction(work); },
    get: id => backing.get(id), list: () => backing.list(), listScope: scope => backing.listScope(scope), listLive: () => backing.listLive(), put: task => backing.put(task),
  };
  const manager = fixture({ run: async () => { runs++; return { text: 'must not run' }; } }, {}, store).manager;
  t.after(() => manager.shutdown());
  const [task] = manager.submit(scope, 'start-write-failure', [input()], policy);
  failTransaction = true;
  await tick(); await tick();
  assert.equal(runs, 0); assert.equal(manager.require(scope, task!.id).state, 'queued');
  assert.throws(() => manager.submit(scope, 'after-store-failure', [input()], policy), /worker_admission_closed/);
  await manager.settled();
});

test('a failed terminal-state write fences queued siblings and aborts further admission', async t => {
  const backing = new MemoryTaskStore(); let failTransaction = false; let runs = 0;
  const store: TaskStore = {
    transaction: work => { if (failTransaction) { failTransaction = false; throw new Error('store unavailable'); } return backing.transaction(work); },
    get: id => backing.get(id), list: () => backing.list(), listScope: scope => backing.listScope(scope), listLive: () => backing.listLive(), put: task => backing.put(task),
  };
  let release!: () => void; let started!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const firstStarted = new Promise<void>(resolve => { started = resolve; });
  const manager = fixture({ run: async () => { runs++; started(); await barrier; return { text: 'candidate' }; } }, { concurrent: 1 }, store).manager;
  t.after(() => manager.shutdown());
  const [first, second] = manager.submit(scope, 'terminal-write-failure', [input('one'), input('two')], policy);
  await firstStarted;
  const waiting = manager.wait(scope, [first!.id, second!.id], 'all', 30_000);
  failTransaction = true; release();
  await assert.rejects(waiting, /worker_store_unavailable/);
  await assert.rejects(manager.wait(scope, [first!.id], 'all', 30_000), /worker_store_unavailable/);
  await manager.settled(); await tick();
  assert.equal(runs, 1, 'a sibling cannot start after its predecessor result failed to persist');
  assert.equal(manager.require(scope, first!.id).state, 'running', 'the persisted state does not invent a terminal result');
  assert.equal(manager.require(scope, second!.id).state, 'queued');
  assert.throws(() => manager.submit(scope, 'after-terminal-failure', [input()], policy), /worker_admission_closed/);
});

test('legacy token limits never refuse admission and incomplete pricing remains unknown', async t => {
  let release!: () => void; const barrier = new Promise<void>(resolve => { release = resolve; });
  const { manager } = fixture({ run: async (task, _signal, emit) => {
    emit({ type: 'model-end', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: null } });
    emit({ type: 'model-end', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.01 } });
    await barrier; return { text: 'done' };
  } }, { runTokens: 100, reservationTokens: 100 } as Partial<OrchestratorLimits>);
  t.after(() => { release(); manager.shutdown(); });
  const [task] = manager.submit(scope, 'one', [input()], policy);
  const [second] = manager.submit(scope, 'two', [input()], policy);
  release(); await manager.wait(scope, [task!.id, second!.id]); assert.equal(manager.require(scope, task!.id).usage.cost, null);
  assert.equal(manager.usage(scope).cost, null); assert.equal(manager.usage(scope).priceIncomplete, true);
});

test('without configured deadlines a slow worker is never timed out and progress never bumps its revision', async t => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const seen: string[] = [];
  const store = new MemoryTaskStore();
  const manager = new AgentOrchestrator({ store, id: randomUUID, hash: value => createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    progress: (_task, live) => { seen.push(live.output); },
    runner: { run: async (_task, _signal, emit) => {
      emit({ type: 'model-start' }); emit({ type: 'progress', live: { thinking: 't', output: 'partial', activity: 'writing' } });
      await gate; return { text: 'done' };
    } } });
  t.after(() => { release(); manager.shutdown(); });
  assert.equal(manager.limits.taskTimeoutMs, undefined); assert.equal(manager.usagePolicy().taskTimeoutMs, null);
  const [task] = manager.submit(scope, 'no-deadline', [input('slow')], policy);
  await new Promise(resolve => setTimeout(resolve, 20));
  const running = manager.require(scope, task!.id);
  assert.equal(running.state, 'running'); assert.deepEqual(seen, ['partial']);
  const revision = running.revision;
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(manager.require(scope, task!.id).revision, revision);
  release(); const [done] = await manager.wait(scope, [task!.id], 'all', 1000);
  assert.equal(done!.state, 'succeeded');
});
