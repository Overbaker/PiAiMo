// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertContract } from '@aimo/contracts';
import type { Artifact, ArtifactRef, DesignAnalysisDatasetCreate } from '@aimo/contracts';
import type { Actor } from '../src/auth.js';
import { DesignAnalysis } from '../src/design-workflows/analysis.js';
import { Store, CloudError, bytesHash } from '../src/store.js';
const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const source = { artifactId: '11111111-1111-4111-8111-111111111111', version: 1 };
function input(overrides: Partial<DesignAnalysisDatasetCreate> = {}): DesignAnalysisDatasetCreate {
  return { clientRequestId: 'dataset', title: 'Area', evidenceKind: 'calculated', sourceRefs: [{ sourceModelRef: source }], producer: { name: 'solver', version: '1', method: 'area', methodVersion: '1' }, conditions: { scenario: 'baseline', parameters: { weather: 'clear' }, inclusionRules: 'gross' }, fields: [{ fieldId: 'area', quantity: 'area', unit: 'm2', values: [10, 20], quality: ['valid', 'valid'] }], coordinateFrame: { system: 'model_3d', unit: 'm', dimension: 3 }, spatialMapping: { kind: 'object_ids', ids: ['a', 'b'] }, ...overrides };
}
function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-analysis-')); let store = new Store(directory, true);
  const allowed = new Set(['project.one', 'project.two']);
  const authorize = (_actor: Actor, projectId: string) => { if (!allowed.has(projectId)) throw new CloudError(403, 'project_forbidden', 'auth', 'Forbidden'); };
  const artifact = (ref: ArtifactRef): Artifact => { const value = store.get<Artifact>('artifact', `${ref.artifactId}:${ref.version}`); if (!value) throw new CloudError(404, 'artifact_missing', 'storage', 'Missing'); authorize(actor, value.projectId); return value; };
  const path = (ref: ArtifactRef) => join(directory, `source-${ref.artifactId}-${ref.version}.bin`);
  const artifacts = { authorize: (_actor: Actor, ref: ArtifactRef) => artifact(ref), path };
  const create = () => new DesignAnalysis(store, authorize, artifacts); let analysis = create();
  const bytes = Buffer.from('exact source model bytes');
  writeFileSync(path(source), bytes);
  store.put('artifact', `${source.artifactId}:1`, { ...source, projectId: 'project.one', availability: 'available', size: bytes.length, contentHash: bytesHash(bytes) });
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { get analysis() { return analysis; }, get store() { return store; }, allowed, path, reopen() { store.close(); store = new Store(directory); analysis = create(); } };
}
function metric(state: ReturnType<typeof setup>, datasetId: string, key = 'metric') { return state.analysis.saveMetric(actor, 'project.one', { clientRequestId: key, datasetId, fieldId: 'area', statistic: 'sum', inclusionRules: 'gross' }); }

test('dataset, metric and render survive restart; recoloring changes only render and conditions stale retained values', t => {
  const s = setup(t), view = s.analysis.saveDataset(actor, 'project.one', input()), datasetId = view.dataset.datasetId;
  assertContract('DesignAnalysisDatasetView', view);
  const m = metric(s, datasetId); assert.equal(m.metric.value, 30); assertContract('DesignAnalysisMetricView', m);
  const r = s.analysis.saveRender(actor, 'project.one', { clientRequestId: 'render', datasetId, fieldId: 'area', style: { legend: { palette: 'red', min: 0, max: 30 } } });
  const changed = s.analysis.updateRender(actor, 'project.one', r.render.renderId, { expectedRevision: 0, style: { legend: { palette: 'blue', min: 0, max: 40 } } });
  assert.equal(changed.render.revision, 1); assert.equal(changed.requiresCalculation, false); assertContract('DesignAnalysisRenderView', changed);
  assert.deepEqual(s.analysis.readDataset(actor, 'project.one', datasetId), view);
  s.analysis.updateConditions(actor, 'project.one', datasetId, { expectedRevision: 0, conditions: { ...view.dataset.conditions, parameters: { weather: 'cloudy' } } });
  assert.equal(s.analysis.readMetric(actor, 'project.one', m.metric.metricId).stale, true);
  assert.equal(s.analysis.readRender(actor, 'project.one', r.render.renderId).requiresCalculation, true);
  s.reopen(); assert.equal(s.analysis.readMetric(actor, 'project.one', m.metric.metricId).metric.value, 30);
  assert.deepEqual(s.analysis.readDataset(actor, 'project.one', datasetId).dataset, view.dataset);
  assert.equal(s.analysis.readRender(actor, 'project.one', r.render.renderId).render.style.legend.palette, 'blue');
  assert.equal(s.store.all('execution').length, 0); assert.equal(s.store.all('run').length, 0);
});

