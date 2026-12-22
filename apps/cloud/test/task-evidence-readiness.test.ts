// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Tasks 7.1 (method, input evidence, readiness and result dependencies on the existing TaskProgress) and the
// Cloud plan layer of 7.3 (rework without duplicate stacking; only affected dependents become stale).
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertContract } from '@aimo/contracts';
import { TaskProgress } from '../src/task-progress.js';
import { Store, id, now } from '../src/store.js';
import type { RunRecord, ExecutionRecord } from '../src/records.js';

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'aimo-readiness-')), store = new Store(dir, true), progress = new TaskProgress(store, true);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const run = { projectId: 'project', run: { runId: id(), conversationId: id(), frozenInput: { intent: '生成立面并核验' }, phase: 'running', cancelSummary: { requested: false }, executionSummaries: [] } } as unknown as RunRecord;
  store.put('run', run.run.runId, run);
  const call = (args: unknown, key = id()) => progress.mutate(run, key, args);
  const plan = () => progress.messages(run.run.conversationId)[0]?.taskPlan ?? { steps: [] as never[], revision: 0 };
  const step = (index: number) => plan().steps[index]!;
  /** Readiness is derived when the plan is refreshed (every run save does this); ledger changes alone do not rewrite it. */
  const refresh = () => progress.refresh(run);
  const artifact = (version = 1, artifactId = 'site-model') => { store.put('artifact', `${artifactId}:${version}`, { artifactId, version, projectId: 'project', availability: 'available' }); return { artifactId, version }; };
  /** A response leaf completes once its answer is delivered; this is the existing message evidence path. */
  const deliver = (index: number) => { const messageId = id(); progress.associate(run.run.runId, 'message:' + messageId); progress.delivered({ messageId, runId: run.run.runId, role: 'assistant', text: '完成 #' + (index + 1), artifactRefs: [], createdAt: now() }); };
  return { store, progress, run, call, plan, step, artifact, deliver, refresh };
}
const error = (result: { isError?: boolean; details: { error?: string } }) => result.isError ? result.details.error ?? '' : '';

test('7.1 declared method and inputs are validated mechanically and projected with readiness', async t => {
  const f = setup(t), site = f.artifact();
  assert.match(error(await f.call({ action: 'create', subject: 'x', inputs: [{ artifactRef: { artifactId: 'unknown', version: 1 } }] })), /产物|不存在|project|本项目/);
  assert.match(error(await f.call({ action: 'create', subject: 'x', inputs: [{ artifactRef: site, step: 1 }] })), /只能给出/);
  assert.equal(f.plan().steps.length, 0, 'a refused declaration leaves no step behind');
  await f.call({ action: 'create', subject: '读取场地', method: '只读查询', inputs: [{ artifactRef: site, note: '场地模型 v1' }] });
  await f.call({ action: 'create', subject: '生成立面', method: '参数程序', inputs: [{ step: 1 }] });
  assert.deepEqual(f.step(1).dependencies, [f.step(0).stepId], 'a step input is also a result dependency');
  assert.equal(f.step(0).method, '只读查询');
  assert.deepEqual(f.step(0).inputEvidence?.map(entry => [entry.kind, entry.readiness]), [['artifact', 'ready']]);
  assert.equal(f.step(0).readiness, 'ready');
  assert.equal(f.step(1).readiness, 'partial', 'its dependency is not verified yet');
  assert.match(error(await f.call({ action: 'update', id: 2, status: 'in_progress' })), /前置步骤/);
  // A newer version of an input makes it stale; the refusal gate only stops missing inputs.
  f.artifact(2); f.refresh();
  assert.equal(f.step(0).readiness, 'stale');
  for (const value of f.plan().steps) assertContract('TaskStep', value);
  const model = f.progress.stateForModel(f.run.run.runId) as { verifiedSteps: Array<{ id: number; readiness?: string; evidence?: unknown[] }> };
  assert.equal(model.verifiedSteps.find(value => value.id === 1)?.readiness, 'stale');
  assert.equal(model.verifiedSteps.find(value => value.id === 1)?.evidence?.length, 1);
});

