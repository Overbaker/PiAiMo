// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract, assertTaskEvidenceScope, assertTaskEvidenceCursor } from '../src/index.js';
import type { TaskInvestigationSnapshot, TaskEvidenceCursor } from '../src/index.js';

const hash = 'sha256:' + 'a'.repeat(64);
const ref = { artifactId: 'source', version: 1 };
const target = { kind: 'host_selector' as const, deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: '22222222-2222-4222-8222-222222222222', targetGeneration: 1 };
function snapshot(): TaskInvestigationSnapshot {
  return { schemaVersion: 'aimo/task-snapshot/v1', snapshotId: 'snapshot', projectId: 'project', targetRef: 'target', target,
    epoch: 'epoch', contentVersion: 'revision:20', freshness: 'current', startedAt: '2026-09-16T04:00:00Z', observedAt: '2026-09-16T04:00:01Z', queryHash: hash, units: 'Meters', tolerance: 0.001,
    sections: [{ key: 'source', section: 'profiles', selectors: { objectIds: ['source-object'] }, summary: 'Source profile observed',
      coverage: { status: 'complete', matched: 1, returned: 1, omitted: 0, completeWithinQuery: true, missing: [] },
      rows: [{ objectId: 'source-object', sourceRef: ref, pointer: '/objects/0', facts: { width: 8.9, closed: true, origin: [1, 2, 3] } }] }], evidenceRefs: [ref], warnings: [], continuation: null };
}

test('investigation request is bounded and rejects duplicate sections, source code and unknown fields', () => {
  const req = { schemaVersion: 'aimo/task-investigation/v1', targetRef: 'target', sections: [{ key: 'doc', section: 'document' }] };
  assertContract('TaskInvestigationRequest', req);
  for (const changed of [{ ...req, code: 'mutate()' }, { ...req, maxObjects: 65 }, { ...req, sections: Array(9).fill(req.sections[0]) }, { ...req, sections: [...req.sections, ...req.sections] }]) {
    assert.throws(() => assertContract('TaskInvestigationRequest', changed));
  }
});

test('complete, partial and unknown sections preserve honest query coverage', () => {
  const full = snapshot(); assertContract('TaskInvestigationSnapshot', full);
  const partial = snapshot(); partial.sections[0]!.coverage = { status: 'partial', matched: 100, returned: 1, omitted: 99, completeWithinQuery: false, missing: ['remaining objects'] };
  assertContract('TaskInvestigationSnapshot', partial);
  const unknown = snapshot(); unknown.sections[0]!.rows = []; unknown.sections[0]!.coverage = { status: 'unsupported', matched: null, returned: 0, omitted: null, completeWithinQuery: false, missing: ['non-planar source'] };
  assertContract('TaskInvestigationSnapshot', unknown);
  for (const change of [
    (s: TaskInvestigationSnapshot) => { s.sections[0]!.coverage.omitted = 2; },
    (s: TaskInvestigationSnapshot) => { s.sections[0]!.coverage.missing = ['not surveyed']; },
    (s: TaskInvestigationSnapshot) => { s.sections[0]!.rows = []; },
    (s: TaskInvestigationSnapshot) => { s.evidenceRefs = []; },
    (s: TaskInvestigationSnapshot) => { s.observedAt = '2026-09-15T00:00:00Z'; },
    (s: TaskInvestigationSnapshot) => { s.contentVersion = null; },
  ]) { const bad = snapshot(); change(bad); assert.throws(() => assertContract('TaskInvestigationSnapshot', bad)); }
});

test('summary budget is UTF-8 bytes and shared across sections', () => {
  const large = snapshot(); large.sections = Array.from({ length: 8 }, (_, i) => ({ ...large.sections[0]!, key: 's' + i, summary: '中'.repeat(2000) }));
  assert.throws(() => assertContract('TaskInvestigationSnapshot', large), /budget/);
  const many = snapshot(); many.sections = Array.from({ length: 2 }, (_, i) => ({ ...many.sections[0]!, key: 's' + i, rows: Array.from({ length: 33 }, (_, j) => ({ ...many.sections[0]!.rows[0]!, objectId: 'o' + j })), coverage: { status: 'complete', matched: 33, returned: 33, omitted: 0, completeWithinQuery: true, missing: [] } }));
  assert.throws(() => assertContract('TaskInvestigationSnapshot', many), /budget/);
});