test('exact sources, project boundaries and revoked permissions fail closed', t => {
  const s = setup(t), view = s.analysis.saveDataset(actor, 'project.one', input());
  assert.throws(() => s.analysis.readDataset(actor, 'project.two', view.dataset.datasetId), denied('analysis_not_found'));
  assert.throws(() => s.analysis.saveDataset(actor, 'project.two', input()), denied('analysis_source_forbidden'));
  assert.throws(() => s.analysis.saveDataset(actor, 'project.one', input({ sourceRefs: [{ sourceModelRef: { ...source, version: 2 } }] })), denied('analysis_request_conflict'));
  assert.throws(() => s.analysis.saveDataset(actor, 'project.one', input({ clientRequestId: 'new', sourceRefs: [{ sourceModelRef: { ...source, version: 2 } }] })), denied('artifact_missing'));
  assert.throws(() => s.analysis.saveDataset(actor, 'project.one', input({ clientRequestId: 'unpinned', sourceRefs: [{ sourceModelRef: { ...source, version: 0 } }] })), denied('workflow_invalid_contract'));
  s.allowed.delete('project.one'); assert.throws(() => s.analysis.readDataset(actor, 'project.one', view.dataset.datasetId), denied('project_forbidden'));
});

test('idempotency, revision CAS and transaction rollback preserve immutable evidence', t => {
  const s = setup(t), view = s.analysis.saveDataset(actor, 'project.one', input());
  assert.deepEqual(s.analysis.saveDataset(actor, 'project.one', input()), view);
  assert.throws(() => s.analysis.saveDataset(actor, 'project.one', input({ title: 'conflict' })), denied('analysis_request_conflict'));
  assert.throws(() => s.analysis.updateConditions(actor, 'project.one', view.dataset.datasetId, { expectedRevision: 5, conditions: view.dataset.conditions }), denied('analysis_stale'));
  const put = s.store.put.bind(s.store);
  s.store.put = (bucket, key, value) => { if (bucket === 'design_analysis_request') throw Error('failure'); put(bucket, key, value); };
  try { assert.throws(() => metric(s, view.dataset.datasetId), /failure/); } finally { s.store.put = put; }
  assert.equal(s.store.all('design_analysis_metric').length, 0);
  assert.equal(metric(s, view.dataset.datasetId).metric.value, 30);
});

test('unit normalization is explicit and never masks differing rules, conditions or producers', t => {
  const s = setup(t), a = s.analysis.saveDataset(actor, 'project.one', input());
  const b = s.analysis.saveDataset(actor, 'project.one', input({ clientRequestId: 'cm', fields: [{ fieldId: 'area', quantity: 'area', unit: 'cm2', values: [100000, 200000], quality: ['valid', 'valid'] }] }));
  const am = metric(s, a.dataset.datasetId), bm = metric(s, b.dataset.datasetId, 'cm');
  const request = { leftMetricId: am.metric.metricId, rightMetricId: bm.metric.metricId };
  assert.deepEqual(s.analysis.compareMetrics(actor, 'project.one', request).reasons, ['unit_mismatch']);
  const comparison = s.analysis.compareMetrics(actor, 'project.one', { ...request, normalization: { targetUnit: 'm2' } });
  assertContract('DesignAnalysisComparison', comparison); assert.equal(comparison.comparable, true); assert.equal(comparison.verified, false); assert.equal(comparison.normalized!.right, 30);
  const c = s.analysis.saveDataset(actor, 'project.one', input({ clientRequestId: 'weather', conditions: { ...input().conditions, scenario: 'summer' } }));
  const cm = metric(s, c.dataset.datasetId, 'weather');
  assert.equal(s.analysis.compareMetrics(actor, 'project.one', { ...request, rightMetricId: cm.metric.metricId, normalization: { targetUnit: 'm2' } }).comparable, false);
  assert.throws(() => s.analysis.saveMetric(actor, 'project.one', { clientRequestId: 'wrong', datasetId: a.dataset.datasetId, fieldId: 'area', statistic: 'sum', inclusionRules: 'net' }), denied('analysis_rules_mismatch'));
});

