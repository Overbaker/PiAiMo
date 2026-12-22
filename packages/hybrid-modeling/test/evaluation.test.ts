// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_THRESHOLDS, assertEvidenceProfile, createArchitecturalPatch, evaluateGeometry, freezeProfile, gridMesh, patchMesh, reviseProfile, surfaceDistance, type EvaluationProfileDefinition, type MeshData } from '../src/core/index.js';
import { SAMPLES, combined, defaults, sampleProfile } from '../src/benchmarks/samples.js';

const domain = { topologyRevision: 't1', objectiveRevision: 'o1', correspondenceRevision: 'c1' };
const roof = (span = 24) => createArchitecturalPatch({ kind: 'roof', span, depth: 18, rise: 3 }, domain);
function profile(extra: Partial<EvaluationProfileDefinition> = {}) {
  return freezeProfile({ id: 'roof-eval', version: 1, unit: 'm', referenceRevision: 'ref-1', intentRevision: 'i1', topology: 'open-shell', scale: 'measured',
    thresholds: { ...DEFAULT_THRESHOLDS }, sampling: { count: 256, seed: 3 }, silhouette: { axis: 'z', resolution: 64 }, openings: [], dimensions: [{ id: 'span', axis: 'x', expected: 24 }],
    anchors: [[0, 0], [24, 0], [0, 18], [24, 18]].map(([x, y], i) => ({ id: 'support-' + i, point: [x, y, 0] as [number, number, number] })), sections: [{ id: 'mid', axis: 'x', offset: 12 }], ...extra });
}

test('identical geometry passes every frozen check and the profile is content-addressed', () => {
  const p = profile(), result = evaluateGeometry(p, patchMesh(roof()), patchMesh(roof()), 'same');
  assert.equal(result.passed, true, JSON.stringify(result.failures));
  assert.equal(result.profileHash, p.hash);
  assert.ok(result.metrics.some(m => m.kind === 'surface-mean' && m.gating === false), 'mean is reported but never gates');
  assert.throws(() => evaluateGeometry({ ...p, thresholds: { ...p.thresholds, surfaceP95Ratio: 1 } }, patchMesh(roof()), patchMesh(roof()), 'x'), /profile_tampered/);
});

test('a misplaced support fails its anchor although the average surface error is small', () => {
  const moved = structuredClone(roof()); moved.points[0] = [0.6, 0, 0];
  const reference = patchMesh(roof()), candidate = patchMesh(moved), p = profile();
  const d = surfaceDistance(reference, candidate, 256, 3), result = evaluateGeometry(p, reference, candidate, 'moved-support');
  assert.ok(d.mean < 0.005 * result.referenceDiagonal, `mean ${d.mean} is small`);
  assert.deepEqual(result.failures.filter(f => f.startsWith('anchor.')), ['anchor.support-0']);
  assert.equal(result.passed, false);
});

test('a closed opening fails although the mean surface distance is small', () => {
  const sample = SAMPLES.find(s => s.id === 'facade-punched-windows')!, built = sample.build(defaults(sample)), p = sampleProfile(sample, built);
  const reference = combined(built), filled: MeshData = gridMesh(20, 12, (u, v) => [u * 20, 0, v * 12]);
  const result = evaluateGeometry(p, reference, filled, 'windows-closed');
  const metric = (id: string) => result.metrics.find(m => m.id === id)!;
  assert.ok(metric('surface.mean').value <= p.thresholds.surfaceP95Ratio * result.referenceDiagonal, 'the average error alone would accept the closed facade');
  assert.deepEqual(result.failures.filter(f => f.startsWith('opening.')).length, 4, JSON.stringify(result.failures));
  assert.equal(evaluateGeometry(p, reference, reference, 'same').passed, true);
});

test('normalized scale reports ratios, and a threshold change is a new distinguishable profile', () => {
  const measured = profile(), normalized = reviseProfile(measured, { scale: 'normalized' });
  assert.notEqual(normalized.hash, measured.hash); assert.equal(normalized.version, 2);
  const r = evaluateGeometry(normalized, patchMesh(roof()), patchMesh(roof(24.3)), 'wider');
  assert.equal(r.metrics.find(m => m.id === 'surface.p95')!.unit, 'ratio');
  assert.throws(() => assertEvidenceProfile(r, measured), /evidence_profile_mismatch/);
  assert.throws(() => reviseProfile(measured, {}), /profile_unchanged/);
});
