// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './durable-conversations-fixture.js';

const routes = [
  ['durable-1', 'PUT', '/working-set', { expectedRevision: 0, routingMode: 'auto', entries: [] }],
  ['durable-1', 'POST', '/working-set/proposals', { expectedRevision: 0, routingMode: 'auto', entries: [], reason: 'scope' }],
  ['durable-1', 'POST', '/working-set/decisions', { proposalId: 'proposal', expectedRevision: 0, accept: true }],
  ['durable-1', 'POST', '/reset', {}],
  ['durable-1', 'PUT', '/extensions', { expectedRevision: 0, extensions: ['aimo-core'] }],
  ['durable-1', 'POST', '/snapshot/refresh', { reason: 'refresh' }],
] as const;

for (const [runtime, method, suffix, body] of routes) test(`freeze during ${runtime} ${suffix} body consumption prevents writes`, async () => {
  const f = await fixture();
  try {
    const c = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Race', runtime });
    const reader = f.http as unknown as { body(request: unknown): Promise<unknown> };
    const read = reader.body.bind(f.http);
    let baseline: unknown = f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all();
    reader.body = async request => {
      const parsed = await read(request);
      f.http.durable.metadata.freeze(c.conversationId);
      baseline = f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all();
      return parsed;
    };
    const beforeCalls = [...f.calls];
    const cursor = f.service.store.cursor(c.conversationId);
    const response = await f.request('/conversations/' + c.conversationId + suffix, method, body);
    const unsupported = suffix.startsWith('/working-set/');
    assert.equal(response.status, unsupported ? 410 : 409);
    assert.equal((await response.json()).code, unsupported ? 'runtime_unsupported' : 'conversation_frozen');
    assert.deepEqual(f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all(), baseline);
    assert.equal(f.service.store.cursor(c.conversationId), cursor); assert.deepEqual(f.calls, beforeCalls);
  } finally { await f.close(); }
});

test('authorization revoked during body consumption prevents a Durable reset', async () => {
  const f = await fixture();
  try {
    const c = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Race' });
    f.service.getWorkingSet(f.actor, c.conversationId);
    const reader = f.http as unknown as { body(request: unknown): Promise<unknown> };
    const read = reader.body.bind(f.http);
    const before = f.service.getWorkingSet(f.actor, c.conversationId);
    reader.body = async request => { const parsed = await read(request); f.service.auth.logout(f.actor); return parsed; };
    const response = await f.request('/conversations/' + c.conversationId + '/reset', 'POST', {});
    assert.equal(response.status, 401);
    assert.deepEqual(f.service.store.get('working_set', c.conversationId), before);
  } finally { await f.close(); }
});

test('a cutover freeze waits for an in-flight Durable mutation; later mutations are refused', async () => {
  const f = await fixture();
  try {
    const c = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Race', runtime: 'durable-1' });
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    f.ports.composition.reset = async () => { order.push('reset-start'); await gate; order.push('reset-end'); };
    const reset = f.request('/conversations/' + c.conversationId + '/reset', 'POST', {});
    while (!order.includes('reset-start')) await new Promise(resolve => setImmediate(resolve));
    const freeze = f.http.durable.exclusive(c.conversationId, async () => { order.push('freeze'); f.http.durable.metadata.freeze(c.conversationId); });
    release();
    assert.equal((await reset).status, 204);
    await freeze;
    assert.deepEqual(order, ['reset-start', 'reset-end', 'freeze']);
    const refused = await f.request('/conversations/' + c.conversationId + '/reset', 'POST', {});
    assert.equal(refused.status, 409); assert.equal((await refused.json()).code, 'conversation_frozen');
  } finally { await f.close(); }
});
