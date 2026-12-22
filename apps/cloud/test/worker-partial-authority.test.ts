// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TaskRecord, TaskScope, WorkerModelPolicy } from '@aimo/agent-orchestrator';
import type { ArtifactRef } from '@aimo/contracts';
import { Artifacts } from '../src/artifacts.js';
import { Auth, credentialHash } from '../src/auth.js';
import { CloudSubagents } from '../src/subagents/bridge.js';
import { runWorkerTasks, workerPolicyDiagnostics } from '../src/subagents/policy-projection.js';
import { digest, id, Store } from '../src/store.js';
import { ManagedPiFactory, serviceAt } from './support/round2.js';

// Review 6.1: saving partial evidence grants no execution or acceptance authority (H-F2), the parent's notice keeps
// `partial` (M-F3), a restart keeps a stopped task's saved candidates visible (M-F4), and the run index exists
// even when this process never constructs the worker service (LB-1).
const model = { provider: 'review', id: 'fast' };
const policy: WorkerModelPolicy = { allowed: [model], serviceFastModel: model, revision: 'r1' };
const task = (scope: TaskScope, state: TaskRecord['state'], extra: Partial<TaskRecord> = {}): TaskRecord => ({
  id: id(), batchId: id(), submissionKey: 'd', payloadHash: digest({ x: id() }), scope,
  input: { instruction: 'x', inputRefs: [] }, requestedModel: model, resolvedModel: model, modelPolicyRevision: 'r1',
  modelVerification: 'unverified', state, revision: 2, acceptance: 'pending', queuedAt: 1, startedAt: 2,
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: null }, priceIncomplete: true, steering: [], ...extra });
const ref = (): ArtifactRef => ({ artifactId: id(), version: 1 });

