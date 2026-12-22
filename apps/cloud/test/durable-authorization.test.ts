// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { fixture } from './durable-conversations-fixture.js';

const operations = [
  ['GET', ''], ['GET', '/artifacts/private-artifact?version=1'], ['GET', '/events?after=0'], ['POST', '/runs'], ['PUT', '/extensions'], ['POST', '/snapshot/refresh'],
  ['POST', '/abort'], ['POST', '/fork'], ['POST', '/reset'], ['POST', '/handoff'], ['PUT', '/working-set'],
] as const;

test('P32: foreign and revoked actors cannot operate on Durable conversations; missing and foreign IDs have the same denial', async () => {
  const f = await fixture();
  try {
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Private', runtime: 'durable-1' });
    const before = [...f.calls];
    await fc.assert(fc.asyncProperty(fc.constantFrom(...operations), fc.boolean(), async ([method, suffix], missing) => {
      const response = await f.request('/conversations/' + (missing ? 'foreign-missing' : conversation.conversationId) + suffix, method,
        method === 'GET' ? undefined : {}, f.foreign);
      assert.equal(response.status, 403);
      assert.equal((await response.json()).code, 'conversation_forbidden');
      assert.deepEqual(f.calls, before);
    }), { seed: 3232, numRuns: 60 });
    const create = await f.request('/projects/' + f.project.projectId + '/conversations', 'POST', { title: 'Foreign', runtime: 'durable-1' }, f.foreign);
    assert.equal(create.status, 403);
    f.service.auth.logout(f.actor);
    for (const [method, suffix] of operations) {
      assert.equal((await f.request('/conversations/' + conversation.conversationId + suffix, method, method === 'GET' ? undefined : {})).status, 401);
    }
    assert.deepEqual(f.calls, before);
  } finally { await f.close(); }
});

test('P32: run and execution identifiers never authorize a conversation operation', async () => {
  const f = await fixture();
  try {
    const c = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Private', runtime: 'durable-1' });
    f.service.store.put('run', 'run-private', { projectId: f.project.projectId, run: { runId: 'run-private', conversationId: c.conversationId } });
    f.service.store.put('execution', 'execution-private', { submit: { executionId: 'execution-private', conversationId: c.conversationId, projectId: f.project.projectId } });
    const before = [...f.calls];
    for (const path of ['/runs/run-private', '/runs/unknown', '/executions/execution-private', '/executions/unknown']) {
      assert.equal((await f.request(path, 'GET', undefined, f.foreign)).status, 403);
    }
    for (const path of ['/runs/run-private/cancel', '/runs/run-private/inputs', '/runs/run-private/resume', '/executions/execution-private/cancel']) {
      const response = await f.request(path, 'POST', {}, f.foreign);
      assert.equal(response.status, 403, path);
    }
    assert.deepEqual(f.calls, before);
  } finally { await f.close(); }
});

test('P32: re-admission checks authorization after snapshot building and refuses revocation before composition', async () => {
  const f = await fixture();
  try {
    let before = '';
    f.setBuildHook(() => {
      f.service.store.delete('membership', 'owner:' + f.project.projectId);
      before = JSON.stringify(f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all());
    });
    await assert.rejects(f.http.durable.create(f.actor, f.project.projectId, { title: 'Revoked', runtime: 'durable-1' }));
    assert.deepEqual(f.calls, ['build']);
    assert.equal(f.admissions.length, 0);
    assert.equal(JSON.stringify(f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all()), before);
    assert.equal(f.service.store.all('conversation').length, 1);
    f.http.durable.metadata.recoverPending();
    assert.equal(f.service.store.all('conversation').length, 0);
  } finally { await f.close(); }
});

test('P32: watching is re-authorized on every event and ends immediately after access revocation', async () => {
  const f = await fixture();
  try {
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Private', runtime: 'durable-1' });
    const response = await f.request('/conversations/' + conversation.conversationId + '/events?after=0');
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    f.service.store.delete('membership', 'owner:' + f.project.projectId);
    f.service.store.append(conversation.conversationId, 'conversation.runtime', { conversationId: conversation.conversationId, runtime: 'durable-1', frozen: false });
    const end = await reader.read();
    assert.equal(end.done, true);
    assert.equal(end.value, undefined);
    assert.equal(f.calls.includes('start'), false);
  } finally { await f.close(); }
});

test('P32: a guessed session identifier cannot be combined with another principal', async () => {
  const f = await fixture();
  try {
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Private', runtime: 'durable-1' });
    assert.equal(f.actor.kind, 'user');
    assert.equal(f.foreign.kind, 'user');
    if (f.actor.kind !== 'user' || f.foreign.kind !== 'user') throw new Error('Expected users');
    const forged = { ...f.actor, sessionId: f.foreign.sessionId };
    await assert.rejects(f.http.durable.read(forged, conversation.conversationId), /principal/);
    assert.throws(() => f.http.durable.authorization.project(forged, f.project.projectId), /principal/);
  } finally { await f.close(); }
});

test('P32: artifact reads require both conversation and artifact project authorization, including after revocation', async () => {
  const f = await fixture();
  try {
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Evidence', runtime: 'durable-1' });
    const artifact = { artifactId: 'evidence', version: 1, projectId: f.project.projectId, name: 'evidence.txt', origin: 'uploaded', mediaType: 'text/plain',
      kind: 'file', uploadedBy: 'owner', size: 1, contentHash: 'sha256:' + 'a'.repeat(64), availability: 'failed', previewRefs: [], parentRefs: [], createdAt: new Date(0).toISOString() };
    f.service.store.put('artifact', 'evidence:1', artifact);
    const path = '/conversations/' + conversation.conversationId + '/artifacts/evidence?version=1';
    assert.equal((await f.request(path)).status, 200);
    assert.equal((await f.request(path, 'GET', undefined, f.foreign)).status, 403);
    const otherProject = f.service.createProject(f.foreign, 'Foreign');
    f.service.store.put('artifact', 'foreign-evidence:1', { ...artifact, artifactId: 'foreign-evidence', projectId: otherProject.projectId });
    assert.equal((await f.request('/conversations/' + conversation.conversationId + '/artifacts/foreign-evidence?version=1')).status, 403);
    f.service.store.delete('membership', 'owner:' + f.project.projectId);
    assert.equal((await f.request(path)).status, 403);
  } finally { await f.close(); }
});
