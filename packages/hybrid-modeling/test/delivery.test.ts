// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_THRESHOLDS, buildHybridResult, createArchitecturalPatch, decodeGlb, deliverRoof, evaluateGeometry, freezeProfile, patchMesh, reopenAndEdit, verifyDelivery, type IntentRevision } from '../src/core/index.js';
import { createRoofRealizer, realizeRoof } from '../src/adapters/index.js';
import { HybridModuleRegistry } from '../src/core/index.js';
import { context, input } from './helpers.js';

const intent: IntentRevision = { revision: 'roof-intent-1', parentRevision: null, partId: 'roof', note: 'rise editable, supports fixed', editRegions: [], targets: [],
  protectedAnchors: [{ id: 'support-a', u: 0, v: 0 }, { id: 'support-b', u: 1, v: 0 }, { id: 'support-c', u: 0, v: 1 }, { id: 'support-d', u: 1, v: 1 }], protectedRegions: [],
  parameterDomains: { rise: { min: 0.5, max: 8, unit: 'm' }, span: { min: 10, max: 40, unit: 'm' }, depth: { min: 6, max: 30, unit: 'm' } } };
const domains = { span: { min: 10, max: 40 }, depth: { min: 6, max: 30 }, rise: { min: 0.5, max: 8 } };

test('delivery keeps program, dependencies, preview and protected anchors; reopen-and-edit is a traceable child version', () => {
  const realization = realizeRoof({ span: 24, depth: 18, rise: 3 }, domains, { topologyRevision: 'roof-t1', objectiveRevision: 'o', correspondenceRevision: 'c' });
  const first = deliverRoof({ partId: 'roof', intent, values: { span: 24, depth: 18, rise: 3 }, programHash: realization.candidate.evaluatorHash, dependencies: ['asset:survey@1#sha256:' + 'a'.repeat(64)], topologyRevision: 'roof-t1' });
  verifyDelivery(first.version, first.glb);
  const preview = decodeGlb(first.glb), expected = patchMesh(createArchitecturalPatch({ kind: 'roof', span: 24, depth: 18, rise: 3 }, { topologyRevision: 'roof-t1', objectiveRevision: 'o', correspondenceRevision: 'c' }));
  assert.equal(preview.indices.length, expected.indices.length); preview.positions.forEach((x, i) => assert.ok(Math.abs(x - expected.positions[i]) < 1e-5));
  const raised = reopenAndEdit(first, intent, 'rise', 4.5, 1e-9);
  assert.equal(raised.version.parent, first.version.version); assert.equal(raised.version.report.passed, true); assert.equal(raised.version.report.protectedMaxDrift, 0);
  assert.equal(raised.version.programHash, first.version.programHash); assert.deepEqual(raised.version.dependencies, first.version.dependencies);
  assert.notEqual(raised.version.preview.hash, first.version.preview.hash); verifyDelivery(raised.version, raised.glb);
  const wider = reopenAndEdit(first, intent, 'span', 30, 1e-9);
  assert.equal(wider.version.report.passed, false, 'moving protected supports is reported, not hidden');
  assert.throws(() => reopenAndEdit(first, intent, 'rise', 12, 1e-9), /parameter_out_of_domain/);
  assert.throws(() => verifyDelivery({ ...first.version, values: { ...first.version.values, rise: 9 } }), /delivery_tampered/);
  assert.throws(() => verifyDelivery(first.version, raised.glb), /delivery_preview_mismatch/);
});

test('roof realization is a parameter-program request with declared domains and no host execution', async () => {
  const r = realizeRoof({ span: 24, depth: 18, rise: 3 }, domains, { topologyRevision: 'roof-t1', objectiveRevision: 'o', correspondenceRevision: 'c' });
  for (const name of ['span', 'depth', 'rise']) assert.ok(r.template.includes(`{{aimo:${name}}}`));
  assert.ok(r.template.includes('Script_Instance : CSharpScriptInstance') && r.template.includes('NurbsSurface.Create(3, false, 3, 3, 3, 3)'));
  assert.equal(r.candidate.hostExecution, 'not_run'); assert.equal(r.lane, 'CSharpCode');
  assert.throws(() => realizeRoof({ span: 24, depth: 18, rise: 9 }, domains, { topologyRevision: 't', objectiveRevision: 'o', correspondenceRevision: 'c' }), /parameter_out_of_domain/);
  const registry = new HybridModuleRegistry(); registry.register(createRoofRealizer()); registry.select('shape.realize', { moduleId: 'rhino-roof-realizer', version: '1', config: {} });
  const output = await registry.bind('shape.realize', { ...input(), schema: 'roof-realize/v1', assets: [], payload: { values: { span: 24, depth: 18, rise: 3 }, domains } }).execute(context());
  assert.deepEqual(output.diagnostics, ['candidate_not_executed']);
});

test('a partially editable result is never reported as fully parametric, even when geometry passes', () => {
  const mesh = patchMesh(createArchitecturalPatch({ kind: 'roof', span: 24, depth: 18, rise: 3 }, { topologyRevision: 't', objectiveRevision: 'o', correspondenceRevision: 'c' }));
  const profile = freezeProfile({ id: 'p', version: 1, unit: 'm', referenceRevision: 'r', intentRevision: 'i', topology: 'independent-parts', scale: 'measured', thresholds: { ...DEFAULT_THRESHOLDS },
    sampling: { count: 64, seed: 1 }, silhouette: { axis: 'z', resolution: 32 }, openings: [], dimensions: [], anchors: [], sections: [] });
  const evaluation = evaluateGeometry(profile, mesh, mesh, 'c1'); assert.equal(evaluation.passed, true);
  const common = { title: 'Pavilion', assemblyRevision: 'a2', intentRevision: 'i', previews: { reference: null, current: null }, convergence: [{ round: 1, score: 0.2 }, { round: 2, score: 0.01 }],
    candidates: [], stop: { reason: 'target_met', usage: { solverIterations: 40 } }, provenance: { sources: ['asset:survey'], generator: null, bypass: true }, evaluation, profileUnit: 'm' };
  const roofPart = { partId: 'roof', label: '屋盖', required: true, representation: 'differentiable' as const, derivative: 'analytic' as const, residualMesh: false,
    parameters: [{ name: 'rise', value: 3, unit: 'm', min: 0.5, max: 8, affects: ['roof'] }], unmet: [], metrics: [] };
  const partial = buildHybridResult({ ...common, parts: [roofPart, { ...roofPart, partId: 'ornament', label: '装饰', representation: 'mesh', derivative: 'none', residualMesh: true, parameters: [] }] });
  assert.equal(partial.status, 'partial'); assert.equal(partial.fullyParametric, false); assert.deepEqual(partial.unmet, ['ornament:required_edit_capability_missing']);
  const optionalDetail = buildHybridResult({ ...common, parts: [roofPart, { ...roofPart, partId: 'ornament', label: '装饰', required: false, representation: 'mesh', derivative: 'none', residualMesh: true, parameters: [] }] });
  assert.equal(optionalDetail.status, 'complete'); assert.equal(optionalDetail.fullyParametric, true);
});
