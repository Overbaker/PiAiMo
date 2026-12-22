// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertContract, routeRegistry } from '@aimo/contracts';
import { AccountUsageReader } from '../src/account-usage.js';

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-account-usage-'));
  const cloud = new DatabaseSync(join(directory, 'aimo.sqlite'));
  cloud.exec('CREATE TABLE records(bucket TEXT, id TEXT, data TEXT); CREATE TABLE durable_conversations(conversation_id TEXT, runtime TEXT, durable_id TEXT)');
  const durable = new DatabaseSync(join(directory, 'durable.sqlite'));
  durable.exec('CREATE TABLE conversations(id INTEGER PRIMARY KEY, owner_conversation_id INTEGER); CREATE TABLE entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT); CREATE INDEX entries_by_conversation ON entries(conversation_id,id DESC)');
  for (const [id, principal, parent] of [[1, 'alice', null], [2, 'alice', 1], [3, 'bob', null], [4, 'alice', 2]] as const) {
    durable.prepare('INSERT INTO conversations VALUES(?,?)').run(id, parent);
    if (id !== 4) {
      cloud.prepare('INSERT INTO records VALUES(?,?,?)').run('conversation', String(id), JSON.stringify({ principalId: principal }));
      cloud.prepare('INSERT INTO durable_conversations VALUES(?,?,?)').run(String(id), 'durable-1', String(id));
    }
  }
  const add = (id: number, conversationId: number, cost: number | undefined, kind = 'pi.assistant') => durable.prepare('INSERT INTO entries VALUES(?,?,?)').run(id, conversationId, JSON.stringify({ kind, model: [{ role: 'assistant', provider: 'test', model: conversationId === 1 ? 'strong' : 'fast', timestamp: 1_790_000_000_000 + id * 1000, usage: { input: 10, output: 2, cacheRead: 20, cacheWrite: 3, totalTokens: 35, ...(cost === undefined ? {} : { cost: { total: cost } }) } }] }));
  const reader = new AccountUsageReader(join(directory, 'aimo.sqlite'));
  return { reader, add, directory, close: async () => { await reader.close(); cloud.close(); durable.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('account usage isolates accounts, includes nested workers once and excludes usage projections', async () => {
  const f = fixture();
  try {
    f.add(1, 1, 0.1); f.add(2, 2, 0.2); f.add(3, 3, 100); f.add(4, 4, undefined); f.add(5, 1, 500, 'pi.usage');
    const alice = await f.reader.read('alice'); assertContract('AccountUsage', alice);
    assert.equal(alice.calls, 3); assert.equal(alice.totalTokens, 105); assert.equal(alice.cacheReadTokens, 60);
    assert.ok(Math.abs(alice.estimatedCostUsd - 0.3) < 1e-10); assert.equal(alice.missingCostCalls, 1);
    assert.equal(alice.models.length, 2); assert.equal(alice.periodStart, new Date(1_790_000_001_000).toISOString());
    assert.deepEqual(alice.excluded, ['auxiliary-model-calls', 'legacy-conversations']);
    assert.equal((await f.reader.read('bob')).estimatedCostUsd, 100);
    const none = await f.reader.read('nobody'); assert.equal(none.calls, 0); assert.equal(none.periodStart, null);
  } finally { await f.close(); }
});

test('hover reads are single-flight and cached rather than repeated SQLite scans', async () => {
  const f = fixture();
  try {
    f.add(1, 1, 0.1);
    const first = f.reader.read('alice'); assert.equal(f.reader.read('alice'), first);
    const result = await first; f.add(2, 1, 0.1);
    assert.equal(await f.reader.read('alice'), result); assert.equal(result.calls, 1);
  } finally { await f.close(); }
});

test('missing Durable storage is unavailable and is never created by a usage read', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-account-no-db-'));
  const reader = new AccountUsageReader(join(directory, 'aimo.sqlite'));
  try {
    await assert.rejects(reader.read('alice'), (error: any) => error.status === 503 && error.error.code === 'account_usage_unavailable');
    assert.equal(existsSync(join(directory, 'aimo.sqlite')), false); assert.equal(existsSync(join(directory, 'durable.sqlite')), false);
  } finally { await reader.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('account usage is a session-only GET with no caller-controlled account selector', () => {
  const route = routeRegistry.find(route => route.operationId === 'getAccountUsage');
  assert.deepEqual(route, { operationId: 'getAccountUsage', method: 'GET', path: '/api/v1/account/usage', requestSchema: null, responseSchema: 'AccountUsage', successStatus: 200, auth: 'session' });
});
