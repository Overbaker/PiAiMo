// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './durable-conversations-fixture.js';

for (const [method, suffix, body] of [
  ['GET', '/advisory-reviews', undefined],
  ['POST', '/advisory-reviews/waive', { waive: [{ obligationId: 'appearance', reason: 'client accepted as is' }] }],
] as const) test(`advisory ${method} authenticates the conversation and forwards only user waivers`, async () => {
  const f = await fixture();
  try {
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Reviews' });
    const calls: unknown[] = [];
    f.ports.advisory = async (context, id, waivers) => {
      calls.push({ context, id, waivers });
      return { planRevision: 0, obligations: [{ obligationId: 'appearance', required: true, state: waivers ? 'waived' : 'unknown', reason: waivers?.[0]?.reason ?? null }] };
    };
    const path = '/conversations/' + conversation.conversationId + suffix;
    assert.equal((await f.request(path, method, body, f.foreign)).status, 403);
    assert.deepEqual(calls, []);
    const response = await f.request(path, method, body);
    assert.equal(response.status, 200);
    assert.equal(calls.length, 1);
    assert.equal((calls[0] as { context: { principalId: string } }).context.principalId, 'owner');
    const result = await response.json();
    assert.equal(result.obligations[0].state, method === 'POST' ? 'waived' : 'unknown');
  } finally { await f.close(); }
});

test('advisory waiver cannot mutate after a freeze while reading its body', async () => {
  const f = await fixture();
  try {
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Reviews' });
    let calls = 0;
    f.ports.advisory = async () => { calls++; return { planRevision: 0, obligations: [] }; };
    const reader = f.http as unknown as { body(request: unknown): Promise<unknown> };
    const read = reader.body.bind(f.http);
    reader.body = async request => { const body = await read(request); f.http.durable.metadata.freeze(conversation.conversationId); return body; };
    const response = await f.request('/conversations/' + conversation.conversationId + '/advisory-reviews/waive', 'POST', { waive: [{ obligationId: 'appearance', reason: 'accepted' }] });
    assert.equal(response.status, 409); assert.equal(calls, 0);
  } finally { await f.close(); }
});
