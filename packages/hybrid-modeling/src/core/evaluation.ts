// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Unit, type Vec3 } from './contracts.js';
import { fingerprint } from './hash.js';
import { MeshDistance, bounds, diagonal, meshPoints, sampleSurface, triangle, triangleCount, validateMesh, type MeshData } from './mesh.js';
import { nonempty, snapshot } from './validation.js';

export type Axis = 'x' | 'y' | 'z';
const axisIndex = { x: 0, y: 1, z: 2 } as const;
/** Default first-round engineering thresholds of design §8; a test design, not an industry standard. */
export const DEFAULT_THRESHOLDS = Object.freeze({
  surfaceP95Ratio: 0.01, silhouetteIoU: 0.9, openingFillMax: 0.05, protectedP95Ratio: 0.002,
  dimensionTolerance: 0.01, anchorTolerance: 0.01, sectionTolerance: 0.01, interfaceTolerance: 0.01, editTolerance: 0.01,
});
export type Thresholds = typeof DEFAULT_THRESHOLDS;
/** An opening is a rectangle in the plane orthogonal to `axis` (coordinates in the two remaining axes, in order). */
export interface OpeningCheck {
  id: string; axis: Axis; rect: [number, number, number, number];
  /** Optional depth range along `axis`: only geometry inside it can close the opening (walls behind do not). */
  slab?: [number, number];
}
export interface DimensionCheck { id: string; axis: Axis; expected: number; }
export interface AnchorCheck { id: string; point: Vec3; }
export interface SectionCheck { id: string; axis: Axis; offset: number; }
export interface EvaluationProfileDefinition {
  id: string; version: number; unit: Unit; referenceRevision: string; intentRevision: string;
  topology: 'open-shell' | 'closed-solid' | 'independent-parts';
  /** 'normalized' when no physical scale is known; errors are then reported relative to the reference diagonal only. */
  scale: 'measured' | 'normalized';
  thresholds: Thresholds; sampling: { count: number; seed: number };
  silhouette: { axis: Axis; resolution: number };
  openings: OpeningCheck[]; dimensions: DimensionCheck[]; anchors: AnchorCheck[]; sections: SectionCheck[];
}
export interface EvaluationProfile extends EvaluationProfileDefinition { hash: string; }
export interface Metric {
  id: string; kind: 'surface-p95' | 'surface-mean' | 'surface-max' | 'silhouette-iou' | 'opening' | 'dimension' | 'anchor' | 'section' | 'protected-p95' | 'edit-target' | 'interface';
  value: number; threshold: number | null; unit: string; passed: boolean | null; gating: boolean;
}
export interface EvaluationResult {
  profileId: string; profileVersion: number; profileHash: string; candidate: string;
  metrics: Metric[]; failures: string[]; passed: boolean; referenceDiagonal: number;
}

