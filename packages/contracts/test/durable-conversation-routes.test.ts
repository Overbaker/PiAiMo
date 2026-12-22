// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { assertContract, routeRegistry } from '../src/index.js';
import * as web from '../src/web.js';

test('conversation handoff, fork, reset, abort and artifact operations always require a browser session', () => {
  for (const id of ['handoffConversation', 'forkDurableConversation', 'resetDurableConversation', 'abortDurableConversation', 'getConversationArtifact']) {
    const route = routeRegistry.find(route => route.operationId === id)!;
    assert.equal(route.auth, 'session');
    assert.match(route.path, /^\/api\/v1\/conversations\/\{conversationId\}\//);
  }
  for (const boundary of [assertContract, web.assertContract]) {
    boundary('DurableBranchRequest', { title: 'Continue this design' });
    boundary('DurableResetRequest', { handoff: 'User handoff' });
    boundary('DurableAbortRequest', {});
    assert.throws(() => boundary('DurableBranchRequest', { title: 'Fork', principalId: 'forged' }));
    assert.throws(() => boundary('DurableResetRequest', { snapshot: {} }));
    assert.throws(() => boundary('DurableAbortRequest', { background: true }));
    boundary('ConversationSummary', { conversationId: 'c', projectId: 'p', title: 'Old', createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(), runtime: 'legacy-0.85', frozen: true });
  }
});

test('cutover questions remain readable with a frozen status', () => {
  const question = { inputRequestId: 'question', runId: 'run', inputRevision: 2,
    questions: [{ questionId: 'target', kind: 'text', prompt: 'Choose a target', required: true }], createdAt: new Date(0).toISOString(), status: 'frozen' };
  for (const boundary of [assertContract, web.assertContract]) boundary('InputRequest', question);
});
