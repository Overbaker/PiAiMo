// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { BarrierPlan, InputRequest, Project } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { fixture } from './durable-conversations-fixture.js';

const state = (f: Awaited<ReturnType<typeof fixture>>) => JSON.stringify({
  records: f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all(),
  conversations: f.service.store.db.prepare('SELECT * FROM durable_conversations ORDER BY conversation_id').all(),
  projects: f.service.store.db.prepare('SELECT * FROM durable_project_settings ORDER BY project_id').all(),
  barriers: f.service.store.db.prepare('SELECT * FROM durable_cutover ORDER BY project_id').all(),
});
const eventually = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 200; attempt++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.fail('Legacy run did not reach its input wait');
};

for (const role of ['owner', 'admin', undefined, 'editor', 'foreign'] as const) {
  test(`runtime cutover and rollback authorize ${role ?? 'historical role-less grant'}`, async () => {
    const f = await fixture();
    try {
      if (f.actor.kind !== 'user') throw Error('User fixture required');
      if (role !== 'foreign') f.service.store.put('membership', f.actor.principalId + ':' + f.project.projectId, { projectId: f.project.projectId, principalId: f.actor.principalId, ...(role ? { role } : {}) });
      const actor = role === 'foreign' ? f.foreign : f.actor;
      const allowed = role !== 'editor' && role !== 'foreign';
      for (const [path, body] of [['runtime-cutover', { dryRun: true }], ['runtime-cutover', {}], ['runtime-rollback', {}]] as const) {
        const before = state(f);
        const response = await f.request(`/projects/${f.project.projectId}/${path}`, 'POST', body, actor);
        assert.equal(response.status, allowed ? 200 : 403, await response.text());
        if (!allowed || ('dryRun' in body && body.dryRun === true)) assert.equal(state(f), before);
      }
      const view = await (await f.request(`/projects/${f.project.projectId}`)).json() as Project;
      assert.equal(view.canManageRuntime, role === 'foreign' || allowed);
    } finally { await f.close(); }
  });
}

