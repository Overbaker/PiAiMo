// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { defineDoc, type JsonObject } from '@earendil-works/pi-durable';
import type { HostSnapshot } from '@aimo/host-api';
import { RuntimeConversations } from '../src/runtime/conversations.js';
import { context, ctx, runtimeFixture } from './durable-runtime-fixture.js';

const document = (kind: string) => defineDoc<JsonObject>({ checkpointWhen: () => false, kind, version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({}) });
const Snapshot = document('aimo.snapshot');
const Prompt = document('aimo.prompt_context');
const Unresolved = document('aimo.unresolved');
const snapshot = (id: string): HostSnapshot => ({
  document: { snapshotId: id, contentHash: `sha256:${id}`, schemaVersion: 1, catalogs: [], completeness: 'complete' },
  targets: [{ targetRef: id, incarnation: id, generation: 0, deviceId: 'device', host: 'host', documentId: 'document', displayName: id, profileKey: 'profile' }],
  operationIndex: [], pages: [{ path: `/aimo/host/${id}/inventory.json`, content: id }], offlineDeviceIds: [], observedScopeRevision: 0,
});

test('snapshot body, summary and prompt commit atomically; interaction sync preserves the committed snapshot', async t => {
  const f = await runtimeFixture();
  try {
    const conversations = new RuntimeConversations(f.harness, () => f.root.id);
    const before = snapshot('before');
    const after = snapshot('after');
    const initialize = conversations.initialize({ context, snapshot: before, scope: { revision: 0, entries: [] }, formalSpecs: false, projectName: 'Project',
      unresolved: { executions: [{ executionId: 'other', targetRef: 'target', conversationId: 'other-conversation' }] },
      parent: { model: { provider: f.faux.provider.id, modelId: f.faux.getModel().id }, thinkingLevel: 'high' } });
    await f.harness.commit(tx => initialize(tx, f.root.id), ctx);
    assert.deepEqual((await f.harness.snapshot(Unresolved, f.root.id, ctx))?.executions, [{ executionId: 'other', targetRef: 'target', conversationId: 'other-conversation' }]);
    const commit = f.harness.commit.bind(f.harness);
    const crash = t.mock.method(f.harness, 'commit', (work, commitContext) => commit(tx => work(new Proxy(tx, { get(transaction, key) {
      if (key === 'doc') return (...args: Parameters<typeof tx.doc>) => {
        if (args[0].definition.kind === 'aimo.prompt_context') throw new Error('Crash after staging snapshot body and summary');
        return Reflect.apply(transaction.doc, transaction, args);
      };
      const member = Reflect.get(transaction, key); return typeof member === 'function' ? member.bind(transaction) : member;
    } })), commitContext));
    await assert.rejects(conversations.replaceSnapshot(context, after), /Crash after staging/);
    crash.mock.restore();
    assert.deepEqual(await conversations.snapshot(context), before);
    assert.equal((await f.harness.snapshot(Snapshot, f.root.id, ctx))?.snapshotId, 'before');
    assert.equal((await f.harness.snapshot(Prompt, f.root.id, ctx))?.snapshotId, 'before');
    await conversations.replaceSnapshot(context, after);
    await conversations.sync(context, { scope: { revision: 1, entries: [] }, unresolved: { executions: [] }, createdTargets: { targets: [] } });
    assert.deepEqual(await conversations.snapshot(context), after);
    assert.equal((await f.harness.snapshot(Snapshot, f.root.id, ctx))?.snapshotId, 'after');
    assert.deepEqual((await f.harness.snapshot(Snapshot, f.root.id, ctx))?.changes, { added: ['after'], removed: ['before'], replaced: ['after'] });
    assert.equal((await f.harness.snapshot(Prompt, f.root.id, ctx))?.snapshotId, 'after');
    assert.equal(f.faux.state.callCount, 0);
  } finally { await f.close(); }
});