function fixture(t: import('node:test').TestContext, seed: (store: Store, scope: TaskScope) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'aimo-worker-partial-')); const store = new Store(dir, true);
  const scope: TaskScope = { principalId: 'p', projectId: 'proj', conversationId: id(), runId: id() };
  store.transaction(() => seed(store, scope));
  const auth = new Auth(store, [{ principalId: 'p', accountName: 'p', displayName: 'p', credentialHash: credentialHash('t') }]);
  const artifacts = new Artifacts(store, auth, 'http://127.0.0.1:1', () => {});
  const workers = new CloudSubagents({ store, artifacts, candidates: artifacts, configuration: { policy }, authorize: () => {}, publish: () => {} });
  t.after(() => { workers.manager.shutdown(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { store, scope, workers };
}
const compiled = { validation: 'compiled', diagnostics: [], references: {}, hostVersion: 'x' };

test('M-F3: the notice of a stopped task keeps `partial` and never announces its candidate as ready', t => {
  const partialRef = ref(), doneRef = ref(); let cancelled!: TaskRecord, succeeded!: TaskRecord;
  const f = fixture(t, (store, scope) => {
    cancelled = task(scope, 'cancelled', { finishedAt: 3, failureCode: 'worker_aborted', result: { text: 'half', partial: true, artifactRefs: [partialRef], failureCode: 'worker_aborted' } });
    succeeded = task(scope, 'succeeded', { finishedAt: 3, result: { text: 'done', artifactRefs: [doneRef] } });
    for (const [value, candidate] of [[cancelled, partialRef], [succeeded, doneRef]] as const) {
      store.put('worker_task', value.id, value); store.put('worker_candidates', value.id, [candidate]);
      store.put('worker_candidate_call', value.id + ':c1', { payloadHash: 'h', artifactRef: candidate, validation: compiled });
      store.put('worker_inbox', value.id, { taskId: value.id, revision: value.revision });
    }
  });
  const notice = (taskId: string) => JSON.parse(f.workers.inbox(f.scope.runId).find(item => item.id.startsWith(taskId + ':'))!.content);
  const stopped = notice(cancelled.id);
  assert.equal(stopped.result.partial, true, 'partial survives the notice rebuild');
  assert.equal(stopped.candidateReady, false, 'a compiled candidate of a cancelled task is not ready');
  assert.match(stopped.candidateNotice, /partial|部分/);
  const done = notice(succeeded.id);
  assert.equal(done.result.partial, undefined);
  assert.equal(done.candidateReady, true);
});

test('M-F4: after a restart, an interrupted task still lists the candidates it saved, as partial', t => {
  const saved = ref(); let running!: TaskRecord;
  const f = fixture(t, (store, scope) => {
    running = task(scope, 'running');
    store.put('worker_task', running.id, running); store.put('worker_candidates', running.id, [saved]);
  });
  const restarted = f.workers.snapshot(f.scope.runId).find(value => value.taskId === running.id)!;
  assert.equal(restarted.state, 'interrupted');
  assert.equal(restarted.result?.partial, true);
  assert.deepEqual(restarted.result?.artifactRefs, [saved]);
  const notice = JSON.parse(f.workers.inbox(f.scope.runId).find(item => item.id.startsWith(running.id + ':'))!.content);
  assert.deepEqual(notice.result.artifactRefs, [saved]);
  assert.equal(notice.result.partial, true);
});

test('H-F2: only a succeeded, unrejected, complete task authorizes its candidate for execution; every candidate stays readable', t => {
  const refs: Record<string, ArtifactRef> = {}; const tasks: Record<string, TaskRecord> = {};
  const f = fixture(t, (store, scope) => {
    const cases: [string, TaskRecord['state'], Partial<TaskRecord>][] = [
      ['succeeded', 'succeeded', {}], ['accepted', 'succeeded', { acceptance: 'accepted' }],
      ['rejected', 'succeeded', { acceptance: 'rejected' }], ['superseded', 'succeeded', { acceptance: 'superseded' }],
      ['partialSucceeded', 'succeeded', { result: { text: 'half', partial: true } }],
      ['cancelled', 'cancelled', {}], ['timed_out', 'timed_out', {}], ['failed', 'failed', {}], ['interrupted', 'interrupted', {}],
    ];
    for (const [name, state, extra] of cases) {
      const value = task(scope, state, { finishedAt: 3, ...extra }); refs[name] = ref(); tasks[name] = value;
      store.put('worker_task', value.id, value); store.put('worker_candidates', value.id, [refs[name]!]);
    }
    const running = task(scope, 'running'); refs.running = ref(); tasks.running = running;
    store.put('worker_task', running.id, running); store.put('worker_candidates', running.id, [refs.running]);
  });
  const executable = Object.fromEntries(Object.entries(refs).map(([name, value]) => [name, f.workers.authorizesCandidate(f.scope.runId, value)]));
  assert.deepEqual(executable, { succeeded: true, accepted: true, rejected: false, superseded: false, partialSucceeded: false,
    cancelled: false, timed_out: false, failed: false, interrupted: false, running: false });
  for (const [name, value] of Object.entries(refs)) assert.equal(f.workers.readsCandidate(f.scope.runId, value), true, name + ' stays readable');
  assert.equal(f.workers.readsCandidate(f.scope.runId, ref()), false, 'an unknown ref is not a candidate');
});

test('H-F2: a worker may execute its own and its package\'s saved candidates while it runs', t => {
  const own = ref(), sibling = ref(), stranger = ref(); let runner!: TaskRecord;
  const f = fixture(t, (store, scope) => {
    runner = task(scope, 'running'); const stopped = task(scope, 'failed', { finishedAt: 3 }); const other = task(scope, 'cancelled', { finishedAt: 3 });
    for (const [value, candidate] of [[runner, own], [stopped, sibling], [other, stranger]] as const) { store.put('worker_task', value.id, value); store.put('worker_candidates', value.id, [candidate]); }
    for (const [value, workPackageId] of [[stopped, 'pkg-a'], [runner, 'pkg-a'], [other, 'pkg-b']] as const) store.put('worker_task_package', value.id, { runId: scope.runId, taskId: value.id, workPackageId });
  });
  // The fixture's orchestrator marked every non-terminal record interrupted at construction; put the runner back.
  f.store.put('worker_task', runner.id, { ...f.store.get<TaskRecord>('worker_task', runner.id)!, state: 'running' });
  assert.equal(f.workers.authorizesCandidate(f.scope.runId, own, runner.id), true);
  assert.equal(f.workers.authorizesCandidate(f.scope.runId, sibling, runner.id), true, 'the package baseline a successor continues from');
  assert.equal(f.workers.authorizesCandidate(f.scope.runId, stranger, runner.id), false, 'another package\'s stopped candidate');
  assert.equal(f.workers.authorizesCandidate(f.scope.runId, own), false, 'the parent cannot execute a running worker\'s candidate');
});

test('LB-1: worker run indexes exist even when this process runs without the worker service', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-worker-index-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const first = serviceAt(directory, new ManagedPiFactory(), true);
  const record = { id: 't1', scope: { principalId: 'p', projectId: 'pr', conversationId: 'c', runId: 'r1' }, state: 'succeeded', acceptance: 'accepted' };
  // What a release before the run index left behind: the record and its candidate, no index rows.
  first.store.transaction(() => { first.store.put('worker_task', record.id, record); first.store.put('worker_candidates', record.id, [ref()]); });
  assert.deepEqual(runWorkerTasks(first.store, 'r1'), [], 'precondition: the index is missing');
  await first.close();
  const restarted = serviceAt(directory, new ManagedPiFactory());
  try {
    assert.equal(restarted.workers, undefined, 'workers are disabled in this process');
    assert.deepEqual(runWorkerTasks(restarted.store, 'r1').map(value => value.id), ['t1']);
    assert.deepEqual(workerPolicyDiagnostics(restarted.store, 'r1').requestEvidence.map(value => value.taskId), ['t1']);
  } finally { await restarted.close(); }
});