test('HTTP cutover previews, drains legacy model work and questions, preserves admitted host effects, freezes and reruns idempotently, then rolls back', async () => {
  const f = await fixture();
  let aborts = 0;
  try {
    f.service.pi.open = async options => ({
      async prompt() { await options.callbacks.requestInput([{ questionId: 'target', kind: 'text', prompt: 'Which file?', required: true }]); },
      async abort() { aborts++; }, dispose() {},
    });
    const old = f.legacy({ title: 'Legacy', runtime: 'legacy-0.85' });
    const receipt = f.service.submit(f.actor, old.conversationId, { clientRequestId: 'legacy-cutover', intent: 'Legacy design question', boardId: f.project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    await eventually(() => f.service.store.require<RunRecord>('run', receipt.runId).run.phase === 'waiting_input');
    const question: InputRequest = { inputRequestId: 'deferred', runId: receipt.runId, inputRevision: 0,
      questions: [{ questionId: 'note', kind: 'text', prompt: 'Any preferences?', required: false }], createdAt: new Date().toISOString(), status: 'open', blocking: false };
    f.service.store.put('deferred_input_request', receipt.runId + ':deferred', question);
    const execution = { submit: { executionId: 'admitted-effect', conversationId: old.conversationId, runId: receipt.runId, target: { kind: 'router_local', deviceId: 'device' } }, snapshot: { executionId: 'admitted-effect', revision: 0, dispatchState: 'observed_running', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] }, cancelRequested: false };
    f.service.store.put('execution', 'admitted-effect', execution);
    const before = state(f);
    const dryResponse = await f.request(`/projects/${f.project.projectId}/runtime-cutover`, 'POST', { dryRun: true });
    assert.equal(dryResponse.status, 200);
    const dry = await dryResponse.json() as BarrierPlan;
    assert.equal(dry.dryRun, true); assert.deepEqual(dry.conversationIds, [old.conversationId]); assert.deepEqual(dry.runIds, [receipt.runId]);
    assert.equal(state(f), before); assert.equal(aborts, 0);
    const response = await f.request(`/projects/${f.project.projectId}/runtime-cutover`, 'POST', {});
    assert.equal(response.status, 200);
    const plan = await response.json() as BarrierPlan;
    assert.equal(plan.status, 'complete'); assert.equal(plan.dryRun, false); assert.equal(aborts, 1);
    assert.equal(f.service.store.require<RunRecord>('run', receipt.runId).run.inputRequest?.status, 'frozen');
    assert.equal(f.service.store.require<InputRequest>('deferred_input_request', receipt.runId + ':deferred').status, 'frozen');
    assert.deepEqual(f.service.store.require<ExecutionRecord>('execution', 'admitted-effect'), execution);
    assert.equal(f.http.durable.metadata.read(old.conversationId).frozen, true);
    assert.equal(f.http.durable.settings.read(f.project.projectId).defaultRuntime, 'durable-1');
    const after = state(f);
    const rerun = await f.request(`/projects/${f.project.projectId}/runtime-cutover`, 'POST', {});
    assert.deepEqual(await rerun.json(), plan); assert.equal(state(f), after); assert.equal(aborts, 1);
    const durable = await f.http.durable.create(f.actor, f.project.projectId, { title: 'New default' });
    assert.equal(durable.runtime, 'durable-1');
    const rollback = await f.request(`/projects/${f.project.projectId}/runtime-rollback`, 'POST', {});
    assert.equal(rollback.status, 200); assert.equal((await rollback.json() as Project).defaultRuntime, 'durable-1');
    assert.equal(f.http.durable.metadata.read(old.conversationId).frozen, true);
    assert.equal(f.http.durable.metadata.read(durable.conversationId).frozen, false);
    const rolledBack = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Rolled back' });
    assert.equal(rolledBack.runtime, 'durable-1');
    const again = await f.request(`/projects/${f.project.projectId}/runtime-rollback`, 'POST', {});
    assert.equal(again.status, 200);
    const secondCutover = await f.request(`/projects/${f.project.projectId}/runtime-cutover`, 'POST', {});
    assert.equal(secondCutover.status, 200);
    const secondPlan = await secondCutover.json() as BarrierPlan;
    assert.notEqual(secondPlan.barrierId, plan.barrierId);
    assert.deepEqual(new Set(secondPlan.conversationIds), new Set([durable.conversationId, rolledBack.conversationId]));
    assert.equal(f.http.durable.metadata.read(rolledBack.conversationId).frozen, true);
  } finally { await f.close(); }
});

for (const operation of ['runtime-cutover', 'runtime-rollback']) test(`${operation} enforces origin, CSRF and strict request bodies`, async () => {
  const f = await fixture();
  try {
    if (f.actor.kind !== 'user') throw Error('User fixture required');
    const address = f.http.server.address(); assert.ok(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}/api/v1/projects/${f.project.projectId}/${operation}`;
    const headers = { Cookie: 'aimo_session=' + f.actor.sessionId, 'X-CSRF-Token': f.actor.csrfToken, 'Content-Type': 'application/json' };
    const before = state(f);
    const modifications: Record<string, string>[] = [{ 'X-CSRF-Token': '' }, { Origin: 'https://foreign.invalid' }];
    for (const modified of modifications) {
      const response = await fetch(url, { method: 'POST', headers: { ...headers, ...modified }, body: '{}' });
      assert.equal(response.status, 403); assert.equal(state(f), before);
    }
    const invalid = await fetch(url, { method: 'POST', headers, body: '{"principalId":"forged"}' });
    assert.equal(invalid.status, 400); assert.equal(state(f), before);
  } finally { await f.close(); }
});

test('HTTP rollback and duplicate live cutover refuse a barrier still draining', async () => {
  const f = await fixture();
  let release!: () => void, draining = false;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  try {
    const old = f.legacy({ title: 'Draining', runtime: 'legacy-0.85' });
    f.service.store.put('run', 'draining-run', { projectId: f.project.projectId, run: { runId: 'draining-run', conversationId: old.conversationId, phase: 'running' } });
    f.ports.cutover!.abortLegacyRun = async () => { draining = true; await waiting; };
    const cutover = f.request(`/projects/${f.project.projectId}/runtime-cutover`, 'POST', {});
    await eventually(() => draining);
    const before = state(f);
    for (const operation of ['runtime-rollback', 'runtime-cutover']) {
      const response = await f.request(`/projects/${f.project.projectId}/${operation}`, 'POST', {});
      assert.equal(response.status, 409); assert.equal((await response.json()).code, 'cutover_busy'); assert.equal(state(f), before);
    }
    release(); assert.equal((await cutover).status, 200);
    assert.equal(f.http.durable.metadata.read(old.conversationId).frozen, true);
  } finally { release?.(); await f.close(); }
});
