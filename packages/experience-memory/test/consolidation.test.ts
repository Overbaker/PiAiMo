// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, scope, event, candidate, policy } from './fixture.js';
import { validateConsolidation } from '../src/runtime/consolidation.js';
import type { Job, Memory } from '../src/contracts/index.js';

function curator(dropFacts = false) {
  return { async review(req: import('../src/contracts/index.js').ReviewRequest) {
    if (req.purpose !== 'consolidate') return { candidates: [candidate(req.snapshot.sources[0]!)], observedModel: req.model, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.01 } };
    const m = JSON.parse(req.snapshot.digest).memories[0] as Memory;
    return { candidates: [], operations: [{ action: 'patch' as const, target: { id: m.id, revision: m.revision }, abstract: 'Concise tree recipe', overview: m.overview, body: 'Set tree access before solving.', facts: dropFacts ? [{ ...m.facts[0]!, text: 'Changed without evidence' }] : m.facts }], observedModel: req.model, usage: { input: 40, output: 10, cacheRead: 0, cacheWrite: 0, cost: 0.02 } };
  } };
}
test('consolidation is opt-in; dry run records proposals without changing content or schedule', async () => {
  const f = fixture(curator());
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext();
    assert.deepEqual(await f.memory.consolidate(scope, 'disabled'), { state: 'disabled' });
    assert.equal(f.store.scan('jobs').length, 1);
    f.policies.set(scope, { ...policy, revision: 2, consolidate: true });
    const before = (await f.memory.list(scope)).items[0]!;
    const dry = await f.memory.consolidate(scope, 'dry', true) as Job;
    assert.equal(dry.state, 'no_change'); assert.equal(f.store.scan('curated_at').length, 0);
    assert.equal(f.memory.catalog.get(scope, before.id)?.revision, 1);
    const report = await f.memory.consolidationReport(scope, dry.id) as { applied: boolean; operations: unknown[] };
    assert.equal(report.applied, false); assert.equal(report.operations.length, 1);
    const applied = await f.memory.consolidate(scope, 'real') as Job;
    assert.equal(applied.state, 'proposed');
    assert.equal(f.memory.catalog.get(scope, before.id)?.state, 'candidate');
    assert.deepEqual(f.memory.catalog.get(scope, before.id)?.facts, before.facts);
    assert.equal(f.memory.catalog.get(scope, before.id, 1)?.state, 'published');
    assert.equal((await f.memory.consolidate(scope, 'real') as Job).id, applied.id);
  } finally { await f.close(); }
});
test('rewrites losing a fact fail before changing any effective memory', async () => {
  const f = fixture(curator(true));
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext();
    f.policies.set(scope, { ...policy, revision: 2, consolidate: true });
    const before = (await f.memory.list(scope)).items[0]!;
    const result = await f.memory.consolidate(scope, 'bad') as Job;
    assert.equal(result.failure, 'consolidation_fact_loss'); assert.equal(f.memory.catalog.get(scope, before.id)?.revision, 1);
  } finally { await f.close(); }
});
test('consolidation cannot conflate environments, change pinned memories or reuse a target', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext(); const m = (await f.memory.list(scope)).items[0]!;
    const other = { ...m, id: 'other', environment: { host: 'GH9' } };
    assert.throws(() => validateConsolidation([{ action: 'merge', target: { id: m.id, revision: 1 }, sources: [{ id: 'other', revision: 1 }] }], [m, other], 8), /merge_identity_conflict/);
    assert.throws(() => validateConsolidation([{ action: 'archive', target: { id: m.id, revision: 1 } }], [{ ...m, pinned: true }], 8), /consolidation_target_protected/);
    assert.throws(() => validateConsolidation([{ action: 'keep', target: { id: m.id, revision: 1 } }, { action: 'archive', target: { id: m.id, revision: 1 } }], [m], 8), /consolidation_target_protected/);
  } finally { await f.close(); }
});
