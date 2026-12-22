// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_THRESHOLDS, applyIntentToPatchFit, assertEvidenceProfile, createArchitecturalPatch, evaluateLocalEdit, evaluatePatch, fitBezierPatch, freezeProfile, patchJacobian,
  requestParameter, reviseIntent, reviseProfile, validateIntent, type IntentRevision, type PatchFitInput } from '../src/core/index.js';

const domain = { topologyRevision: 'roof-t1', objectiveRevision: 'mesh-fit-1', correspondenceRevision: 'uv-1' };
const original = createArchitecturalPatch({ kind: 'roof', span: 20, depth: 10, rise: 2 }, domain);
/** The original generated mesh: the entrance edge (v=0) sits at z=0. */
function meshFit(): PatchFitInput {
  const samples = [];
  for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) samples.push({ u: i / 10, v: j / 10, target: evaluatePatch(original, i / 10, j / 10), weight: 1 });
  const bounds = original.points.flatMap(p => [[p[0], p[0]], [p[1], p[1]], [-10, 10]] as [number, number][]);
  return { patch: original, samples, bounds, maxIterations: 3000, tolerance: 1e-12 };
}
const intent: IntentRevision = {
  revision: 'raise-entrance-1', parentRevision: 'original-1', partId: 'roof', note: '入口抬高 1.5 m，远端支座不动',
  editRegions: [{ uMin: 0.25, uMax: 0.75, vMin: 0, vMax: 0.3 }], targets: [{ id: 'entrance', u: 0.5, v: 0, point: [10, 0, 1.5] }],
  protectedAnchors: [{ id: 'remote-support-a', u: 0, v: 1 }, { id: 'remote-support-b', u: 1, v: 1 }], protectedRegions: [],
  parameterDomains: { entranceHeight: { min: 0, max: 3, unit: 'm' } },
};
const profile = freezeProfile({ id: 'local-edit', version: 1, unit: 'm', referenceRevision: 'roof-mesh-1', intentRevision: intent.revision, topology: 'open-shell', scale: 'measured',
  thresholds: { ...DEFAULT_THRESHOLDS }, sampling: { count: 64, seed: 1 }, silhouette: { axis: 'z', resolution: 32 }, openings: [], dimensions: [], anchors: [], sections: [] });

test('raising the entrance reaches the new target, keeps remote supports, and is not fitted back to the original mesh', () => {
  const edited = applyIntentToPatchFit(meshFit(), intent);
  assert.ok(edited.droppedReferenceSamples > 0, 'reference samples inside the edit region are superseded');
  assert.equal(edited.fixedCoordinates, 6, 'both corner supports are hard constraints');
  assert.notEqual(edited.fit.patch.objectiveRevision, original.objectiveRevision);
  assert.throws(() => patchJacobian(edited.fit.patch, 0.5, 0.5, domain), /derivative_domain_stale/, 'old objective derivatives are not reused');
  const fitted = fitBezierPatch(edited.fit, 'analytic-gradient');
  const result = evaluateLocalEdit({ profile, intent, baseline: (u, v) => evaluatePatch(original, u, v), candidate: (u, v) => evaluatePatch(fitted.patch, u, v), candidateId: 'edited' });
  assert.equal(result.passed, true, JSON.stringify(result.metrics));
  assert.deepEqual(evaluatePatch(fitted.patch, 0, 1), evaluatePatch(original, 0, 1));
  assert.deepEqual(evaluatePatch(fitted.patch, 1, 1), evaluatePatch(original, 1, 1));

  // Control: adding the edit as one more sample among the original mesh data lets the optimizer undo it.
  const naive = meshFit(); naive.samples.push({ u: 0.5, v: 0, target: [10, 0, 1.5], weight: 1 });
  const undone = fitBezierPatch(naive, 'analytic-gradient');
  const naiveResult = evaluateLocalEdit({ profile, intent, baseline: (u, v) => evaluatePatch(original, u, v), candidate: (u, v) => evaluatePatch(undone.patch, u, v), candidateId: 'naive' });
  assert.ok(evaluatePatch(undone.patch, 0.5, 0)[2] < 0.5, 'original mesh pulls the entrance back down');
  assert.deepEqual(naiveResult.failures, ['edit.entrance']);
});

test('parameter domains reject rather than clamp, and intent revisions are append-only and consistent', () => {
  assert.deepEqual(requestParameter(intent, 'entranceHeight', 2), { accepted: true, name: 'entranceHeight', value: 2, intentRevision: intent.revision });
  const refused = requestParameter(intent, 'entranceHeight', 4);
  assert.equal(refused.accepted, false); assert.equal(!refused.accepted && refused.proposal.kind, 'representation-change');
  assert.equal(requestParameter(intent, 'undeclared', 1).accepted, false);
  const next = reviseIntent(intent, { ...intent, revision: 'raise-entrance-2', note: '再抬高', targets: [{ id: 'entrance', u: 0.5, v: 0, point: [10, 0, 2] }] });
  assert.equal(next.parentRevision, intent.revision); assert.equal(intent.targets[0].point[2], 1.5);
  assert.throws(() => validateIntent({ ...intent, protectedAnchors: [{ id: 'inside', u: 0.5, v: 0.1 }] }), /protected_anchor_in_edit_region/);
  assert.throws(() => validateIntent({ ...intent, targets: [{ id: 'outside', u: 0.9, v: 0.9, point: [0, 0, 0] }] }), /edit_target_outside_region/);
});

test('changing a tolerance after a failed evaluation creates a new profile; the old evidence is not relabeled', () => {
  const edited = fitBezierPatch({ ...applyIntentToPatchFit(meshFit(), intent).fit, maxIterations: 3 }, 'analytic-gradient');
  const strict = reviseProfile(profile, { thresholds: { ...profile.thresholds, editTolerance: 1e-6 } });
  const failed = evaluateLocalEdit({ profile: strict, intent, baseline: (u, v) => evaluatePatch(original, u, v), candidate: (u, v) => evaluatePatch(edited.patch, u, v), candidateId: 'short-run' });
  assert.equal(failed.passed, false);
  const loose = reviseProfile(strict, { thresholds: { ...strict.thresholds, editTolerance: 0.5 } });
  const passed = evaluateLocalEdit({ profile: loose, intent, baseline: (u, v) => evaluatePatch(original, u, v), candidate: (u, v) => evaluatePatch(edited.patch, u, v), candidateId: 'short-run' });
  assert.equal(passed.passed, true); assert.notEqual(passed.profileHash, failed.profileHash); assert.equal(passed.profileVersion, 3);
  assert.throws(() => assertEvidenceProfile(failed, loose), /evidence_profile_mismatch/);
  assert.equal(failed.passed, false, 'prior evidence stays failed');
  assert.throws(() => evaluateLocalEdit({ profile: reviseProfile(profile, { intentRevision: 'other' }), intent, baseline: () => [0, 0, 0], candidate: () => [0, 0, 0], candidateId: 'x' }), /profile_intent_mismatch/);
});
