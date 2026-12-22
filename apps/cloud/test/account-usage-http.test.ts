// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { credentialHash } from '../src/auth.js';
import { assertContract, type AccountUsage } from '@aimo/contracts';

test('HTTP usage authenticates the session and cannot select another account through query parameters', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-usage-http-'));
  const accounts = ['alice', 'bob'].map(name => ({ principalId: name, accountName: name, displayName: name, credentialHash: credentialHash(name + '-password') }));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
  const durable = new DatabaseSync(join(directory, 'durable.sqlite'));
  try {
    durable.exec('CREATE TABLE conversations(id INTEGER PRIMARY KEY, owner_conversation_id INTEGER); CREATE TABLE entries(id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT); CREATE INDEX entries_by_conversation ON entries(conversation_id,id DESC)');
    for (const [index, account] of accounts.entries()) {
      const id = index + 1;
      service.store.put('conversation', String(id), { principalId: account.principalId });
      http.durable.metadata.insert(String(id), { runtime: 'durable-1', frozen: false, durableId: String(id) });
      durable.prepare('INSERT INTO conversations VALUES (?,NULL)').run(id);
      durable.prepare('INSERT INTO entries VALUES (?,?,?)').run(id, id, JSON.stringify({ kind: 'pi.assistant', model: [{ provider: 'test', model: 'test', timestamp: Date.now(), usage: { input: id * 10, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: id * 10 + 1, cost: { total: id } } }] }));
    }
    await http.listen(0);
    const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port;
    const anonymous = await fetch(base + '/api/v1/account/usage'); assert.equal(anonymous.status, 401);
    const bearer = await fetch(base + '/api/v1/account/usage', { headers: { Authorization: 'Bearer invalid-device-token' } }); assert.equal(bearer.status, 401);
    for (const account of accounts) {
      const login = await fetch(base + '/api/v1/auth/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountName: account.accountName, credential: account.accountName + '-password' }) });
      assert.equal(login.status, 200);
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const response = await fetch(base + '/api/v1/account/usage?principalId=bob&accountName=bob', { headers: { Cookie: cookie } });
      assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
      const usage = assertContract<AccountUsage>('AccountUsage', await response.json());
      assert.equal(usage.calls, 1); assert.equal(usage.estimatedCostUsd, account.principalId === 'alice' ? 1 : 2);
    }
  } finally { durable.close(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
});
