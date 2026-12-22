// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, scope, policy, event } from './fixture.js';
import { SqliteMemoryStore } from '../src/sqlite/index.js';
import { ExperienceMemory } from '../src/runtime/index.js';
import type { Job } from '../src/contracts/index.js';

test('historical pages are scoped, durable, idempotent and distinguish holes from completed review', async () => {
  const f = fixture();
  try {
    const request = { key: 'history', streamId: 'conversation1', from: 10, through: 12, maxCost: 3 };
    const run = await f.memory.startBackfill(scope, request);
    const page = { key: 'page1', expectedCursor: 9, through: 12, events: [event(f.s, 10), event(f.s, 12)] };
    const imported = await f.memory.appendBackfill(scope, run.id, page);
    assert.equal(imported.state, 'partial'); assert.equal(imported.missing, 1); assert.equal(imported.cursor, 12);
    assert.deepEqual(await f.memory.appendBackfill(scope, run.id, page), imported);
    assert.equal(f.store.scan('jobs').length, 1); assert.equal(imported.committedCostCeiling, 3);
    const secondStore = new SqliteMemoryStore(f.database);
    try {
      const reopened = new ExperienceMemory(secondStore, f.adapters, f.config);
      assert.equal((await reopened.backfillStatus(scope, run.id)).reviews.queued, 1);
      await reopened.close();
    } finally { secondStore.close(); }
    await f.memory.runNext();
    assert.equal((await f.memory.backfillStatus(scope, run.id)).reviews.proposed, 1);
    await assert.rejects(f.memory.backfillStatus({ ...scope, projectId: 'foreign' }, run.id), /access_denied/);
  } finally { await f.close(); }
});

test('backfill budget rejection rolls back intake and changing policy cannot bypass its ceiling', async () => {
  const f = fixture();
  try {
    const run = await f.memory.startBackfill(scope, { key: 'small', streamId: 'conversation1', from: 1, through: 2, maxCost: 2 });
    await assert.rejects(f.memory.appendBackfill(scope, run.id, { key: 'p', expectedCursor: 0, through: 1, events: [event(f.s)] }), /backfill_budget_exhausted/);
    assert.equal(f.store.scan('jobs').length, 0); assert.equal((await f.memory.backfillStatus(scope, run.id)).cursor, 0);
    const allowed = await f.memory.startBackfill(scope, { key: 'allowed', streamId: 'conversation1', from: 1, through: 1, maxCost: 3 });
    await f.memory.appendBackfill(scope, allowed.id, { key: 'p', expectedCursor: 0, through: 1, events: [event(f.s)] });
    f.policies.set(scope, { ...policy, revision: 2, attemptCostLimit: 2 });
    assert.equal((await f.memory.runNext())?.failure, 'backfill_budget_policy_changed');
  } finally { await f.close(); }
});

test('historical/online overlap shares receipts and cancelling history does not cancel online jobs', async () => {
  const f = fixture();
  try {
    const online = await f.memory.ingest(event(f.s));
    const run = await f.memory.startBackfill(scope, { key: 'overlap', streamId: 'conversation1', from: 1, through: 2, maxCost: 3 });
    await f.memory.appendBackfill(scope, run.id, { key: 'p', expectedCursor: 0, through: 2, events: [event(f.s), event(f.s, 2)] });
    assert.equal(f.store.scan('jobs').length, 2);
    await f.memory.cancelBackfill(scope, run.id);
    assert.equal(f.store.get<Job>('jobs', online.jobId)?.state, 'queued');
    assert.equal(f.store.scan<Job>('jobs').filter(r => r.value.state === 'cancelled').length, 1);
    assert.equal((await f.memory.runNext())?.id, online.jobId);
  } finally { await f.close(); }
});

test('disabled restart policy requires explicit retry and attempt limits retain cost', async () => {
  const f = fixture();
  try {
    const p = { ...policy, resumeInterrupted: false, maxAttempts: 1 };
    f.policies.set(scope, p);
    const r = await f.memory.ingest(event(f.s)); f.memory.queue.claim(r.jobId, p, f.config);
    f.advance(1001); await f.memory.recover(scope);
    assert.equal(await f.memory.runNext(), undefined);
    await assert.rejects(f.memory.retry(scope, r.jobId), /attempts_exhausted/);
    const stored = f.store.get<Job>('jobs', r.jobId)!;
    assert.equal(stored.state, 'interrupted'); assert.equal(stored.attempts[0]!.reserved, 1);
  } finally { await f.close(); }
});
