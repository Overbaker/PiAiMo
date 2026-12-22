// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { canonicalJson } from '@aimo/contracts';
import type { ArtifactRef, DesignAnalysisDatasetCreate, DesignAnalysisDataset, DesignAnalysisDatasetView, DesignAnalysisConditionsUpdate, DesignAnalysisMetricCreate, DesignAnalysisMetric, DesignAnalysisMetricView, DesignAnalysisCompare, DesignAnalysisComparison, DesignAnalysisRenderCreate, DesignAnalysisRender, DesignAnalysisRenderView, DesignAnalysisRenderUpdate, DesignAnalysisRenderStyle } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { Artifacts } from '../artifacts.js';
import { Store, bytesHash, digest, fail, id, now } from '../store.js';
import { validateDesignSourceRef, validateCoordinateFrame, validateCoordinateTransform } from '../canvas/design-representation.js';
import { checked, stableIdentity, recordKey } from './inputs.js';

/** Immutable calculation evidence and independent mutable presentation. No execution authority. */
export class DesignAnalysis {
  constructor(private readonly store: Store, private readonly authorize: (actor: Actor, projectId: string) => void, private readonly artifacts: Pick<Artifacts, 'authorize' | 'path'>) {}

  private user(actor: Actor, projectId: string): void {
    if (actor.kind !== 'user') fail(403, 'analysis_user_required', 'auth', 'A project user session is required.');
    stableIdentity(projectId); this.authorize(actor, projectId);
  }
  private record<T extends { projectId: string }>(actor: Actor, projectId: string, bucket: string, key: string): T {
    this.user(actor, projectId); stableIdentity(key);
    const value = this.store.get<T>(bucket, key);
    if (!value || value.projectId !== projectId) fail(404, 'analysis_not_found', 'auth', 'Analysis resource is not available in this project.');
    return structuredClone(value);
  }
  private artifact(actor: Actor, projectId: string, ref: ArtifactRef, verifyBytes: boolean): void {
    const value = this.artifacts.authorize(actor, ref);
    if (value.projectId !== projectId) fail(403, 'analysis_source_forbidden', 'auth', 'Analysis sources must belong to this project.');
    if (value.availability !== 'available') fail(409, 'analysis_source_unavailable', 'conflict', 'Exact analysis source is unavailable.');
    if (!verifyBytes) return;
    // Evidence is bound to the exact bytes: metadata that still says `available` cannot stand in for changed content.
    let bytes: Buffer;
    try { bytes = readFileSync(this.artifacts.path(ref)); } catch { fail(409, 'analysis_source_changed', 'conflict', 'Exact analysis source bytes are unreadable.'); }
    if (bytes.length !== value.size || bytesHash(bytes) !== value.contentHash) fail(409, 'analysis_source_changed', 'conflict', 'Exact analysis source bytes differ from their recorded size and hash.');
  }
  private sources(actor: Actor, projectId: string, value: DesignAnalysisDatasetCreate, verifyBytes = false): void {
    for (const source of value.sourceRefs) { validateDesignSourceRef(source); this.artifact(actor, projectId, source.sourceModelRef, verifyBytes); }
    if (value.imageRef) this.artifact(actor, projectId, value.imageRef, verifyBytes);
  }
  private event(projectId: string, resourceId: string, kind: string): void {
    const sequence = (this.store.get<number>('design_analysis_event_cursor', projectId) ?? 0) + 1;
    this.store.put('design_analysis_event_cursor', projectId, sequence);
    this.store.put('design_analysis_event', recordKey(projectId, sequence), { projectId, resourceId, kind, sequence, occurredAt: now() });
  }
  private replay(projectId: string, actor: Actor, kind: string, request: { clientRequestId: string }): string | undefined {
    const key = recordKey(projectId, actor.kind === 'user' ? actor.principalId : '', kind, request.clientRequestId);
    const receipt = this.store.get<{ hash: string; resourceId: string }>('design_analysis_request', key);
    if (receipt && receipt.hash !== digest(request)) fail(409, 'analysis_request_conflict', 'conflict', 'Request identity already belongs to different content.');
    return receipt?.resourceId;
  }
  private receipt(projectId: string, actor: Actor, kind: string, request: { clientRequestId: string }, resourceId: string): void {
    this.store.put('design_analysis_request', recordKey(projectId, actor.kind === 'user' ? actor.principalId : '', kind, request.clientRequestId), { hash: digest(request), resourceId });
    this.event(projectId, resourceId, kind);
  }
  saveDataset(actor: Actor, projectId: string, request: DesignAnalysisDatasetCreate): DesignAnalysisDatasetView {
    checked('DesignAnalysisDatasetCreate', request); this.user(actor, projectId);
    return this.store.transaction(() => {
      const previous = this.replay(projectId, actor, 'dataset', request);
      if (previous) return this.readDataset(actor, projectId, previous);
      this.sources(actor, projectId, request, true); validateCoordinateFrame(request.coordinateFrame);
      if (request.transform) {
        validateCoordinateTransform(request.transform);
        if (canonicalJson(request.transform.fromFrame) !== canonicalJson(request.coordinateFrame)) fail(400, 'analysis_frame_mismatch', 'validation', 'Transform must start in the dataset coordinate frame.');
      }
      if (request.parentDatasetId) this.readDataset(actor, projectId, request.parentDatasetId);
      if (request.evidenceKind === 'calculated' ? !request.fields.length : request.fields.length > 0 || !request.imageRef) fail(400, 'analysis_evidence_invalid', 'validation', 'Calculated evidence requires fields; illustrative and image-only evidence requires an image and cannot carry calculated fields.');
      const names = new Set<string>(); let count: number | undefined;
      for (const field of request.fields) {
        if (names.has(field.fieldId) || field.values.length !== field.quality.length || (count !== undefined && count !== field.values.length)) fail(400, 'analysis_field_invalid', 'validation', 'Unique fields with aligned values, quality and sample counts are required.');
        names.add(field.fieldId); count = field.values.length;
        for (let i = 0; i < field.values.length; i++) {
          const value = field.values[i];
          if (value !== null && !Number.isFinite(value) || (value === null) !== (field.quality[i] === 'missing')) fail(400, 'analysis_quality_invalid', 'validation', 'Missing values and quality must agree; values must be finite.');
        }
      }
      const mapping = request.spatialMapping;
      if (mapping.kind === 'none' ? mapping.ids.length > 0 : count === undefined || mapping.ids.length !== count || new Set(mapping.ids).size !== mapping.ids.length) fail(400, 'analysis_mapping_invalid', 'validation', 'Spatial sample mapping must match the numeric dataset exactly.');
      const dataset: DesignAnalysisDataset = { ...structuredClone(request), projectId, datasetId: id(), contentHash: digest(request), createdAt: now(), verification: 'reported' };
      this.store.admit(); this.store.put('design_analysis_dataset', dataset.datasetId, dataset);
      this.store.put('design_analysis_conditions', dataset.datasetId, { revision: 0, conditions: dataset.conditions });
      this.receipt(projectId, actor, 'dataset', request, dataset.datasetId);
      return this.readDataset(actor, projectId, dataset.datasetId);
    });
  }
  readDataset(actor: Actor, projectId: string, datasetId: string): DesignAnalysisDatasetView {
    const dataset = this.record<DesignAnalysisDataset>(actor, projectId, 'design_analysis_dataset', datasetId);
    this.sources(actor, projectId, dataset);
    const state = this.store.require<{ revision: number; conditions: DesignAnalysisDataset['conditions'] }>('design_analysis_conditions', datasetId);
    return { dataset, conditionRevision: state.revision, currentConditions: structuredClone(state.conditions), stale: canonicalJson(dataset.conditions) !== canonicalJson(state.conditions) };
  }
  updateConditions(actor: Actor, projectId: string, datasetId: string, request: DesignAnalysisConditionsUpdate): DesignAnalysisDatasetView {
    checked('DesignAnalysisConditionsUpdate', request);
    return this.store.transaction(() => {
      const view = this.readDataset(actor, projectId, datasetId);
      if (view.conditionRevision !== request.expectedRevision) fail(409, 'analysis_stale', 'conflict', 'Analysis conditions changed.');
      if (canonicalJson(view.currentConditions) === canonicalJson(request.conditions)) return view;
      this.store.admit(); this.store.put('design_analysis_conditions', datasetId, { revision: view.conditionRevision + 1, conditions: structuredClone(request.conditions) });
      this.event(projectId, datasetId, 'conditions_changed'); return this.readDataset(actor, projectId, datasetId);
    });
  }
  saveMetric(actor: Actor, projectId: string, request: DesignAnalysisMetricCreate): DesignAnalysisMetricView {
    checked('DesignAnalysisMetricCreate', request); this.user(actor, projectId);
    return this.store.transaction(() => {
      const previous = this.replay(projectId, actor, 'metric', request); if (previous) return this.readMetric(actor, projectId, previous);
      const view = this.readDataset(actor, projectId, request.datasetId), field = view.dataset.fields.find(value => value.fieldId === request.fieldId);
      if (view.stale || view.dataset.evidenceKind !== 'calculated' || !field) fail(409, 'analysis_metric_unavailable', 'conflict', 'A current calculated dataset field is required.');
      if (request.inclusionRules !== view.dataset.conditions.inclusionRules) fail(400, 'analysis_rules_mismatch', 'validation', 'Metric inclusion rules must match its calculation dataset.');
      if (field.quality.includes('suspect')) fail(409, 'analysis_quality_unresolved', 'conflict', 'Suspect samples must be resolved before computing a metric.');
      const values = field.values.filter((value): value is number => value !== null);
      if (!values.length) fail(409, 'analysis_values_missing', 'conflict', 'Metric has no usable samples.');
      let value = request.statistic === 'count' ? values.length : request.statistic === 'min' ? Math.min(...values) : request.statistic === 'max' ? Math.max(...values) : values.reduce((a, b) => a + b, 0);
      if (request.statistic === 'mean') value /= values.length;
      if (!Number.isFinite(value)) fail(400, 'analysis_numeric_overflow', 'validation', 'Metric exceeds supported numeric range.');
      const metric: DesignAnalysisMetric = { ...structuredClone(request), metricId: id(), projectId, value, unit: request.statistic === 'count' ? '1' : field.unit, quantity: request.statistic === 'count' ? 'count' : field.quantity, sampleCount: values.length, missingCount: field.values.length - values.length, conditionsHash: digest(view.dataset.conditions), producer: view.dataset.producer, createdAt: now(), verification: 'reported' };
      this.store.admit(); this.store.put('design_analysis_metric', metric.metricId, metric); this.receipt(projectId, actor, 'metric', request, metric.metricId);
      return this.readMetric(actor, projectId, metric.metricId);
    });
  }
  readMetric(actor: Actor, projectId: string, metricId: string): DesignAnalysisMetricView {
    const metric = this.record<DesignAnalysisMetric>(actor, projectId, 'design_analysis_metric', metricId), dataset = this.readDataset(actor, projectId, metric.datasetId);
    return { metric, stale: dataset.stale };
  }
  compareMetrics(actor: Actor, projectId: string, request: DesignAnalysisCompare): DesignAnalysisComparison {
    checked('DesignAnalysisCompare', request);
    const left = this.readMetric(actor, projectId, request.leftMetricId), right = this.readMetric(actor, projectId, request.rightMetricId), a = left.metric, b = right.metric;
    const reasons: string[] = [];
    if (left.stale || right.stale) reasons.push('stale_conditions');
    for (const key of ['quantity', 'statistic', 'inclusionRules', 'conditionsHash'] as const) if (a[key] !== b[key]) reasons.push(key + '_mismatch');
    if (canonicalJson(a.producer) !== canonicalJson(b.producer)) reasons.push('producer_mismatch');
    if (a.missingCount || b.missingCount) reasons.push('missing_samples');
    let normalized: DesignAnalysisComparison['normalized'];
    if (!request.normalization && a.unit !== b.unit) reasons.push('unit_mismatch');
    else {
      const target = request.normalization?.targetUnit ?? a.unit;
      const af = conversion(a.unit, target), bf = conversion(b.unit, target);
      if (!af || !bf) reasons.push('normalization_unsupported');
      else {
        const av = a.value * af.factor, bv = b.value * bf.factor;
        if (!Number.isFinite(av) || !Number.isFinite(bv)) reasons.push('normalization_overflow');
        else normalized = { unit: target, left: av, right: bv, conversion: af.kind !== 'identity' ? af.kind : bf.kind };
      }
    }
    return { comparable: reasons.length === 0, verified: false, reasons, left, right, ...(reasons.length === 0 && normalized ? { normalized } : {}) };
  }
  private style(style: DesignAnalysisRenderStyle): void {
    if (!Number.isFinite(style.legend.min) || !Number.isFinite(style.legend.max) || style.legend.min >= style.legend.max) fail(400, 'analysis_legend_invalid', 'validation', 'Legend requires a finite increasing range.');
  }
  saveRender(actor: Actor, projectId: string, request: DesignAnalysisRenderCreate): DesignAnalysisRenderView {
    checked('DesignAnalysisRenderCreate', request); this.user(actor, projectId); this.style(request.style);
    return this.store.transaction(() => {
      const previous = this.replay(projectId, actor, 'render', request); if (previous) return this.readRender(actor, projectId, previous);
      const view = this.readDataset(actor, projectId, request.datasetId);
      if (view.dataset.evidenceKind === 'calculated' ? !view.dataset.fields.some(field => field.fieldId === request.fieldId) : request.fieldId !== undefined) fail(400, 'analysis_render_field_invalid', 'validation', 'Render field must identify a calculated dataset field only.');
      const timestamp = now(), render: DesignAnalysisRender = { ...structuredClone(request), renderId: id(), projectId, revision: 0, evidenceKind: view.dataset.evidenceKind, createdAt: timestamp, updatedAt: timestamp };
      this.store.admit(); this.store.put('design_analysis_render', render.renderId, render); this.receipt(projectId, actor, 'render', request, render.renderId);
      return this.readRender(actor, projectId, render.renderId);
    });
  }
  readRender(actor: Actor, projectId: string, renderId: string): DesignAnalysisRenderView {
    const render = this.record<DesignAnalysisRender>(actor, projectId, 'design_analysis_render', renderId), dataset = this.readDataset(actor, projectId, render.datasetId);
    return { render, stale: dataset.stale, requiresCalculation: dataset.stale && dataset.dataset.evidenceKind === 'calculated' };
  }
  updateRender(actor: Actor, projectId: string, renderId: string, request: DesignAnalysisRenderUpdate): DesignAnalysisRenderView {
    checked('DesignAnalysisRenderUpdate', request); this.style(request.style);
    return this.store.transaction(() => {
      const view = this.readRender(actor, projectId, renderId);
      if (view.render.revision !== request.expectedRevision) fail(409, 'analysis_stale', 'conflict', 'Render style changed.');
      if (canonicalJson(view.render.style) === canonicalJson(request.style)) return view;
      const render = { ...view.render, style: structuredClone(request.style), revision: view.render.revision + 1, updatedAt: now() };
      this.store.admit(); this.store.put('design_analysis_render', renderId, render); this.event(projectId, renderId, 'render_changed');
      return this.readRender(actor, projectId, renderId);
    });
  }
}

/** Deliberately bounded physical-unit normalization; never converts inclusion rules or conditions. */
function conversion(from: string, to: string): { factor: number; kind: 'identity' | 'length_si' | 'area_si' | 'volume_si' } | undefined {
  if (from === to) return { factor: 1, kind: 'identity' };
  const units: Record<string, number> = { mm: .001, cm: .01, m: 1, in: .0254, ft: .3048 };
  for (const [suffix, power, kind] of [['', 1, 'length_si'], ['2', 2, 'area_si'], ['3', 3, 'volume_si']] as const) {
    const parse = (unit: string) => suffix ? unit.endsWith(suffix) ? units[unit.slice(0, -1)] : undefined : units[unit];
    const a = parse(from), b = parse(to); if (a !== undefined && b !== undefined) return { factor: (a / b) ** power, kind };
  }
  return undefined;
}
