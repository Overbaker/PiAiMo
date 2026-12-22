// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { routeRegistry, assertContract } from '@aimo/contracts';
import { fixture } from './durable-conversations-fixture.js';

test('workers task graph endpoint requires conversation authorization and rechecks it after projection', async () => {
  const f = await fixture();
  try {
    const route = routeRegistry.find(route => route.operationId === 'getConversationWorkerTasks')!;
    assert.equal(route.path, '/api/v1/conversations/{id}/worker-tasks');
    assert.equal(route.auth, 'session'); assert.equal(route.responseSchema, 'DurableWorkerTaskView');
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Workers' });
    let reads = 0, authorizations = 0;
    const authorize = f.http.durable.authorize.bind(f.http.durable);
    f.http.durable.authorize = (...args) => { authorizations++; return authorize(...args); };
    f.ports.workers = { async read() { reads++; return { tasks: [], results: {} }; }, async stop() { return { tasks: [], results: {} }; } };
    const ok = await f.request(`/conversations/${conversation.conversationId}/worker-tasks`);
    assert.equal(ok.status, 200); assert.deepEqual(assertContract('DurableWorkerTaskView', await ok.json()), { tasks: [], results: {} });
    assert.equal(authorizations, 1, 'the shared route authorization supplies context without a duplicate authorize call');
    const denied = await f.request(`/conversations/${conversation.conversationId}/worker-tasks`, 'GET', undefined, f.foreign);
    assert.equal(denied.status, 403); assert.equal(reads, 1);
    f.ports.workers.read = async () => ({ tasks: [{ id: 42, kind: 'aimo.worker_supervisor', abortRequested: false, state: { status: 'running', phase: 'create' } }], results: { '41': { state: 'completed' } } }) as never;
    const projected = await f.request(`/conversations/${conversation.conversationId}/worker-tasks`);
    assert.equal(projected.status, 200);
    assert.deepEqual(assertContract('DurableWorkerTaskView', await projected.json()), { tasks: [{ id: 42, kind: 'aimo.worker_supervisor', abortRequested: false, state: { status: 'running', phase: 'create' } }], results: { '41': { state: 'completed' } } });
    f.ports.workers.read = async () => { f.service.store.delete('membership', 'owner:' + f.project.projectId); return { tasks: [], results: {} }; };
    assert.equal((await f.request(`/conversations/${conversation.conversationId}/worker-tasks`)).status, 403);
  } finally { await f.close(); }
});
