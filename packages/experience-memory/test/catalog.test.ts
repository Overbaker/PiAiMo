// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { qualification } from '../src/core/index.js';
import { fixture, source, scope, candidate, event, policy } from './fixture.js';

test('verification dimensions are independent and generalized procedures need independent lineages', () => {
  const s = source(), c = candidate(s);
  assert.equal(qualification({ ...c, visualRequired: true }, scope, [s]), 'visual_unconfirmed');
  assert.equal(qualification({ ...c, kind: 'procedure', generalized: true }, scope, [s, { ...s }]), 'independent_evidence_missing');
  assert.equal(qualification({ ...c, outcome: 'failure' }, scope, [s]), 'failure_unconfirmed');
  assert.equal(qualification({ ...c, kind: 'improvement' }, scope, [s]), 'improvement_candidate');
  assert.equal(qualification({ ...c, kind: 'preference' }, scope, [s]), 'preference_unconfirmed');
});

test('CAS mutation idempotency, immutable history and rollback', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext(); const m = (await f.memory.list(scope)).items[0]!;
    const request = { id: m.id, expected: 1, key: 'archive', actor: 'test', action: 'archive' as const };
    assert.equal((await f.memory.mutate(scope, request)).revision, 2);
    assert.equal((await f.memory.mutate(scope, request)).revision, 2);
    await assert.rejects(f.memory.mutate(scope, { ...request, key: 'stale' }), /revision_conflict/);
    assert.equal(f.memory.catalog.get(scope, m.id, 1)?.state, 'published');
    assert.equal((await f.memory.rollback(scope, { id: m.id, expected: 2, revision: 1, key: 'rollback', actor: 'test' })).state, 'candidate');
    assert.equal(f.store.scan('ledger').length, 3);
  } finally { await f.close(); }
});

test('audit failure rolls back both revision and effective content', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext(); const m = (await f.memory.list(scope)).items[0]!;
    const insert = f.store.insert.bind(f.store);
    f.store.insert = (bucket, key, value) => { if (bucket === 'ledger') throw new Error('disk full'); insert(bucket, key, value); };
    await assert.rejects(f.memory.mutate(scope, { id: m.id, expected: 1, key: 'fail', actor: 'test', action: 'archive' }), /disk full/);
    assert.equal(f.memory.catalog.get(scope, m.id)?.revision, 1); assert.equal(f.memory.catalog.get(scope, m.id, 2), undefined);
    f.store.insert = insert;
  } finally { await f.close(); }
});

test('curator dry run, pin and grace are deterministic and never call models', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext(); const m = (await f.memory.list(scope)).items[0]!;
    await f.memory.maintain(scope); f.advance(31 * 86400000);
    assert.equal((await f.memory.maintain(scope, true) as unknown[]).length, 1);
    assert.equal(f.memory.catalog.get(scope, m.id)?.state, 'published');
    await f.memory.maintain(scope); assert.equal(f.memory.catalog.get(scope, m.id)?.state, 'stale');
    await f.memory.mutate(scope, { id: m.id, expected: 2, key: 'pin', actor: 'test', action: 'pin' });
    f.advance(100 * 86400000); await f.memory.maintain(scope);
    assert.equal(f.memory.catalog.get(scope, m.id)?.state, 'stale');
    assert.equal((await f.memory.jobs(scope)).items.length, 1);
  } finally { await f.close(); }
});

test('SQLite savepoints preserve outer transaction and forbid asynchronous transactions', async () => {
  const f = fixture();
  try {
    f.store.transaction(() => { f.store.put('test', 'a', 1); assert.throws(() => f.store.transaction(() => { f.store.put('test', 'b', 2); throw new Error('fail'); })); f.store.put('test', 'c', 3); });
    assert.equal(f.store.get('test', 'a'), 1); assert.equal(f.store.get('test', 'b'), undefined); assert.equal(f.store.get('test', 'c'), 3);
    assert.throws(() => f.store.transaction(() => Promise.resolve(2)), /async_transaction_forbidden/);
  } finally { await f.close(); }
});
