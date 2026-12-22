// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { DurableRuns } from '../src/durable/runs.js';
import { fixture } from './durable-conversations-fixture.js';

for (const change of ['revoke', 'freeze', 'scope', 'none']) test(`run admission after runtimeConversationBusy rechecks ${change} before records, events or submission`, async () => {
  const f = await fixture();
  try {
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Commit race', runtime: 'durable-1' });
    const board = f.service.createBoard(f.actor, f.project.projectId, 'Board');
    f.service.getWorkingSet(f.actor, conversation.conversationId);
    let entered!: () => void, resume!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const waiting = new Promise<void>(resolve => { resume = resolve; });
    let submissions = 0;
    const runs = new DurableRuns(f.service, {
      harness: { snapshot: async () => { entered(); await waiting; return {}; } },
      host: { snapshot: {} }, receipts: { submit: async () => { submissions++; } },
    } as never);
    f.ports.runtimeStart.start = (context, id, input) => runs.start(context, id, input);
    const pending = f.http.durable.submit(f.actor, conversation.conversationId, {
      clientRequestId: 'request', intent: 'Work', boardId: board.boardId, expectedBoardRevision: 0,
      inputArtifactRefs: [], selectionRefs: [], annotations: [],
    });
    const observed = pending.then(value => ({ value }), error => ({ error }));
    await started;
    if (change === 'revoke') f.service.store.delete('membership', 'owner:' + f.project.projectId);
    if (change === 'freeze') f.http.durable.metadata.freeze(conversation.conversationId);
    if (change === 'scope') f.service.updateWorkingSet(f.actor, conversation.conversationId, { expectedRevision: 0, routingMode: 'auto', entries: [] });
    const records = f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all();
    const cursor = f.service.store.cursor(conversation.conversationId);
    resume();
    const result = await observed;
    if (change === 'none') { assert.ok('value' in result); assert.equal(submissions, 1); }
    else {
      assert.ok('error' in result);
      assert.deepEqual(f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all(), records);
      assert.equal(f.service.store.cursor(conversation.conversationId), cursor);
      assert.equal(submissions, 0);
    }
  } finally { await f.close(); }
});

for (const boundary of ['reload', 'submit'] as const) test(`run.${boundary}: revocation during the await prevents the later phase or event write`, async () => {
  const f = await fixture();
  let resume!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const waiting = new Promise<void>(resolve => { resume = resolve; });
  const wait = async () => { entered(); await waiting; };
  try {
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Run phase race', runtime: 'durable-1' });
    const board = f.service.createBoard(f.actor, f.project.projectId, 'Board');
    const runs = new DurableRuns(f.service, { harness: { snapshot: async () => ({}) },
      host: { snapshot: { refresh: async () => { await wait(); return { ok: true, value: {} }; } } }, receipts: { submit: wait } } as never);
    f.ports.runtimeStart.start = (context, id, input) => runs.start(context, id, input);
    const pending = f.http.durable.submit(f.actor, conversation.conversationId, { clientRequestId: 'request', intent: boundary === 'reload' ? '/reload' : 'Work',
      boardId: board.boardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    const settled = pending.then(() => false, () => true);
    await Promise.race([started, settled.then(() => { throw new Error('Did not reach run await'); })]);
    f.service.store.delete('membership', 'owner:' + f.project.projectId);
    const before = JSON.stringify(f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all());
    const cursor = f.service.store.cursor(conversation.conversationId);
    resume();
    assert.equal(await settled, true);
    assert.equal(JSON.stringify(f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all()), before);
    assert.equal(f.service.store.cursor(conversation.conversationId), cursor);
  } finally { resume?.(); await f.close(); }
});
