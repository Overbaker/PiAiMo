// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot } from '../src/host/snapshot.js';
import { snapshotConversationKey } from '../src/host/snapshot-service.js';
import { context, discovery, fixture, value } from './snapshot-fixture.js';

test('P26: unresolved includes visible executions from other conversations on snapshot and receipt-created targets only', async () => {
  const f = fixture();
  try {
    const snapshot = value(await f.service.build(context));
    const target = snapshot.targets[0]!;
    const created = buildSnapshot(discovery(2), 0).targets.find(target => target.documentId === 'document-1')!;
    const receipt = { receiptId: 'receipt', outcome: 'succeeded' as const, createdTargets: [created], artifacts: [], report: {} };
    f.receipts.set('creator', receipt);
    value(await f.service.mergeCreatedTargets(context, 'creator', receipt));
    f.unresolved.push(
      { executionId: 'timeout', targetRef: target.targetRef, conversationId: 'other', outcome: 'timed_out' },
      { executionId: 'unknown', targetRef: created.targetRef, conversationId: 'other', outcome: 'unknown' },
      { executionId: 'hidden', targetRef: target.targetRef, conversationId: 'private', outcome: 'unknown' },
      { executionId: 'unobserved', targetRef: 'foreign', conversationId: context.conversationId, outcome: 'unknown' },
    );
    f.hidden.add('hidden');
    const doc = value(await f.service.updateUnresolved(context));
    assert.deepEqual(doc.executions.map(execution => execution.executionId), ['timeout', 'unknown']);
    assert.deepEqual(f.store.get('aimo.unresolved', snapshotConversationKey(context)), doc);
    const section = value(await f.service.contextData(context)).unresolved;
    assert.deepEqual(section, doc);
    assert.equal(value(await f.service.updateUnresolved({ ...context, principalId: 'bob' })).executions.length, 0);
    assert.equal(value(await f.service.contextData(context)).unresolved.executions.length, 2);
    f.unresolved.splice(0, f.unresolved.length);
    assert.equal(value(await f.service.contextData(context)).unresolved.executions.length, 0);
    assert.equal(f.calls, 1);
    assert.equal(value(await f.service.read(context)).document.contentHash, snapshot.document.contentHash);
  } finally { f.close(); }
});

test('unresolved queries use observed refs and do not introduce a write exclusion', async () => {
  const f = fixture();
  try {
    const snapshot = value(await f.service.build(context));
    const target = snapshot.targets[0]!;
    f.scope.entries.push({ targetRef: target.targetRef, role: 'editable' });
    f.dependencies.unresolved = async (_actor, refs) => {
      assert.deepEqual(refs, [target.targetRef]);
      return [{ executionId: 'unknown', targetRef: refs[0]!, conversationId: 'other', outcome: 'unknown' }];
    };
    assert.equal(value(await f.service.updateUnresolved(context)).executions.length, 1);
    assert.equal((await f.service.checkTarget(context, target.targetRef, true)).ok, true);
  } finally { f.close(); }
});

test('unresolved refreshes of one conversation are written in order: an earlier slow query never overwrites a later result', async () => {
  const f = fixture();
  try {
    const snapshot = value(await f.service.build(context));
    const target = snapshot.targets[0]!;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let call = 0;
    f.dependencies.unresolved = async () => {
      // The first query sees an execution that settles before the second query runs.
      if (++call === 1) { await gate; return [{ executionId: 'settled-later', targetRef: target.targetRef, conversationId: 'other', outcome: 'unknown' }]; }
      return [];
    };
    const earlier = f.service.updateUnresolved(context), later = f.service.updateUnresolved(context);
    release();
    assert.equal(value(await earlier).executions.length, 1);
    assert.equal(value(await later).executions.length, 0);
    assert.deepEqual(f.store.get('aimo.unresolved', snapshotConversationKey(context)), { executions: [] });
  } finally { f.close(); }
});
