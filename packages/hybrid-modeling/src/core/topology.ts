// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Vec3 } from './contracts.js';
import { times, bounds, cross, dot, meshPoints, sub, triangle, triangleCount, validateMesh, type Bounds, type MeshData } from './mesh.js';
import { nonempty, snapshot } from './validation.js';

export interface EdgeReport { boundaryEdges: number; nonManifoldEdges: number; closed: boolean; }
export function edgeReport(mesh: MeshData): EdgeReport {
  validateMesh(mesh); const uses = new Map<string, number>();
  for (let t = 0; t < triangleCount(mesh); t++) for (let e = 0; e < 3; e++) {
    const a = mesh.indices[t * 3 + e], b = mesh.indices[t * 3 + (e + 1) % 3], key = a < b ? a + ':' + b : b + ':' + a;
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  let boundaryEdges = 0, nonManifoldEdges = 0;
  for (const n of uses.values()) { if (n === 1) boundaryEdges++; else if (n > 2) nonManifoldEdges++; }
  return { boundaryEdges, nonManifoldEdges, closed: triangleCount(mesh) > 0 && boundaryEdges === 0 && nonManifoldEdges === 0 };
}

function segmentHitsTriangle(p: Vec3, q: Vec3, a: Vec3, b: Vec3, c: Vec3): boolean {
  const n = cross(sub(b, a), sub(c, a)), dp = dot(n, sub(p, a)), dq = dot(n, sub(q, a)), scaleN = Math.hypot(...n);
  if (scaleN < 1e-15) return false;
  const eps = 1e-9 * scaleN;
  // Only proper piercing counts; touching along a shared seam or a vertex lying on the plane is not an intersection.
  if (!(dp > eps && dq < -eps || dp < -eps && dq > eps)) return false;
  const s = dp / (dp - dq), x: Vec3 = [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s, p[2] + (q[2] - p[2]) * s];
  const inside = (u: Vec3, v: Vec3) => dot(cross(sub(v, u), sub(x, u)), n) >= -1e-12 * scaleN * scaleN;
  return inside(a, b) && inside(b, c) && inside(c, a);
}
/** Proper triangle-triangle intersection (edges piercing the other triangle). Coplanar touching is not counted. */
export function trianglesIntersect(t1: [Vec3, Vec3, Vec3], t2: [Vec3, Vec3, Vec3]): boolean {
  for (let e = 0; e < 3; e++) if (segmentHitsTriangle(t1[e], t1[(e + 1) % 3], ...t2) || segmentHitsTriangle(t2[e], t2[(e + 1) % 3], ...t1)) return true;
  return false;
}
const overlaps = (a: Bounds, b: Bounds, eps = 1e-12) => [0, 1, 2].every(k => a.min[k] <= b.max[k] + eps && b.min[k] <= a.max[k] + eps);

/** Counts intersecting triangle pairs that share no vertex (adjacent faces are not self-intersections). */
export function selfIntersections(mesh: MeshData, maxPairs = 2_000_000): number {
  validateMesh(mesh); const n = triangleCount(mesh), boxes = times(n, (t) => bounds(triangle(mesh, t)));
  const order = boxes.map((_, i) => i).sort((a, b) => boxes[a].min[0] - boxes[b].min[0]); let count = 0, tested = 0;
  for (let i = 0; i < n; i++) {
    const a = order[i];
    for (let j = i + 1; j < n && boxes[order[j]].min[0] <= boxes[a].max[0]; j++) {
      const b = order[j]; if (!overlaps(boxes[a], boxes[b])) continue;
      const va = mesh.indices.slice(a * 3, a * 3 + 3), vb = mesh.indices.slice(b * 3, b * 3 + 3);
      if (va.some(v => vb.includes(v))) continue;
      requireThat(++tested <= maxPairs, 'intersection_budget_exhausted');
      if (trianglesIntersect(triangle(mesh, a), triangle(mesh, b))) count++;
    }
  }
  return count;
}
export function meshesIntersect(a: MeshData, b: MeshData): boolean {
  validateMesh(a); validateMesh(b);
  const bb = bounds(meshPoints(b)), ba = bounds(meshPoints(a)); if (!overlaps(ba, bb)) return false;
  const tb = times(triangleCount(b), (t) => ({ tri: triangle(b, t), box: bounds(triangle(b, t)) }));
  for (let t = 0; t < triangleCount(a); t++) {
    const tri = triangle(a, t), box = bounds(tri); if (!overlaps(box, bb)) continue;
    for (const other of tb) if (overlaps(box, other.box) && trianglesIntersect(tri, other.tri)) return true;
  }
  return false;
}

export type DeclaredTopology = 'open-shell' | 'closed-solid';
export type RelationKind = 'intentional-interpenetration' | 'intended-union' | 'separate';
export interface TopologyPart { id: string; declared: DeclaredTopology; mesh: MeshData; }
export interface TopologyRelation { a: string; b: string; kind: RelationKind; }
export type TopologyDiagnostic =
  | { code: 'open_shell_preserved'; part: string; boundaryEdges: number }
  | { code: 'closed_solid_has_holes'; part: string; boundaryEdges: number }
  | { code: 'non_manifold'; part: string; edges: number }
  | { code: 'erroneous_self_intersection'; part: string; pairs: number }
  | { code: 'intentional_interpenetration'; parts: [string, string] }
  | { code: 'intended_union_overlap'; parts: [string, string] }
  | { code: 'intended_union_disconnected'; parts: [string, string] }
  | { code: 'erroneous_interpenetration'; parts: [string, string] };
export interface TopologyReport { parts: Record<string, EdgeReport & { selfIntersections: number; validClosedVolume: boolean }>; diagnostics: TopologyDiagnostic[]; errors: number; }

/**
 * Diagnoses topology against declared intent. It never repairs or seals geometry: an open roof shell stays open, and
 * independent crossing parts stay independent when their relation is declared intentional.
 */
export function classifyTopology(parts: TopologyPart[], relations: TopologyRelation[]): TopologyReport {
  requireThat(parts.length > 0 && parts.every(p => nonempty(p.id) && ['open-shell', 'closed-solid'].includes(p.declared)) && new Set(parts.map(p => p.id)).size === parts.length, 'invalid_topology_parts');
  const byId = new Map(parts.map(p => [p.id, p]));
  for (const r of relations) requireThat(byId.has(r.a) && byId.has(r.b) && r.a !== r.b && ['intentional-interpenetration', 'intended-union', 'separate'].includes(r.kind), 'invalid_topology_relation');
  const report: TopologyReport['parts'] = {}, diagnostics: TopologyDiagnostic[] = [];
  for (const p of parts) {
    const edges = edgeReport(p.mesh), self = selfIntersections(p.mesh);
    report[p.id] = { ...edges, selfIntersections: self, validClosedVolume: p.declared === 'closed-solid' && edges.closed && self === 0 };
    if (p.declared === 'open-shell' && edges.boundaryEdges > 0) diagnostics.push({ code: 'open_shell_preserved', part: p.id, boundaryEdges: edges.boundaryEdges });
    if (p.declared === 'closed-solid' && edges.boundaryEdges > 0) diagnostics.push({ code: 'closed_solid_has_holes', part: p.id, boundaryEdges: edges.boundaryEdges });
    if (edges.nonManifoldEdges > 0) diagnostics.push({ code: 'non_manifold', part: p.id, edges: edges.nonManifoldEdges });
    if (self > 0) diagnostics.push({ code: 'erroneous_self_intersection', part: p.id, pairs: self });
  }
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
    const a = parts[i], b = parts[j], relation = relations.find(r => r.a === a.id && r.b === b.id || r.a === b.id && r.b === a.id)?.kind ?? 'separate';
    const hit = meshesIntersect(a.mesh, b.mesh), pair: [string, string] = [a.id, b.id];
    if (hit) diagnostics.push({ code: relation === 'intentional-interpenetration' ? 'intentional_interpenetration' : relation === 'intended-union' ? 'intended_union_overlap' : 'erroneous_interpenetration', parts: pair });
    else if (relation === 'intended-union' && !overlaps(bounds(meshPoints(a.mesh)), bounds(meshPoints(b.mesh)), 1e-6)) diagnostics.push({ code: 'intended_union_disconnected', parts: pair });
  }
  const errors = diagnostics.filter(d => ['closed_solid_has_holes', 'non_manifold', 'erroneous_self_intersection', 'erroneous_interpenetration', 'intended_union_disconnected'].includes(d.code)).length;
  return snapshot({ parts: report, diagnostics, errors });
}