test('7.1 missing input evidence refuses start and completion; replay returns the recorded result', async t => {
  const f = setup(t);
  const execution = { submit: { executionId: 'observation', runId: f.run.run.runId, projectId: 'project', target: { kind: 'router_local', deviceId: 'device' } }, snapshot: { executionId: 'observation', dispatchState: 'terminal', outcome: 'failed', resultCompleteness: 'complete' }, sent: true } as unknown as ExecutionRecord;
  f.store.put('execution', 'observation', execution);
  const key = id();
  const created = await f.call({ action: 'create', subject: '依据观测建模', inputs: [{ executionId: 'observation' }] }, key);
  assert.deepEqual(await f.call({ action: 'create', subject: '依据观测建模', inputs: [{ executionId: 'observation' }] }, key), created, 'the same call identity replays');
  assert.equal(f.plan().steps.length, 1);
  assert.equal(f.step(0).inputEvidence?.[0]?.readiness, 'missing');
  assert.match(error(await f.call({ action: 'update', id: 1, status: 'in_progress' })), /输入证据缺失/);
  // The same execution still running is partial: the leaf may start and wait for it.
  f.store.put('execution', 'observation', { ...execution, snapshot: { ...execution.snapshot, dispatchState: 'observed_running', outcome: 'unknown', resultCompleteness: 'pending' } });
  f.refresh();
  assert.equal(f.step(0).inputEvidence?.[0]?.readiness, 'partial');
  assert.equal(error(await f.call({ action: 'update', id: 1, status: 'in_progress' })), '');
  f.store.put('execution', 'observation', { ...execution, snapshot: { ...execution.snapshot, dispatchState: 'terminal', outcome: 'failed', resultCompleteness: 'complete' } });
  assert.match(error(await f.call({ action: 'update', id: 1, status: 'completed' })), /输入证据缺失/);
  // Declaring the evidence away needs an explicit reason, like every plan adjustment.
  assert.match(error(await f.call({ action: 'update', id: 1, inputs: [] })), /reason/);
});

test('7.3 (plan layer) a reworked result makes only dependents that consumed it stale, never stacks, and blocks new starts until verified', async t => {
  const f = setup(t);
  await f.call({ action: 'batch', steps: [
    { key: 'base', subject: '生成体量' },
    { key: 'facade', subject: '生成立面', blockedBy: ['base'], inputs: [{ step: 'base' }] },
    { key: 'site', subject: '整理场地' },
  ] });
  await f.call({ action: 'update', id: 1, status: 'in_progress' }); f.deliver(0);
  await f.call({ action: 'update', id: 1, status: 'completed' });
  assert.equal(f.step(0).status, 'completed');
  await f.call({ action: 'update', id: 2, status: 'in_progress' });
  await f.call({ action: 'create', subject: '返工体量', supersedes: 1, reason: '限高调整' });
  assert.match(error(await f.call({ action: 'create', subject: '再次返工', supersedes: 1, reason: '重复' })), /已有返工步骤/, 'no duplicate stacking on one result');
  assert.equal(f.plan().steps.length, 4);
  assert.equal(f.step(1).readiness, 'stale', 'the facade consumed the superseded result');
  assert.equal(f.step(2).readiness, undefined, 'the unrelated site leaf keeps its state');
  assert.equal(f.step(0).status, 'completed', 'the original result stays verified history');
  assert.match(error(await f.call({ action: 'update', id: 2, status: 'completed' })), /已被返工取代/);
  // Pause the stale leaf, verify the rework, then restart on the new result.
  await f.call({ action: 'update', id: 2, status: 'pending', reason: '等待返工' });
  await f.call({ action: 'update', id: 4, status: 'in_progress' }); f.deliver(3);
  await f.call({ action: 'update', id: 4, status: 'completed' });
  assert.equal(f.step(3).status, 'completed');
  assert.equal(error(await f.call({ action: 'update', id: 2, status: 'in_progress' })), '');
  assert.equal(f.step(1).readiness, 'ready', 'restarted on the verified rework');
  const reworkOfRework = await f.call({ action: 'create', subject: '再返工体量', supersedes: 4, reason: '返工的返工' });
  assert.equal(error(reworkOfRework), '', 'a rework can itself be reworked');
});
