// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { fixture } from './durable-conversations-fixture.js';

const mutations = [
  ['POST', '/runs'], ['PUT', '/extensions'], ['POST', '/snapshot/refresh'], ['POST', '/abort'], ['POST', '/fork'], ['POST', '/reset'],
  ['PUT', '/working-set'], ['POST', '/working-set/proposals'], ['POST', '/working-set/decisions'],
] as const;

function stored(f: Awaited<ReturnType<typeof fixture>>) {
  return JSON.stringify({ records: f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all(),
    events: f.service.store.db.prepare('SELECT * FROM events ORDER BY conversation_id,sequence').all() });
}

test('P33: every frozen mutation is refused without transcript writes, scheduling or host calls; viewing is passive', async () => {
  const f = await fixture();
  try {
    const old = f.legacy({ title: 'Old', runtime: 'legacy-0.85' });
    f.http.durable.metadata.freeze(old.conversationId);
    const baseline = stored(f);
    await fc.assert(fc.asyncProperty(fc.constantFrom(...mutations), async ([method, suffix]) => {
      const response = await f.request('/conversations/' + old.conversationId + suffix, method, {});
      assert.equal(response.status, 409, suffix);
      assert.equal((await response.json()).code, 'conversation_frozen');
      assert.equal(stored(f), baseline);
      assert.deepEqual(f.calls, []);
    }), { seed: 3333, numRuns: 50 });
    const view = await f.request('/conversations/' + old.conversationId);
    assert.equal(view.status, 200);
    assert.equal((await view.json()).frozen, true);
    assert.equal(stored(f), baseline);
    const listed = await (await f.request('/projects/' + f.project.projectId + '/conversations')).json();
    assert.equal(listed.conversations[0].runtime, 'legacy-0.85');
    assert.equal(listed.conversations[0].frozen, true);
    f.service.store.put('run', 'interrupted', { projectId: f.project.projectId, run: { runId: 'interrupted', conversationId: old.conversationId } });
    const interrupted = stored(f);
    for (const suffix of ['/cancel', '/inputs', '/resume', '/reconcile', '/close-tracking', '/close-transfer', '/target-recovery', '/task-actions/action', '/notices/execution/actions']) {
      assert.equal((await f.request('/runs/interrupted' + suffix, 'POST', {})).status, 409, suffix);
      assert.equal(stored(f), interrupted);
    }
    assert.throws(() => f.service.store.db.prepare("UPDATE durable_conversations SET runtime='durable-1' WHERE conversation_id=?").run(old.conversationId), /immutable/);
    assert.throws(() => f.service.store.db.prepare('UPDATE durable_conversations SET frozen=0 WHERE conversation_id=?').run(old.conversationId), /thawed/);
  } finally { await f.close(); }
});

test('P33: stored legacy defaults cannot select legacy and explicit legacy admission is rejected', async () => {
  const f = await fixture();
  try {
    const before = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Before' });
    assert.equal(before.runtime, 'durable-1');
    f.http.durable.settings.setRuntime(f.project.projectId, 'durable-1');
    const after = await f.http.durable.create(f.actor, f.project.projectId, { title: 'After' });
    assert.equal(after.runtime, 'durable-1');
    const explicit = await f.request('/projects/' + f.project.projectId + '/conversations', 'POST', { title: 'Unported feature', runtime: 'legacy-0.85' });
    assert.equal(explicit.status, 410);
    assert.equal((await explicit.json()).code, 'runtime_unsupported');
    f.http.durable.settings.setRuntime(f.project.projectId, 'legacy-0.85');
    assert.equal((await f.http.durable.read(f.actor, after.conversationId)).runtime, 'durable-1');
    assert.equal((await f.http.durable.read(f.actor, before.conversationId)).runtime, 'durable-1');
  } finally { await f.close(); }
});

test('fork and handoff re-admit with fresh authorization and snapshots, without importing executable state', async () => {
  const f = await fixture();
  try {
    const source = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Source', runtime: 'durable-1' });
    const fork = await f.request('/conversations/' + source.conversationId + '/fork', 'POST', { title: 'Fork' });
    assert.equal(fork.status, 201);
    const child = await fork.json();
    assert.notEqual(child.conversationId, source.conversationId);
    assert.notEqual(f.admissions[0]!.snapshot.document.snapshotId, f.admissions[1]!.snapshot.document.snapshotId);
    assert.equal(f.admissions[1]!.context.conversationId, child.conversationId);
    assert.equal(f.admissions[1]!.context.principalId, 'owner');
    assert.equal(f.admissions[1]!.fork!.durableId, f.http.durable.durableId(source.conversationId));
    assert.equal(f.admissions[1]!.handoff, undefined);
    f.http.durable.metadata.freeze(source.conversationId);
    const handoff = await f.request('/conversations/' + source.conversationId + '/handoff', 'POST', { title: 'Continue' });
    assert.equal(handoff.status, 201);
    assert.match(f.admissions[2]!.handoff!, /frozen-handoff/);
    assert.notEqual(f.admissions[1]!.snapshot.document.snapshotId, f.admissions[2]!.snapshot.document.snapshotId);
    assert.equal(f.calls.filter(call => call === 'start').length, 0);
    assert.equal((await f.http.durable.read(f.actor, source.conversationId)).frozen, true);
    const baseline = f.admissions.length;
    assert.equal((await f.request('/conversations/' + source.conversationId + '/handoff', 'POST', { title: 'Steal' }, f.foreign)).status, 403);
    assert.equal(f.admissions.length, baseline);
  } finally { await f.close(); }
});

test('P33: freezing while a request body is being read prevents its mutation', async () => {
  const f = await fixture();
  try {
    const c = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Race', runtime: 'durable-1' });
    f.http.server.once('request', () => f.http.durable.metadata.freeze(c.conversationId));
    const response = await f.request('/conversations/' + c.conversationId + '/reset', 'POST', {});
    assert.equal(response.status, 409);
    assert.equal(f.calls.includes('reset'), false);
  } finally { await f.close(); }
});