test('shape validation cannot authorize foreign, revoked or stale evidence', () => {
  const value = assertContract<TaskInvestigationSnapshot>('TaskInvestigationSnapshot', snapshot());
  const seen: string[] = [];
  const scope = { projectId: 'project', targetRef: 'target', authorizeArtifact: (r: typeof ref) => { seen.push(r.artifactId); }, current: { target, epoch: 'epoch', contentVersion: 'revision:20' } };
  assertTaskEvidenceScope(value, scope); assert.deepEqual(seen, ['source']);
  assert.throws(() => assertTaskEvidenceScope(value, { ...scope, projectId: 'foreign' }), /authorized/);
  assert.throws(() => assertTaskEvidenceScope(value, { ...scope, authorizeArtifact: () => { throw new Error('revoked'); } }), /revoked/);
  for (const current of [{ ...scope.current, contentVersion: 'revision:21' }, { ...scope.current, epoch: 'reconnected' }, { ...scope.current, target: { ...target, documentId: '33333333-3333-4333-8333-333333333333' } }]) {
    assert.throws(() => assertTaskEvidenceScope(value, { ...scope, current }), /stale/);
  }
  const historical = { ...value, freshness: 'historical' as const, contentVersion: null, epoch: null };
  assertContract('TaskInvestigationSnapshot', historical);
  assertTaskEvidenceScope(historical, { projectId: 'project', targetRef: 'target', authorizeArtifact: scope.authorizeArtifact });
  assert.throws(() => assertTaskEvidenceScope(historical, scope), /stale/);
});

test('continuation binds server snapshot, query, offset and expiry', () => {
  const cursor = assertContract<TaskEvidenceCursor>('TaskEvidenceCursor', { schemaVersion: 'aimo/task-cursor/v1', snapshotId: 'snapshot', snapshotHash: hash, queryHash: hash, nextOffset: 64, expiresAt: '2026-09-16T04:01:00Z' });
  const stored = { ...cursor, now: '2026-09-16T04:00:00Z' };
  assertTaskEvidenceCursor(cursor, stored);
  for (const bad of [{ ...cursor, nextOffset: 0 }, { ...cursor, queryHash: 'sha256:' + 'b'.repeat(64) }, { ...cursor, expiresAt: '2027-09-16T04:01:00Z' }]) assert.throws(() => assertTaskEvidenceCursor(bad, stored), /stored/);
  assert.throws(() => assertTaskEvidenceCursor(cursor, { ...stored, now: cursor.expiresAt }), /expired/);
});

test('inline output distinguishes partial, lost source and native metadata without claiming image delivery', () => {
  const result = { schemaVersion: 'aimo/task-result/v1', executionId: 'execution', status: 'complete', summary: 'ok', prints: [], warnings: [], evidenceRefs: [ref], imageRefs: [], omittedBytes: 0, continuation: null };
  assertContract('TaskInlineResult', result);
  assertContract('TaskInlineResult', { ...result, status: 'partial', omittedBytes: 100 });
  assertContract('TaskInlineResult', { ...result, status: 'source_output_lost', omittedBytes: null, warnings: ['Host discarded output before transfer.'] });
  const nativeFile = { artifactRef: ref, name: 'result.3dm', mediaType: 'application/octet-stream', size: 155000000, contentHash: hash };
  assertContract('TaskInlineResult', { ...result, status: 'metadata_only', nativeFile });
  for (const bad of [{ ...result, omittedBytes: 10 }, { ...result, nativeFile }, { ...result, imageRefs: [{ artifactId: 'foreign', version: 1 }] }, { ...result, status: 'source_output_lost' }, { ...result, imageDelivered: true }]) assert.throws(() => assertContract('TaskInlineResult', bad));
});

test('unresolved effects cannot promote caller claims and ready plans cannot hide gaps', () => {
  const effect = { schemaVersion: 'aimo/task-effects/v1', kind: 'unknown', basis: 'unresolved' };
  assertContract('TaskEffectEvidence', effect);
  assert.throws(() => assertContract('TaskEffectEvidence', { ...effect, kind: 'query' }), /unknown/);
  assert.throws(() => assertContract('TaskEffectEvidence', { ...effect, basis: 'observed_operation', kind: 'query' }), /provenance/);
  assertContract('TaskEffectEvidence', { ...effect, basis: 'observed_operation', kind: 'query', operationName: 'query_objects', operationVersion: '1.0.0', catalogHash: hash });
  const plan = { schemaVersion: 'aimo/task-evidence/v1', stepId: 'step', inputEvidenceRefs: [], readiness: 'ready', missing: [], expectedOutputs: ['inventory'], checks: ['units confirmed'] };
  assertContract('TaskPlanEvidence', plan);
  assert.throws(() => assertContract('TaskPlanEvidence', { ...plan, missing: ['units'] }), /missing/);
  assert.throws(() => assertContract('TaskPlanEvidence', { ...plan, readiness: 'stale' }), /gap/);
});