export function freezeProfile(definition: EvaluationProfileDefinition): EvaluationProfile {
  const d = snapshot(definition);
  requireThat(nonempty(d.id) && Number.isInteger(d.version) && d.version >= 1 && nonempty(d.referenceRevision) && nonempty(d.intentRevision), 'invalid_profile');
  requireThat(['m', 'cm', 'mm'].includes(d.unit) && ['measured', 'normalized'].includes(d.scale), 'invalid_profile');
  for (const key of Object.keys(DEFAULT_THRESHOLDS)) { const v = (d.thresholds as Record<string, number>)[key]; requireThat(Number.isFinite(v) && v >= 0, 'invalid_threshold', key); }
  requireThat(Object.keys(d.thresholds).every(key => key in DEFAULT_THRESHOLDS), 'unknown_threshold');
  requireThat(Number.isInteger(d.sampling.count) && d.sampling.count >= 16 && d.sampling.count <= 20000 && Number.isInteger(d.sampling.seed), 'invalid_sampling');
  requireThat(Number.isInteger(d.silhouette.resolution) && d.silhouette.resolution >= 8 && d.silhouette.resolution <= 512 && d.silhouette.axis in axisIndex, 'invalid_silhouette');
  const ids = [...d.openings, ...d.dimensions, ...d.anchors, ...d.sections].map(c => c.id);
  requireThat(ids.every(nonempty) && new Set(ids).size === ids.length, 'duplicate_check_id');
  return snapshot({ ...d, hash: fingerprint(d) });
}
/** A changed threshold or definition is a new profile identity; the old profile and its results are untouched. */
export function reviseProfile(profile: EvaluationProfile, change: Partial<Omit<EvaluationProfileDefinition, 'id' | 'version'>>): EvaluationProfile {
  const { hash: _hash, ...definition } = profile;
  const next = freezeProfile({ ...definition, ...change, thresholds: { ...definition.thresholds, ...(change.thresholds ?? {}) }, version: profile.version + 1 });
  const content = (p: EvaluationProfile) => { const { hash: _h, version: _v, ...rest } = p; return fingerprint(rest); };
  requireThat(content(next) !== content(profile), 'profile_unchanged'); return next;
}
export function verifyProfile(profile: EvaluationProfile): void {
  const { hash, ...definition } = profile; requireThat(fingerprint(definition) === hash, 'profile_tampered');
}
/** Evidence is bound to the exact profile; it cannot be relabeled under a different threshold. */
export function assertEvidenceProfile(result: EvaluationResult, profile: EvaluationProfile): void {
  verifyProfile(profile);
  requireThat(result.profileId === profile.id && result.profileVersion === profile.version && result.profileHash === profile.hash, 'evidence_profile_mismatch');
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}
export interface SurfaceDistance { mean: number; p95: number; max: number; }
/** Symmetric sampled surface distance: reference-to-candidate and candidate-to-reference. */
export function surfaceDistance(reference: MeshData, candidate: MeshData, count: number, seed: number): SurfaceDistance {
  const toCandidate = new MeshDistance(candidate), toReference = new MeshDistance(reference);
  const d = [...sampleSurface(reference, count, seed).map(p => toCandidate.distance(p)), ...sampleSurface(candidate, count, seed + 1).map(p => toReference.distance(p))];
  return { mean: d.reduce((s, x) => s + x, 0) / d.length, p95: percentile(d, 0.95), max: Math.max(...d) };
}
export interface Raster { axis: Axis; origin: [number, number]; cell: number; resolution: number; cells: Uint8Array; }
function planeAxes(axis: Axis): [number, number] { return axis === 'x' ? [1, 2] : axis === 'y' ? [0, 2] : [0, 1]; }
/** Orthographic silhouette occupancy on a fixed grid frame (shared by reference and candidate). */
export function rasterize(mesh: MeshData, axis: Axis, origin: [number, number], cell: number, resolution: number): Raster {
  validateMesh(mesh); const [a, b] = planeAxes(axis), cells = new Uint8Array(resolution * resolution);
  for (let t = 0; t < triangleCount(mesh); t++) {
    const tri = triangle(mesh, t).map(p => [(p[a] - origin[0]) / cell, (p[b] - origin[1]) / cell]);
    const [p0, p1, p2] = tri, area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (p1[1] - p0[1]);
    const i0 = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0]))), i1 = Math.min(resolution - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
    const j0 = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1]))), j1 = Math.min(resolution - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const x = i + 0.5, y = j + 0.5;
      if (Math.abs(area) < 1e-12) continue; // edge-on triangles have no silhouette area
      const w0 = ((p1[0] - x) * (p2[1] - y) - (p2[0] - x) * (p1[1] - y)) / area, w1 = ((p2[0] - x) * (p0[1] - y) - (p0[0] - x) * (p2[1] - y)) / area;
      if (w0 >= -1e-9 && w1 >= -1e-9 && 1 - w0 - w1 >= -1e-9) cells[i * resolution + j] = 1;
    }
  }
  return { axis, origin, cell, resolution, cells };
}
export function silhouetteFrame(meshes: MeshData[], axis: Axis, resolution: number): { origin: [number, number]; cell: number } {
  const b = bounds(meshes.flatMap(meshPoints)), [a, c] = planeAxes(axis);
  const extent = Math.max(b.max[a] - b.min[a], b.max[c] - b.min[c], 1e-9) * 1.02;
  return { origin: [b.min[a] - extent * 0.01, b.min[c] - extent * 0.01], cell: extent / resolution };
}
export function iou(a: Raster, b: Raster): number {
  let inter = 0, union = 0;
  for (let i = 0; i < a.cells.length; i++) { inter += a.cells[i] & b.cells[i]; union += a.cells[i] | b.cells[i]; }
  return union === 0 ? 1 : inter / union;
}
/** Fraction of a declared opening rectangle covered by geometry in the silhouette. */
export function openingFill(raster: Raster, rect: [number, number, number, number]): number {
  let covered = 0, total = 0;
  for (let i = 0; i < raster.resolution; i++) for (let j = 0; j < raster.resolution; j++) {
    const x = raster.origin[0] + (i + 0.5) * raster.cell, y = raster.origin[1] + (j + 0.5) * raster.cell;
    if (x > rect[0] && x < rect[2] && y > rect[1] && y < rect[3]) { total++; covered += raster.cells[i * raster.resolution + j]; }
  }
  requireThat(total > 0, 'opening_below_resolution'); return covered / total;
}
/** Triangles lying entirely within a depth range along an axis. */
export function slab(mesh: MeshData, axis: Axis, range: [number, number]): MeshData {
  const k = axisIndex[axis], indices: number[] = [];
  for (let t = 0; t < triangleCount(mesh); t++) if (triangle(mesh, t).every(p => p[k] >= range[0] && p[k] <= range[1])) indices.push(...mesh.indices.slice(t * 3, t * 3 + 3));
  return { positions: mesh.positions, indices };
}
/** Plane section as sampled points on the intersection segments. */
export function sectionPoints(mesh: MeshData, axis: Axis, offset: number, perSegment = 4): Vec3[] {
  const k = axisIndex[axis], out: Vec3[] = [];
  for (let t = 0; t < triangleCount(mesh); t++) {
    const tri = triangle(mesh, t), hits: Vec3[] = [];
    for (let e = 0; e < 3; e++) {
      const p = tri[e], q = tri[(e + 1) % 3], dp = p[k] - offset, dq = q[k] - offset;
      if (dp === 0) hits.push(p); else if (dp * dq < 0) { const s = dp / (dp - dq); hits.push([0, 1, 2].map(i => p[i] + (q[i] - p[i]) * s) as Vec3); }
    }
    if (hits.length >= 2) for (let s = 0; s <= perSegment; s++) out.push([0, 1, 2].map(i => hits[0][i] + (hits[1][i] - hits[0][i]) * s / perSegment) as Vec3);
  }
  return out;
}
function setDistance(source: Vec3[], to: Vec3[]): number {
  if (source.length === 0 && to.length === 0) return 0;
  if (source.length === 0 || to.length === 0) return Infinity;
  return Math.max(...source.map(p => Math.min(...to.map(q => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])))));
}

