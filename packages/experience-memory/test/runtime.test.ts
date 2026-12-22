// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryError, hash, parse, scopeKey } from '../src/contracts/index.js';
import { SqliteMemoryStore } from '../src/sqlite/index.js';
import { ExperienceMemory, buildSnapshot } from '../src/runtime/index.js';
import { fixture, scope, source, event, candidate, policy } from './fixture.js';
import type { Job, ReviewResult } from '../src/contracts/index.js';

test('standalone source → review → index → recall → use survives reopen', async () => {
  const f = fixture();
  try {
    const receipt = await f.memory.ingest(event(f.s));
    const duplicate = await f.memory.ingest(event(f.s));
    assert.equal(duplicate.jobId, receipt.jobId); assert.equal(duplicate.duplicate, true);
    const job = await f.memory.runNext(); assert.equal(job?.state, 'proposed');
    assert.equal(f.memory.queue.coverage(scope, 'conversation1').processed, 1);
    await f.memory.flushIndex();
    const result = await f.memory.search(scope, 'tree', { host: 'GH8' });
    assert.equal(result.status, 'complete'); assert.equal(result.hits.length, 1);
    const m = result.hits[0]!.memory;
    const detail = await f.memory.read(scope, m.id, 'detail') as { body: string };
    assert.match(detail.body, /Validated/);
    await f.memory.feedback(scope, { id: 'use1', retrievalId: result.retrievalId, memoryId: m.id, revision: m.revision, consumer: 'task2', stage: 'used', outcome: 'unknown', evidenceRefs: [] });
    const reopened = new SqliteMemoryStore(f.database);
    try {
      const runtime = new ExperienceMemory(reopened, f.adapters, f.config);
      assert.equal((await runtime.read(scope, m.id) as { revision: number }).revision, 1);
      assert.equal((await runtime.jobs(scope)).items[0]?.attempts[0]?.usage?.cost, 0.01);
      await runtime.close();
    } finally { reopened.close(); }
  } finally { await f.close(); }
});

test('intake rejects same event id with changed payload and keeps missing coverage visible', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s, 2)); await f.memory.runNext();
    assert.deepEqual(f.memory.queue.coverage(scope, 'conversation1'), { received: 2, processed: 0 });
    const conflict = event(f.s, 3, 'e2'); await assert.rejects(f.memory.ingest(conflict), /event_id_conflict/);
    await f.memory.ingest(event(f.s, 1)); await f.memory.runNext();
    assert.equal(f.memory.queue.coverage(scope, 'conversation1').processed, 2);
    const revised = { ...event(f.s, 1, 'corrected'), sourceRevision: 2 }; const { payloadHash: _, ...p } = revised; revised.payloadHash = hash(p);
    await f.memory.ingest(revised);
    assert.equal(f.memory.queue.coverage(scope, 'conversation1').processed, 0);
    await f.memory.runNext(); assert.equal(f.memory.queue.coverage(scope, 'conversation1').processed, 2);
  } finally { await f.close(); }
});

test('switch waits for physical review exit and fences its late result', async () => {
  let release!: () => void, started!: () => void;
  const atStart = new Promise<void>(r => started = r), barrier = new Promise<void>(r => release = r);
  const f = fixture({ async review(req) { started(); await barrier; return { candidates: [candidate(req.snapshot.sources[0]!)], observedModel: req.model, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.02 } }; } });
  try {
    await f.memory.ingest(event(f.s)); const run = f.memory.runNext(); await atStart;
    let switched = false;
    const change = f.memory.switchModules({ ...f.config, revision: 2, review: 'other', index: 'other' }, 1).then(() => switched = true);
    await new Promise(r => setImmediate(r)); assert.equal(switched, false);
    await assert.rejects(f.memory.ingest(event(f.s, 2)), /learning_disabled/);
    release(); const job = await run; await change;
    assert.equal(job?.state, 'failed'); assert.equal(f.store.get<Job>('jobs', job!.id)?.attempts[0]?.usage?.cost, 0.02);
    assert.equal((await f.memory.list(scope)).items.length, 0);
    assert.equal(f.memory.modules().review, 'other');
  } finally { release(); await f.close(); }
});

