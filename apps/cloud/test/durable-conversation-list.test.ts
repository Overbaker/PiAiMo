// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { CloudError } from '../src/store.js';
import { fixture } from './durable-conversations-fixture.js';

test('project conversation lists skip historical records without runtime metadata and preserve admitted conversations', async () => {
  const f = await fixture();
  try {
    const missing = f.service.createConversation(f.actor, f.project.projectId, { title: 'Unclassified history' });
    const legacy = f.legacy({ title: 'Previously backfilled history' });
    const created = await f.request('/projects/' + f.project.projectId + '/conversations', 'POST', { title: 'Durable admission' });
    assert.equal(created.status, 201); const durable = await created.json();
    const response = await f.request('/projects/' + f.project.projectId + '/conversations');
    assert.equal(response.status, 200);
    const { conversations } = await response.json();
    assert.deepEqual(conversations.map((c: { conversationId: string; runtime: string }) => [c.conversationId, c.runtime]).sort(),
      [[legacy.conversationId, 'legacy-0.85'], [durable.conversationId, 'durable-1']].sort());
    assert.throws(() => f.http.durable.metadata.read(missing.conversationId), (error: unknown) => error instanceof CloudError && error.error.code === 'conversation_not_found');
    assert.equal((await f.request('/conversations/' + missing.conversationId)).status, 404);
    assert.equal((await f.request('/projects/' + f.project.projectId + '/conversations', 'GET', undefined, f.foreign)).status, 403);
  } finally { await f.close(); }
});

test('conversation lists do not hide storage faults as missing metadata', async () => {
  const f = await fixture();
  try {
    f.legacy({ title: 'History' });
    f.http.durable.metadata.read = () => { throw new Error('storage fault'); };
    assert.equal((await f.request('/projects/' + f.project.projectId + '/conversations')).status, 500);
  } finally { await f.close(); }
});