/**
 * Independent geometric evaluation of a candidate against a frozen profile. Every declared check gates on its own:
 * a low average distance cannot mask a closed opening, a misplaced support or a wrong dimension.
 */
export function evaluateGeometry(profile: EvaluationProfile, reference: MeshData, candidate: MeshData, candidateId: string): EvaluationResult {
  verifyProfile(profile); validateMesh(reference); validateMesh(candidate);
  const t = profile.thresholds, diag = diagonal(bounds(meshPoints(reference))); requireThat(diag > 0, 'degenerate_reference');
  const metrics: Metric[] = [], unit = profile.scale === 'normalized' ? 'ratio' : profile.unit;
  const scaleValue = (v: number) => profile.scale === 'normalized' ? v / diag : v;
  const surface = surfaceDistance(reference, candidate, profile.sampling.count, profile.sampling.seed);
  metrics.push({ id: 'surface.p95', kind: 'surface-p95', value: scaleValue(surface.p95), threshold: scaleValue(t.surfaceP95Ratio * diag), unit, passed: surface.p95 <= t.surfaceP95Ratio * diag, gating: true });
  metrics.push({ id: 'surface.mean', kind: 'surface-mean', value: scaleValue(surface.mean), threshold: null, unit, passed: null, gating: false });
  metrics.push({ id: 'surface.max', kind: 'surface-max', value: scaleValue(surface.max), threshold: null, unit, passed: null, gating: false });
  const frame = silhouetteFrame([reference, candidate], profile.silhouette.axis, profile.silhouette.resolution);
  const refRaster = rasterize(reference, profile.silhouette.axis, frame.origin, frame.cell, profile.silhouette.resolution);
  const candRaster = rasterize(candidate, profile.silhouette.axis, frame.origin, frame.cell, profile.silhouette.resolution);
  const silhouette = iou(refRaster, candRaster);
  metrics.push({ id: 'silhouette.' + profile.silhouette.axis, kind: 'silhouette-iou', value: silhouette, threshold: t.silhouetteIoU, unit: 'ratio', passed: silhouette >= t.silhouetteIoU, gating: true });
  for (const o of profile.openings) {
    const f = silhouetteFrame([reference, candidate], o.axis, profile.silhouette.resolution);
    const fill = openingFill(rasterize(o.slab ? slab(candidate, o.axis, o.slab) : candidate, o.axis, f.origin, f.cell, profile.silhouette.resolution), o.rect);
    metrics.push({ id: 'opening.' + o.id, kind: 'opening', value: fill, threshold: t.openingFillMax, unit: 'ratio', passed: fill <= t.openingFillMax, gating: true });
  }
  const cb = bounds(meshPoints(candidate));
  for (const d of profile.dimensions) {
    const k = axisIndex[d.axis], value = cb.max[k] - cb.min[k], tol = t.dimensionTolerance * diag;
    metrics.push({ id: 'dimension.' + d.id, kind: 'dimension', value: scaleValue(value - d.expected), threshold: scaleValue(tol), unit, passed: Math.abs(value - d.expected) <= tol, gating: true });
  }
  const candidateDistance = new MeshDistance(candidate);
  for (const a of profile.anchors) {
    const gap = candidateDistance.distance(a.point), tol = t.anchorTolerance * diag;
    metrics.push({ id: 'anchor.' + a.id, kind: 'anchor', value: scaleValue(gap), threshold: scaleValue(tol), unit, passed: gap <= tol, gating: true });
  }
  for (const s of profile.sections) {
    const r = sectionPoints(reference, s.axis, s.offset), c = sectionPoints(candidate, s.axis, s.offset);
    const gap = Math.max(setDistance(r, c), setDistance(c, r)), tol = t.sectionTolerance * diag;
    metrics.push({ id: 'section.' + s.id, kind: 'section', value: Number.isFinite(gap) ? scaleValue(gap) : -1, threshold: scaleValue(tol), unit, passed: gap <= tol, gating: true });
  }
  const failures = metrics.filter(m => m.gating && m.passed === false).map(m => m.id);
  return snapshot({ profileId: profile.id, profileVersion: profile.version, profileHash: profile.hash, candidate: candidateId, metrics, failures, passed: failures.length === 0, referenceDiagonal: diag });
}
