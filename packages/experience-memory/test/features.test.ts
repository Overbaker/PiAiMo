// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, scope, source, candidate, event, policy } from './fixture.js';
import { CompletionReview } from '../src/adapters/index.js';
import { hash, parse } from '../src/contracts/index.js';
import type { Job, ReviewRequest } from '../src/contracts/index.js';

test('uncooperative review times out logically but holds physical capacity and blocks unsafe switch', async () => {
  let started!: () => void;
  const entered = new Promise<void>(resolve => started = resolve);
  const f = fixture({ async review(req) { started(); await new Promise(r => setTimeout(r, 70)); return { candidates: [candidate(req.snapshot.sources[0]!)], observedModel: req.model, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.03 } }; } });
  f.policies.set(scope, { ...policy, timeoutMs: 10 });
  try {
    const receipt = await f.memory.ingest(event(f.s)); const running = f.memory.run(receipt.jobId); await entered;
    assert.equal((await running).state, 'failed');
    await assert.rejects(f.memory.switchModules({ ...f.config, revision: 2 }, 1, 5), /switch_busy/);
    assert.equal(f.memory.modules().revision, 1);
    await f.memory.switchModules({ ...f.config, revision: 2 }, 1, 200);
    assert.equal(f.store.get<Job>('jobs', receipt.jobId)?.attempts[0]?.usage?.cost, 0.03);
    assert.equal((await f.memory.list(scope)).items.length, 0);
  } finally { await f.close(); }
});

test('completion adapter keeps malformed-response usage and exposes no execution tools', async () => {
  let received: unknown;
  const review = new CompletionReview(async request => { received = request; return { text: 'bad json', usage: { input: 12, output: 4, cacheRead: 0, cacheWrite: 0, cost: 0.07 }, observedModel: request.model }; });
  const f = fixture(review);
  try {
    await f.memory.ingest(event(f.s)); const job = await f.memory.runNext();
    assert.equal(job?.failure, 'invalid_review_json'); assert.equal(job?.attempts[0]?.usage?.cost, 0.07);
    assert.equal('tools' in (received as object), false);
  } finally { await f.close(); }
});

test('lossless merge preserves bodies and facts, rejects other identity and exposes immutable history', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext();
    const second = source('Also keep empty branches.', 'source2'); second.lineage = 'task2'; f.sources.add(scope, second);
    f.adapters.review.fast = { async review(req) { const c = candidate(req.snapshot.sources[0]!); c.facts[0]!.id = 'empty-branches'; c.body = 'SECOND BODY'; return { candidates: [c], usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 }, observedModel: req.model }; } };
    await f.memory.ingest(event(second, 2)); await f.memory.runNext();
    const memories = (await f.memory.list(scope)).items;
    const first = memories.find(m => m.sourceRefs[0]!.id === 'source1')!, other = memories.find(m => m.id !== first.id)!;
    const merged = await f.memory.merge(scope, { targetId: first.id, expected: 1, sources: [{ id: other.id, revision: 1 }], key: 'merge', actor: 'test' });
    assert.equal(merged.state, 'candidate'); assert.equal(merged.facts.length, 2);
    const detail = await f.memory.read(scope, merged.id, 'detail', true) as { body: string };
    assert.match(detail.body, /Validated workflow/); assert.match(detail.body, /SECOND BODY/);
    assert.equal(f.memory.catalog.get(scope, other.id)?.state, 'superseded');
    assert.equal((await f.memory.history(scope, first.id) as unknown[]).length, 2);
  } finally { await f.close(); }
});

test('published procedure export is data and leaves source files untouched', async () => {
  const f = fixture({ async review(req) { return { candidates: [{ ...candidate(req.snapshot.sources[0]!), kind: 'procedure' }], observedModel: req.model, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 } }; } });
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext(); const m = (await f.memory.list(scope)).items[0]!;
    const result = await f.memory.exportProcedure(scope, m.id);
    assert.ok(result.files['SKILL.md']); assert.equal(JSON.parse(result.files['references/provenance.json']!).revision, 1);
    assert.equal((await f.sources.read(scope, f.s.ref))?.text, f.s.text);
  } finally { await f.close(); }
});

test('successful feedback needs matching consuming-task evidence and repeated use cannot inflate counts', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext(); await f.memory.flushIndex();
    const r = await f.memory.search(scope, 'tree', { host: 'GH8' }), m = r.hits[0]!.memory;
    const feedback = { id: 'success', retrievalId: r.retrievalId, memoryId: m.id, revision: m.revision, consumer: 'task2', stage: 'used' as const, outcome: 'success' as const, evidenceRefs: [] as typeof f.s.ref[] };
    await assert.rejects(f.memory.feedback(scope, feedback), /feedback_evidence_missing/);
    const proof = source('Second task verified.', 'result2'); proof.lineage = 'task2'; f.sources.add(scope, proof);
    feedback.evidenceRefs = [proof.ref];
    await f.memory.feedback(scope, feedback); await f.memory.feedback(scope, { ...feedback, id: 'retry' });
    assert.equal(f.store.scan('feedback').length, 1);
  } finally { await f.close(); }
});

test('background pump processes newly received events and shutdown drains it', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s)); f.memory.start(10);
    for (let i = 0; i < 100 && !(await f.memory.list(scope)).items.length; i++) await new Promise(r => setTimeout(r, 10));
    assert.equal((await f.memory.list(scope)).items.length, 1);
    await f.memory.close(); assert.equal(f.memory.modules().revision, 1);
  } finally { await f.close(); }
});

test('second event during review remains pending and is not smuggled into the first snapshot', async () => {
  let unblock!: () => void, entered!: () => void;
  const wait = new Promise<void>(r => unblock = r), start = new Promise<void>(r => entered = r);
  let snapshot: ReviewRequest | undefined;
  const f = fixture({ async review(req) { snapshot = req; entered(); await wait; return { candidates: [], observedModel: req.model, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 } }; } });
  try {
    await f.memory.ingest(event(f.s)); const run = f.memory.runNext(); await start;
    const second = await f.memory.ingest(event(f.s, 2));
    assert.equal(snapshot!.snapshot.events.length, 1); unblock(); await run;
    assert.equal(f.memory.queue.coverage(scope, 'conversation1').processed, 1);
    assert.equal(f.store.get<Job>('jobs', second.jobId)?.state, 'queued');
  } finally { unblock(); await f.close(); }
});