test('mode switching retains candidates and index replacement is explicit', async () => {
  const f = fixture();
  try {
    await f.memory.switchModules({ ...f.config, revision: 2, mode: 'shadow' }, 1);
    await f.memory.ingest(event(f.s)); await f.memory.runNext();
    const m = (await f.memory.list(scope)).items[0]!; assert.equal(m.state, 'candidate');
    await assert.rejects(f.memory.search(scope, 'tree'), /recall_disabled/);
    await f.memory.switchModules({ ...f.config, revision: 3, mode: 'off' }, 2);
    await assert.rejects(f.memory.ingest(event(f.s, 2)), /learning_disabled/);
    assert.equal((await f.memory.list(scope)).items.length, 1);
    await f.memory.switchModules({ ...f.config, revision: 4, index: 'other' }, 3);
    await f.memory.mutate(scope, { id: m.id, expected: 1, key: 'publish', actor: 'test', action: 'publish' });
    await f.memory.flushIndex();
    assert.equal((await f.memory.search(scope, 'tree', { host: 'GH8' })).hits.length, 1);
    await assert.rejects(f.memory.switchModules({ ...f.config, revision: 5, review: 'missing' }, 4), /adapter_unavailable/);
    assert.equal(f.memory.modules().revision, 4);
  } finally { await f.close(); }
});

test('revoked source hides old vector results and prevents rollback', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext(); await f.memory.flushIndex();
    const m = (await f.memory.list(scope)).items[0]!;
    assert.equal(await f.memory.revoke(scope, f.s.ref.id), 1);
    assert.equal(f.index.docs.size, 1); // Physical cleanup is intentionally delayed.
    assert.equal((await f.memory.search(scope, 'tree', { host: 'GH8' })).hits.length, 0);
    await assert.rejects(f.memory.read(scope, m.id, 'detail', true), /source_revoked/);
    await assert.rejects(f.memory.rollback(scope, { id: m.id, revision: 1, expected: 2, key: 'undo', actor: 'test' }), /source_revoked/);
  } finally { await f.close(); }
});

test('missing source or model never silently succeeds or falls back', async () => {
  const f = fixture({ async review() { throw new MemoryError('model_unavailable'); } });
  try {
    await f.memory.ingest(event(f.s)); const j = await f.memory.runNext();
    assert.equal(j?.failure, 'model_unavailable'); assert.equal(j?.state, 'failed');
    assert.equal(f.memory.queue.coverage(scope, 'conversation1').processed, 0);
    assert.equal(j?.attempts[0]?.usage, undefined); // unknown cost stays reserved
    const missing = source('Missing', 'absent'); await f.memory.ingest(event(missing, 2));
    const failed = await f.memory.runNext(); assert.equal(failed?.failure, 'source_missing'); assert.equal(failed?.attempts[0]?.usage?.cost, 0);
  } finally { await f.close(); }
});

test('wrong model and unsupported source claims cannot publish', async () => {
  const f = fixture({ async review(req): Promise<ReviewResult> { return { candidates: [candidate(req.snapshot.sources[0]!)], observedModel: { provider: 'fixture', id: 'wrong' }, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.01 } }; } });
  try { await f.memory.ingest(event(f.s)); assert.equal((await f.memory.runNext())?.failure, 'model_mismatch'); assert.equal((await f.memory.list(scope)).items.length, 0); }
  finally { await f.close(); }
});

test('expired attempt cannot finish after recovery; unknown spend stays reserved', async () => {
  const f = fixture();
  try {
    const r = await f.memory.ingest(event(f.s));
    const first = f.memory.queue.claim(r.jobId, policy, f.config); f.advance(1001);
    assert.equal(await f.memory.recover(scope), 1);
    const second = f.memory.queue.claim(r.jobId, policy, f.config);
    assert.throws(() => f.memory.queue.finish(r.jobId, first.attempts[0]!.token, 1, []), /attempt_fenced/);
    assert.equal(second.attempts.length, 2);
    const key = scopeKey(scope) + ':' + new Date(f.now()).toISOString().slice(0, 10);
    assert.equal(f.store.get('daily_cost', key), 2);
  } finally { await f.close(); }
});

test('schema rejects invalid scopes, unknown versions and oversized inline payload', () => {
  assert.throws(() => parse('scope', { ...scope, subjectId: 'unexpected' }), /invalid_scope/);
  assert.throws(() => parse('event', { ...event(source()), version: 2 }), /invalid_payload/);
  assert.throws(() => parse('candidate', { ...candidate(source()), body: 'x'.repeat(2 * 1024 * 1024) }), /payload_too_large/);
  assert.throws(() => buildSnapshot([event(source())], [source()], 1), /snapshot_evidence_over_budget/);
});