function inside(columns: Map<string, number[]>, key: string, z: number): boolean {
  const hits = columns.get(key); if (!hits) return false;
  let n = 0; for (const h of hits) if (h < z) n++; return n % 2 === 1;
}
export type VolumeIoU = { applicable: true; value: number; resolution: number } | { applicable: false; reason: string };
/**
 * Voxel volume IoU, only for valid closed solids. Open shells, holes or self-intersections return not-applicable
 * instead of a number produced by silently sealing the geometry.
 */
export function volumeIoU(reference: TopologyPart, candidate: TopologyPart, resolution = 32): VolumeIoU {
  const report = classifyTopology([reference, { ...candidate, id: reference.id === candidate.id ? candidate.id + '#candidate' : candidate.id }], []);
  for (const part of Object.entries(report.parts)) if (!part[1].validClosedVolume) return { applicable: false, reason: part[1].closed ? 'self_intersecting_or_open_intent:' + part[0] : 'no_valid_closed_volume:' + part[0] };
  requireThat(Number.isInteger(resolution) && resolution >= 4 && resolution <= 128, 'invalid_resolution');
  const b = bounds([...meshPoints(reference.mesh), ...meshPoints(candidate.mesh)]);
  // Offsets are irrational fractions of the cell so rays avoid mesh vertices and edges on axis-aligned fixtures.
  const size = [0, 1, 2].map(k => (b.max[k] - b.min[k]) / resolution), jitter = [0.5 + 1 / Math.PI / 10, 0.5 + 1 / Math.E / 10];
  const cref = new Map<string, number[]>(), ccand = new Map<string, number[]>(); let inter = 0, union = 0;
  for (let i = 0; i < resolution; i++) for (let j = 0; j < resolution; j++) {
    const x = b.min[0] + (i + jitter[0]) * size[0], y = b.min[1] + (j + jitter[1]) * size[1], key = i + ',' + j;
    cref.set(key, zCrossingsStrict(reference.mesh, x, y)); ccand.set(key, zCrossingsStrict(candidate.mesh, x, y));
    for (let k = 0; k < resolution; k++) {
      const z = b.min[2] + (k + 0.5) * size[2], r = inside(cref, key, z), c = inside(ccand, key, z);
      if (r && c) inter++; if (r || c) union++;
    }
  }
  return { applicable: true, value: union === 0 ? 1 : inter / union, resolution };
}
function zCrossingsStrict(mesh: MeshData, x: number, y: number): number[] {
  const out: number[] = [];
  for (let t = 0; t < triangleCount(mesh); t++) {
    const [a, b, c] = triangle(mesh, t), area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(area) < 1e-15) continue;
    const w0 = ((b[0] - x) * (c[1] - y) - (c[0] - x) * (b[1] - y)) / area, w1 = ((c[0] - x) * (a[1] - y) - (a[0] - x) * (c[1] - y)) / area, w2 = 1 - w0 - w1;
    if (w0 > 0 && w1 > 0 && w2 > 0) out.push(w0 * a[2] + w1 * b[2] + w2 * c[2]);
  }
  return out.sort((p, q) => p - q);
}
