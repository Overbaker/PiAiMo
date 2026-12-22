// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotBatches } from '../src/runtime/batches.js';
import { fixture, source, scope, event, policy, candidate } from './fixture.js';

test('large multilingual source is losslessly segmented with original refs and bounded requests', () => {
  const s = source('纠正：保留空分支🙂\n'.repeat(300));
  const parts = snapshotBatches([event(s)], [s], 1500, 64);
  assert.ok(parts.length > 2); assert.ok(parts.every(p => Buffer.byteLength(p.digest) <= 1500));
  let text = '', cursor = 0;
  for (const p of parts) { const segment = p.segments![0]!; assert.equal(segment.start, cursor); assert.deepEqual(segment.ref, s.ref); const content = JSON.parse(p.digest).text; assert.equal(content, s.text.slice(segment.start, segment.end)); text += content; cursor = segment.end; }
  assert.equal(text, s.text); assert.equal(cursor, s.text.length);
  assert.throws(() => snapshotBatches([event(s)], [{ ...s, complete: false }], 1500, 64), /source_incomplete/);
});

test('batch review persists per-call usage and publishes only after every segment completes', async () => {
  let calls = 0;
  const f = fixture({ async review(req) { calls++; return { candidates: calls === 1 ? [candidate(req.snapshot.sources[0]!)] : [], observedModel: req.model, usage: { input: 50, output: 10, cacheRead: 0, cacheWrite: 0, cost: 0.01 } }; } });
  try {
    const s = source('Keep empty branches. '.repeat(200)); f.sources.add(scope, s);
    f.policies.set(scope, { ...policy, batchTokens: 1500, maxBatches: 16 });
    await f.memory.ingest(event(s)); const result = await f.memory.runNext();
    assert.equal(result?.state, 'proposed'); assert.ok(calls > 1);
    assert.equal(result?.attempts[0]?.calls?.length, calls); assert.equal(result?.attempts[0]?.usage?.input, calls * 50);
    assert.equal(f.memory.queue.coverage(scope, 'conversation1').processed, 1);
  } finally { await f.close(); }
});

test('later batch failure cannot publish early candidates or claim full coverage', async () => {
  let calls = 0;
  const f = fixture({ async review(req) { calls++; if (calls === 2) throw new Error('provider failed'); return { candidates: [candidate(req.snapshot.sources[0]!)], usage: { input: 50, output: 10, cacheRead: 0, cacheWrite: 0, cost: 0.01 } }; } });
  try {
    const s = source('Failure then correction. '.repeat(150)); f.sources.add(scope, s);
    f.policies.set(scope, { ...policy, batchTokens: 1500 }); await f.memory.ingest(event(s)); const result = await f.memory.runNext();
    assert.equal(result?.state, 'failed'); assert.equal((await f.memory.list(scope)).items.length, 0);
    assert.equal(result?.attempts[0]?.charged, 1); assert.equal(f.memory.queue.coverage(scope, 'conversation1').processed, 0);
  } finally { await f.close(); }
});
