// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionRuntime } from '@aimo/durable-host';
import { durableConversationId, guardedCommitContext } from '@aimo/durable-host';
import type { HostContext } from '@aimo/host-api';
import type { CloudServices } from '../services/index.js';
import { captureSessionCommitFence, commitAfterAwait } from '../host/commit-after-await.js';
import { unwrapHost } from './conversations.js';
import { fail } from '../store.js';

export function createAdvisoryHttpPort(runtime: Pick<ExecutionRuntime, 'harness' | 'host'>, services: CloudServices) {
  return async (context: HostContext, durableId: string, waivers?: { obligationId: string; reason: string }[]) => {
    const fence = captureSessionCommitFence(services, context);
    const commitContext = guardedCommitContext(() => unwrapHost(commitAfterAwait(fence, () => undefined, { allowLocked: true })));
    const id = durableConversationId(durableId);
    const conversation = await runtime.harness.conversation(id, commitContext);
    if (!conversation || !(await conversation.agent(commitContext)).extensions.some(extension => extension.name === 'advisory-sidecar')) {
      fail(409, 'advisory_not_selected', 'capability', 'This conversation has no advisory-sidecar extension.');
    }
    const { reviewUserAction } = await import('@aimo/ext-aimo-advisory-sidecar');
    try { return await reviewUserAction(runtime.harness, id, commitContext,
      waivers ? { kind: 'waive', waivers, actor: `user:${context.principalId}` } : { kind: 'read' }, runtime.host); }
    catch (error) {
      if (waivers) fail(400, 'review_waiver_invalid', 'validation', error instanceof Error ? error.message : 'Review waiver is invalid.');
      throw error;
    }
  };
}
