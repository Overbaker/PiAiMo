// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './durable-conversations-fixture.js';

test('Durable submit uses the runtime start port after admission, and explicit snapshot refresh uses its own port', async () => {
  const f = await fixture();
  try {
    f.http.durable.settings.setRuntime(f.project.projectId, 'durable-1');
    const response = await f.request('/projects/' + f.project.projectId + '/conversations', 'POST', { title: 'Core task' });
    assert.equal(response.status, 201);
    const conversation = await response.json();
    assert.equal(conversation.runtime, 'durable-1');
    assert.deepEqual(f.calls, ['build', 'create']);
    const intent = { clientRequestId: 'request', intent: 'Edit the model', boardId: f.project.defaultBoardId,
      expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] };
    const submitted = await f.request('/conversations/' + conversation.conversationId + '/runs', 'POST', intent);
    assert.equal(submitted.status, 202);
    assert.equal((await submitted.json()).conversationId, conversation.conversationId);
    assert.deepEqual(f.calls, ['build', 'create', 'start']);
    const refreshed = await f.request('/conversations/' + conversation.conversationId + '/snapshot/refresh', 'POST', { reason: 'User refresh' });
    assert.equal(refreshed.status, 200);
    assert.equal((await refreshed.json()).snapshotId, 'refreshed');
    f.setRefreshFailure(true);
    assert.equal((await f.request('/conversations/' + conversation.conversationId + '/snapshot/refresh', 'POST', { reason: 'Offline refresh' })).status, 409);
    const stopped = await f.request('/conversations/' + conversation.conversationId + '/abort', 'POST', {});
    assert.equal(stopped.status, 204);
    assert.equal(f.calls.at(-1), 'stop');
    assert.equal(f.calls.filter(call => call === 'build').length, 1);
  } finally { await f.close(); }
});
