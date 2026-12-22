// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './durable-conversations-fixture.js';
import { ConversationRuntimeTable } from '../src/durable/conversations-metadata.js';
import { SettlementLinkMissingError, settlementIdentity } from '../src/durable/runtime.js';

test('Durable admission reserves metadata in the record transaction and never routes incomplete admission as legacy', async () => {
  const f = await fixture();
  let reserved = '';
  const original = f.service.store.put.bind(f.service.store);
  let insideTransaction = false;
  f.service.store.put = (bucket, key, value) => {
    if (bucket === 'conversation') { reserved = key; insideTransaction = f.service.store.db.isTransaction; }
    original(bucket, key, value);
  };
  try {
    f.ports.snapshot.build = async () => {
      assert.equal(insideTransaction, true);
      const restartedTable = new ConversationRuntimeTable(f.service.store);
      assert.equal(restartedTable.read(reserved).runtime, 'durable-1');
      assert.throws(() => restartedTable.assertMutable(reserved), error => (error as { error: { code: string } }).error.code === 'durable_unavailable');
      assert.equal((await f.request('/conversations/' + reserved + '/abort', 'POST', {})).status, 503);
      assert.equal(f.calls.includes('stop'), false);
      return { ok: false, error: { code: 'refresh_failed', message: 'injected admission failure' } };
    };
    const result = await f.request('/projects/' + f.project.projectId + '/conversations', 'POST', { title: 'Pending', runtime: 'durable-1' });
    assert.equal(result.status, 409);
    assert.equal(f.service.store.get('conversation', reserved), undefined);
    assert.equal(f.service.store.db.prepare('SELECT 1 FROM durable_conversations WHERE conversation_id=?').get(reserved), undefined);
  } finally { await f.close(); }
});

test('startup recovery cleans a crashed pending Durable reservation without legacy backfill', async () => {
  const f = await fixture();
  try {
    const conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Crash reservation' });
    f.http.durable.metadata.insert(conversation.conversationId, { runtime: 'durable-1', frozen: false });
    const restarted = new ConversationRuntimeTable(f.service.store);
    assert.equal(restarted.read(conversation.conversationId).runtime, 'durable-1');
    restarted.recoverPending(); restarted.recoverPending();
    assert.equal(f.service.store.get('conversation', conversation.conversationId), undefined);
  } finally { await f.close(); }
});

test('HTTP authorizes the conversation route exactly once', async () => {
  const f = await fixture();
  try {
    const conversation = f.legacy({ title: 'Legacy', runtime: 'legacy-0.85' });
    const http = f.http as unknown as { authorizeConversationRoute: (...args: unknown[]) => void };
    const authorize = http.authorizeConversationRoute.bind(f.http);
    let calls = 0;
    http.authorizeConversationRoute = (...args) => { calls++; authorize(...args); };
    assert.equal((await f.request('/conversations/' + conversation.conversationId)).status, 200);
    assert.equal(calls, 1);

  } finally { await f.close(); }
});

test('settlement delivery refuses a missing ledger link with a typed error', () => {
  assert.throws(() => settlementIdentity({ byExecutionId: () => undefined }, 'missing'), error => {
    assert.ok(error instanceof SettlementLinkMissingError);
    assert.equal(error.code, 'settlement_link_missing'); assert.equal(error.executionId, 'missing');
    assert.match(error.message, /Settlement link missing/); return true;
  });
});


test('a composition failure after Durable commit keeps its reservation for startup association recovery', async () => {
  const f = await fixture();
  let pendingId = '';
  let identity: import('@aimo/host-api').HostContext | undefined;
  try {
    f.ports.composition.create = async input => {
      pendingId = input.context.conversationId; identity = input.context;
      throw new Error('crash after Durable commit');
    };
    await assert.rejects(f.http.durable.create(f.actor, f.project.projectId, { title: 'Commit crash', runtime: 'durable-1' }), /crash after/);
    const restarted = new ConversationRuntimeTable(f.service.store);
    assert.equal(restarted.read(pendingId).runtime, 'durable-1');
    assert.throws(() => restarted.assertMutable(pendingId), /incomplete/);
    assert.ok(identity);
    restarted.recoverPending([{ durableId: '42', context: identity }]);
    assert.equal(restarted.read(pendingId).durableId, '42');
    assert.equal(f.service.store.get('conversation', pendingId) !== undefined, true);
  } finally { await f.close(); }
});

test('a reservation metadata failure rolls back the conversation record in the same transaction', async () => {
  const f = await fixture();
  try {
    f.service.store.db.exec(`CREATE TRIGGER durable_reservation_crash BEFORE INSERT ON durable_conversations
      WHEN NEW.runtime='durable-1' BEGIN SELECT RAISE(ABORT,'reservation crash'); END`);
    await assert.rejects(f.http.durable.create(f.actor, f.project.projectId, { title: 'Rollback', runtime: 'durable-1' }), /reservation crash/);
    assert.equal(f.service.store.all('conversation').length, 0);
    assert.equal(f.calls.length, 0);
  } finally { await f.close(); }
});

test('cutover mutations use the initialized barrier table without querying sqlite_master', async () => {
  const f = await fixture();
  try {
    const conversation = f.legacy({ title: 'Legacy', runtime: 'legacy-0.85' });
    f.http.durable.settings.setRuntime(f.project.projectId, 'legacy-0.85', 'draining');
    const prepare = f.service.store.db.prepare.bind(f.service.store.db);
    const queries: string[] = [];
    f.service.store.db.prepare = sql => { queries.push(sql); return prepare(sql); };
    for (let index = 0; index < 3; index++) assert.throws(() => f.http.durable.metadata.assertMutable(conversation.conversationId), /cannot execute/);
    assert.equal(queries.some(sql => sql.includes('sqlite_master')), false);
    f.service.store.db.prepare = prepare;
  } finally { await f.close(); }
});
