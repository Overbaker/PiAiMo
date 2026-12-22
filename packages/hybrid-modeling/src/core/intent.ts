// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Vec3 } from './contracts.js';
import { evaluatePatch, validateFit, type PatchFitInput, type SurfaceSample } from './surfaces.js';
import { nonempty, snapshot } from './validation.js';

/** A rectangle in a part's (u,v) parameter domain. */
export interface UvRegion { uMin: number; uMax: number; vMin: number; vMax: number; }
export interface EditTarget { id: string; u: number; v: number; point: Vec3; }
export interface ProtectedAnchor { id: string; u: number; v: number; }
export interface ParameterDomain { min: number; max: number; unit: string; }
/**
 * One immutable intent revision for a part: what changes (edit regions and their new targets), what must be preserved
 * (protected anchors and regions) and which parameter values are valid. New targets supersede reference data inside the
 * edit region, so optimization cannot fit the user's edit back to the original mesh.
 */
export interface IntentRevision {
  revision: string; parentRevision: string | null; partId: string; note: string;
  editRegions: UvRegion[]; targets: EditTarget[];
  protectedAnchors: ProtectedAnchor[]; protectedRegions: UvRegion[];
  parameterDomains: Record<string, ParameterDomain>;
}
const inUnit = (x: number) => Number.isFinite(x) && x >= 0 && x <= 1;
const validRegion = (r: UvRegion) => [r.uMin, r.uMax, r.vMin, r.vMax].every(inUnit) && r.uMin < r.uMax && r.vMin < r.vMax;
export const inRegion = (r: UvRegion, u: number, v: number) => u >= r.uMin && u <= r.uMax && v >= r.vMin && v <= r.vMax;

export function validateIntent(intent: IntentRevision): void {
  requireThat(intent && nonempty(intent.revision) && nonempty(intent.partId) && (intent.parentRevision === null || nonempty(intent.parentRevision)), 'invalid_intent');
  requireThat(intent.parentRevision !== intent.revision, 'intent_revision_cycle');
  requireThat(intent.editRegions.every(validRegion) && intent.protectedRegions.every(validRegion), 'invalid_intent_region');
  const ids = [...intent.targets.map(t => t.id), ...intent.protectedAnchors.map(a => a.id)];
  requireThat(ids.every(nonempty) && new Set(ids).size === ids.length, 'invalid_intent_ids');
  for (const t of intent.targets) {
    requireThat(inUnit(t.u) && inUnit(t.v) && t.point.length === 3 && t.point.every(Number.isFinite), 'invalid_edit_target');
    requireThat(intent.editRegions.some(r => inRegion(r, t.u, t.v)), 'edit_target_outside_region', t.id);
  }
  for (const a of intent.protectedAnchors) requireThat(inUnit(a.u) && inUnit(a.v), 'invalid_protected_anchor');
  // A protected anchor inside an edit region is contradictory: the user must choose.
  for (const a of intent.protectedAnchors) requireThat(!intent.editRegions.some(r => inRegion(r, a.u, a.v)), 'protected_anchor_in_edit_region', a.id);
  for (const r of intent.protectedRegions) requireThat(!intent.editRegions.some(e => e.uMin < r.uMax && r.uMin < e.uMax && e.vMin < r.vMax && r.vMin < e.vMax), 'protected_region_overlaps_edit');
  for (const [name, d] of Object.entries(intent.parameterDomains)) requireThat(nonempty(name) && Number.isFinite(d.min) && Number.isFinite(d.max) && d.min <= d.max && nonempty(d.unit), 'invalid_parameter_domain', name);
}
/** Revisions are append-only; a revision never edits its parent. */
export function reviseIntent(previous: IntentRevision, next: Omit<IntentRevision, 'parentRevision' | 'partId'>): IntentRevision {
  validateIntent(previous);
  const revised = snapshot({ ...next, parentRevision: previous.revision, partId: previous.partId }); validateIntent(revised); return revised;
}

export type ParameterRequest =
  | { accepted: true; name: string; value: number; intentRevision: string }
  | { accepted: false; name: string; requested: number; domain: ParameterDomain | null; proposal: { kind: 'representation-change'; reason: string } };
/** Values outside the declared domain are never clamped; the caller receives a separately identified proposal. */
export function requestParameter(intent: IntentRevision, name: string, value: number): ParameterRequest {
  validateIntent(intent); const domain = intent.parameterDomains[name] ?? null;
  if (domain && Number.isFinite(value) && value >= domain.min && value <= domain.max) return { accepted: true, name, value, intentRevision: intent.revision };
  return { accepted: false, name, requested: value, domain,
    proposal: { kind: 'representation-change', reason: domain ? `value outside declared domain [${domain.min}, ${domain.max}] ${domain.unit}` : 'parameter is not declared by this representation' } };
}

export interface IntentFit { fit: PatchFitInput; droppedReferenceSamples: number; fixedCoordinates: number; intentRevision: string; }
/**
 * Rewrites a fitting problem for an intent revision:
 * - reference samples inside edit regions are removed and replaced by the new targets;
 * - protected anchors on patch corners fix the interpolating control point exactly; other anchors and protected-region
 *   samples keep their current surface position as heavily weighted targets;
 * - the objective revision changes, so derivative evidence of the old objective cannot be reused.
 */
export function applyIntentToPatchFit(base: PatchFitInput, intent: IntentRevision, options: { targetWeight?: number; protectWeight?: number } = {}): IntentFit {
  validateFit(base); validateIntent(intent);
  const targetWeight = options.targetWeight ?? 100, protectWeight = options.protectWeight ?? 100, patch = base.patch;
  requireThat(targetWeight > 0 && protectWeight > 0, 'invalid_intent_weights');
  const kept = base.samples.filter(s => !intent.editRegions.some(r => inRegion(r, s.u, s.v)));
  const bounds = base.bounds.map(b => [...b] as [number, number]); let fixed = 0;
  const protectedSamples: SurfaceSample[] = [];
  const cols = patch.degreeV + 1;
  for (const a of intent.protectedAnchors) {
    const current = evaluatePatch(patch, a.u, a.v);
    const corner = (a.u === 0 || a.u === 1) && (a.v === 0 || a.v === 1);
    if (corner) {
      const index = (a.u === 1 ? patch.degreeU : 0) * cols + (a.v === 1 ? patch.degreeV : 0);
      for (let k = 0; k < 3; k++) { const value = patch.points[index][k]; bounds[index * 3 + k] = [value, value]; fixed++; }
    }
    protectedSamples.push({ u: a.u, v: a.v, target: current, weight: protectWeight });
  }
  for (const r of intent.protectedRegions) for (const u of [0, 0.5, 1]) for (const v of [0, 0.5, 1]) {
    const uu = r.uMin + (r.uMax - r.uMin) * u, vv = r.vMin + (r.vMax - r.vMin) * v;
    protectedSamples.push({ u: uu, v: vv, target: evaluatePatch(patch, uu, vv), weight: protectWeight });
  }
  const targets = intent.targets.map(t => ({ u: t.u, v: t.v, target: t.point, weight: targetWeight }));
  const fit = snapshot({ ...base, patch: { ...patch, objectiveRevision: patch.objectiveRevision + '+intent:' + intent.revision }, samples: [...kept, ...targets, ...protectedSamples], bounds });
  validateFit(fit);
  return { fit, droppedReferenceSamples: base.samples.length - kept.length, fixedCoordinates: fixed, intentRevision: intent.revision };
}
