// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { captureCommitFence, commitAfterAwait, type CommitState } from '../src/host/commit-after-await.js';
import { success } from '../src/host/conversation-gate.js';

const context = { tenant: 'tenant', projectId: 'project', conversationId: 'conversation', principalId: 'principal' };
for (const change of ['authorization', 'tenant', 'scope', 'role', 'frozen', 'epoch', 'none'] as const) {
  test(`the synchronous commit refuses stale ${change} after a paused await`, async () => {
    let permitted = true;
    const state: CommitState = { context: { ...context }, scope: { revision: 3, entries: [{ targetRef: 'target', role: 'editable' }] }, frozen: false, epoch: 4, locked: false };
    const authority = { authorize: () => success(undefined), commitState: () => permitted ? success(structuredClone(state))
      : { ok: false as const, error: { code: 'unauthorized' as const, message: 'Revoked' } } };
    const fence = captureCommitFence(context, authority);
    let resume!: () => void;
    const paused = new Promise<void>(resolve => { resume = resolve; });
    let writes = 0;
    const operation = async () => {
      await paused;
      return commitAfterAwait(fence, () => { writes++; }, { affected: [{ targetRef: 'target', write: true }] });
    };
    const pending = operation();
    if (change === 'authorization') permitted = false;
    if (change === 'tenant') state.context.tenant = 'foreign';
    if (change === 'scope') state.scope.revision++;
    if (change === 'role') state.scope.entries[0]!.role = 'reference';
    if (change === 'frozen') state.frozen = true;
    if (change === 'epoch') state.epoch++;
    resume();
    const result = await pending;
    assert.equal(result.ok, change === 'none');
    assert.equal(writes, change === 'none' ? 1 : 0);
  });
}
