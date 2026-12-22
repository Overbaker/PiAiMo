// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountUsageReader } from '../src/account-usage.js';

test('canvas model journal entries are counted once under the owning account without pretending to be pi.assistant', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aimo-canvas-usage-'));
  const cloud = new DatabaseSync(join(dir, 'aimo.sqlite')), durable = new DatabaseSync(join(dir, 'durable.sqlite'));
  cloud.exec('CREATE TABLE records(bucket TEXT,id TEXT,data TEXT); CREATE TABLE durable_conversations(conversation_id TEXT,runtime TEXT,durable_id TEXT)');
  durable.exec('CREATE TABLE conversations(id INTEGER PRIMARY KEY,owner_conversation_id INTEGER); CREATE TABLE entries(id INTEGER PRIMARY KEY,conversation_id INTEGER,record TEXT)');
  const model = (cost: number) => ({ role: 'assistant', provider: 'openrouter', model: 'canvas', timestamp: Date.now(), usage: { input: 10, output: 5, cacheRead: 3, cacheWrite: 0, totalTokens: 18, cost: { total: cost } } });
  for (const [id, owner] of [[1, 'alice'], [2, 'bob']] as const) {
    cloud.prepare('INSERT INTO records VALUES(?,?,?)').run('conversation', String(id), JSON.stringify({ principalId: owner }));
    cloud.prepare('INSERT INTO durable_conversations VALUES(?,?,?)').run(String(id), 'durable-1', String(id));
    durable.prepare('INSERT INTO conversations VALUES(?,NULL)').run(id);
  }
  const add = (id: number, conversation: number, record: unknown) => durable.prepare('INSERT INTO entries VALUES(?,?,?)').run(id, conversation, JSON.stringify(record));
  add(1, 1, { kind: 'pi.assistant', model: [model(0.1)] });
  add(2, 1, { kind: 'aimo.canvas_model', data: { taskId: 'task-a', runId: 'run-a', model: [model(0.02)] }, model: [model(999)] });
  add(3, 2, { kind: 'aimo.canvas_model', data: { taskId: 'task-b', runId: 'run-b', model: [model(9)] } });
  add(4, 1, { kind: 'aimo.canvas_plan', data: { model: [model(999)] } });
  add(5, 1, { kind: 'pi.usage', model: [model(999)] });
  const reader = new AccountUsageReader(join(dir, 'aimo.sqlite'));
  try {
    const alice = await reader.read('alice'); assert.equal(alice.calls, 2); assert.equal(alice.totalTokens, 36);
    assert.ok(Math.abs(alice.estimatedCostUsd - 0.12) < 1e-9); assert.equal(alice.missingCostCalls, 0);
    const bob = await reader.read('bob'); assert.equal(bob.calls, 1); assert.equal(bob.estimatedCostUsd, 9);
  } finally { await reader.close(); durable.close(); cloud.close(); rmSync(dir, { recursive: true, force: true }); }
});
