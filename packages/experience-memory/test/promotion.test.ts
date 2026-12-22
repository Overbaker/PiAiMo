// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, scope, source, candidate, event, policy } from './fixture.js';
import { qualification } from '../src/core/index.js';

test('host evidence requirements cannot be downgraded by model visualRequired=false', async () => {
  const f = fixture();
  try {
    const s = { ...f.s, requiredEvidence: ['visual' as const] }; f.sources.add(scope, s);
    await f.memory.ingest(event(s)); await f.memory.runNext();
    const m = (await f.memory.list(scope)).items[0]!;
    assert.equal(m.state, 'candidate'); assert.equal(m.decision, 'visual_unconfirmed');
    const manual = await f.memory.mutate(scope, { id: m.id, expected: 1, key: 'manual', action: 'publish', actor: 'user' });
    assert.match(manual.decision, /visual_unconfirmed/); assert.equal(manual.evidence.some(e => e.observation.kind === 'visual'), false);
  } finally { await f.close(); }
});

test('same identity with new facts remains a conflict candidate until resolved', async () => {
  const f = fixture();
  try {
    await f.memory.ingest(event(f.s)); await f.memory.runNext();
    const revised = source('Use item access instead of tree access.', 'conflict'); f.sources.add(scope, revised);
    await f.memory.ingest(event(revised, 2)); await f.memory.runNext();
    const list = (await f.memory.list(scope)).items;
    assert.equal(list.filter(m => m.state === 'published').length, 1);
    const conflict = list.find(m => m.state === 'candidate')!;
    assert.equal(conflict.decision, 'identity_conflict_pending'); assert.equal(conflict.conflictsWith?.length, 1);
  } finally { await f.close(); }
});

test('preferences cannot cross subjects and repeated lineage is not independent evidence', () => {
  const s = source(); s.evidence.push({ kind: 'preference', status: 'pass', subject: 'alice' });
  const c = { ...candidate(s), kind: 'preference' as const };
  assert.equal(qualification(c, { ...scope, audience: 'personal', subjectId: 'alice' }, [s]), 'qualified');
  assert.equal(qualification(c, { ...scope, audience: 'personal', subjectId: 'bob' }, [s]), 'preference_unconfirmed');
  assert.equal(qualification({ ...candidate(s), kind: 'procedure', generalized: true }, scope, [s, { ...s }]), 'independent_evidence_missing');
});
