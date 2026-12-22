// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, scope, source, event, candidate, policy } from './fixture.js';
import { buildSnapshot } from '../src/runtime/index.js';
import { qualification } from '../src/core/index.js';
import { hash } from '../src/contracts/index.js';

test('review never calls a truncated source snapshot complete', () => {
  const s = source('Important correction: ' + 'x'.repeat(10000));
  assert.throws(() => buildSnapshot([event(s)], [s], 1000), /snapshot_content_over_budget/);
});

test('recall returns compact L0 records rather than full stored facts', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext();
    const r = await f.memory.search(scope, 'tree', { host: 'GH8' });
    assert.equal(r.hits.length, 1);
    assert.equal('facts' in r.hits[0]!.memory, false);
    assert.equal('overview' in r.hits[0]!.memory, false);
  } finally { await f.close(); }
});

test('revocation eventually removes every historical physical vector revision', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext(); await f.memory.flushIndex();
    assert.equal(f.index.docs.size, 1);
    await f.memory.revoke(scope, f.s.ref.id); await f.memory.flushIndex();
    assert.equal(f.index.docs.size, 0);
  } finally { await f.close(); }
});

test('direct catalog mutation has the same audit atomicity as runtime commands', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext(); const m = (await f.memory.list(scope)).items[0]!;
    const insert = f.store.insert.bind(f.store);
    f.store.insert = (bucket, key, value) => { if (bucket === 'ledger') throw new Error('audit failed'); insert(bucket, key, value); };
    assert.throws(() => f.memory.catalog.change(scope, m.id, 1, 'archive', 'test'), /audit failed/);
    assert.equal(f.memory.catalog.get(scope, m.id)?.revision, 1);
    assert.equal(f.memory.catalog.get(scope, m.id, 2), undefined);
    f.store.insert = insert;
  } finally { await f.close(); }
});

test('visual success for another code artifact cannot verify this case', () => {
  const s = source(), code = { id: 'code1', revision: 1, hash: hash('code') };
  s.evidence = [{ kind: 'execution', status: 'pass', artifact: code }, { kind: 'visual', status: 'pass', artifact: { ...code, id: 'other' } }];
  assert.equal(qualification({ ...candidate(s), codeRef: code, visualRequired: true }, scope, [s]), 'visual_unconfirmed');
});

test('a later runtime configuration fences the old process before review', async () => {
  const f = fixture();
  try {
    const r = await f.memory.ingest(event(f.s));
    f.store.put('config', 'modules', { ...f.config, revision: 2, mode: 'off' });
    const job = await f.memory.run(r.jobId);
    assert.equal(job.state, 'blocked'); assert.equal(job.attempts.length, 0);
  } finally { await f.close(); }
});