test('illustrations and image-only outputs cannot become numeric metric evidence', t => {
  const s = setup(t);
  for (const evidenceKind of ['illustrative', 'image_only'] as const) {
    const v = s.analysis.saveDataset(actor, 'project.one', input({ clientRequestId: evidenceKind, evidenceKind, fields: [], imageRef: source, spatialMapping: { kind: 'none', ids: [] } }));
    assert.throws(() => metric(s, v.dataset.datasetId, evidenceKind), denied('analysis_metric_unavailable'));
    const render = s.analysis.saveRender(actor, 'project.one', { clientRequestId: evidenceKind, datasetId: v.dataset.datasetId, style: { legend: { palette: 'gray', min: 0, max: 1 } } });
    assert.equal(render.render.evidenceKind, evidenceKind);
  }
  assert.throws(() => s.analysis.saveDataset(actor, 'project.one', input({ evidenceKind: 'illustrative', imageRef: source })), denied('analysis_evidence_invalid'));
});

test('quality, missing values, spatial mapping and numeric overflow are guarded', t => {
  const s = setup(t);
  const fields = (values: Array<number | null>, quality: Array<'valid' | 'missing' | 'suspect'>) => [{ fieldId: 'area', quantity: 'area', unit: 'm2', values, quality }];
  assert.throws(() => s.analysis.saveDataset(actor, 'project.one', input({ fields: fields([null, 1], ['valid', 'valid']) })), denied('analysis_quality_invalid'));
  assert.throws(() => s.analysis.saveDataset(actor, 'project.one', input({ spatialMapping: { kind: 'object_ids', ids: ['a'] } })), denied('analysis_mapping_invalid'));
  const suspect = s.analysis.saveDataset(actor, 'project.one', input({ clientRequestId: 'suspect', fields: fields([1, 2], ['suspect', 'valid']) }));
  assert.throws(() => metric(s, suspect.dataset.datasetId), denied('analysis_quality_unresolved'));
  const missing = s.analysis.saveDataset(actor, 'project.one', input({ clientRequestId: 'missing', fields: fields([null, 2], ['missing', 'valid']) }));
  const m = metric(s, missing.dataset.datasetId, 'missing'); assert.equal(m.metric.missingCount, 1);
  assert.equal(s.analysis.compareMetrics(actor, 'project.one', { leftMetricId: m.metric.metricId, rightMetricId: m.metric.metricId }).comparable, false);
  const overflow = s.analysis.saveDataset(actor, 'project.one', input({ clientRequestId: 'overflow', fields: fields([1e308, 1e308], ['valid', 'valid']) }));
  assert.throws(() => metric(s, overflow.dataset.datasetId, 'overflow'), denied('analysis_numeric_overflow'));
});

test('source bytes changed behind available metadata cannot become new analysis evidence', t => {
  const s = setup(t);
  const saved = s.analysis.saveDataset(actor, 'project.one', input());
  writeFileSync(s.path(source), 'tampered source model bytes');
  assert.throws(() => s.analysis.saveDataset(actor, 'project.one', input({ clientRequestId: 'after-tamper' })), denied('analysis_source_changed'));
  rmSync(s.path(source));
  assert.throws(() => s.analysis.saveDataset(actor, 'project.one', input({ clientRequestId: 'after-delete' })), denied('analysis_source_changed'));
  // Evidence already recorded stays readable as history; only new evidence is refused.
  assert.equal(s.analysis.readDataset(actor, 'project.one', saved.dataset.datasetId).dataset.contentHash, saved.dataset.contentHash);
});
