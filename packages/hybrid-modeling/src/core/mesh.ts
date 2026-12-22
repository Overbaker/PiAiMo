// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Vec3 } from './contracts.js';
import { snapshot } from './validation.js';

/** Neutral indexed triangle mesh. Positions are flattened xyz in the asset frame; indices are triangle triples. */
export interface MeshData { positions: number[]; indices: number[]; }
export const MESH_MEDIA_TYPE = 'application/vnd.aimo.mesh+json';
export const MESH_SCHEMA = 'aimo/neutral-mesh/v1';
const MAX_VERTICES = 2_000_000;

export function validateMesh(mesh: MeshData): void {
  requireThat(mesh && Array.isArray(mesh.positions) && Array.isArray(mesh.indices), 'invalid_mesh');
  requireThat(mesh.positions.length % 3 === 0 && mesh.positions.length / 3 <= MAX_VERTICES && mesh.positions.every(Number.isFinite), 'invalid_mesh_positions');
  const count = mesh.positions.length / 3;
  requireThat(mesh.indices.length % 3 === 0 && mesh.indices.every(i => Number.isInteger(i) && i >= 0 && i < count), 'invalid_mesh_indices');
}
export function vertex(mesh: MeshData, i: number): Vec3 { return [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]]; }
export function triangleCount(mesh: MeshData): number { return mesh.indices.length / 3; }
export function triangle(mesh: MeshData, t: number): [Vec3, Vec3, Vec3] {
  return [vertex(mesh, mesh.indices[t * 3]), vertex(mesh, mesh.indices[t * 3 + 1]), vertex(mesh, mesh.indices[t * 3 + 2])];
}
/** Index-mapped array without Array.from (the core boundary scanner reserves the `from` token for imports). */
export function times<T>(n: number, f: (i: number) => T): T[] { const out: T[] = []; for (let i = 0; i < n; i++) out.push(f(i)); return out; }
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const distance = (a: Vec3, b: Vec3): number => length(sub(a, b));

export interface Bounds { min: Vec3; max: Vec3; }
export function bounds(points: Vec3[]): Bounds {
  requireThat(points.length > 0, 'empty_geometry');
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of points) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
  return { min, max };
}
export function meshPoints(mesh: MeshData): Vec3[] { return times(mesh.positions.length / 3, (i) => vertex(mesh, i)); }
export function diagonal(b: Bounds): number { return distance(b.min, b.max); }

/** Deterministic PRNG so every sample and benchmark is reproducible from its seed. */
export function seeded(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 0x100000000; };
}

/** Area-weighted deterministic surface samples; count is bounded to keep evaluation budgets predictable. */
export function sampleSurface(mesh: MeshData, count: number, seed = 1): Vec3[] {
  validateMesh(mesh); requireThat(Number.isInteger(count) && count > 0 && count <= 200_000, 'invalid_sample_count');
  const tris = triangleCount(mesh); requireThat(tris > 0, 'empty_geometry');
  const cumulative: number[] = []; let total = 0;
  for (let t = 0; t < tris; t++) { const [a, b, c] = triangle(mesh, t); total += length(cross(sub(b, a), sub(c, a))) / 2; cumulative.push(total); }
  requireThat(total > 0, 'degenerate_geometry');
  const random = seeded(seed), out: Vec3[] = [];
  for (let i = 0; i < count; i++) {
    const target = random() * total; let lo = 0, hi = tris - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cumulative[mid] < target) lo = mid + 1; else hi = mid; }
    let r1 = random(), r2 = random(); if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2; }
    const [a, b, c] = triangle(mesh, lo); out.push(add(a, add(scale(sub(b, a), r1), scale(sub(c, a), r2))));
  }
  return out;
}

/** Closest point on triangle (Ericson, Real-Time Collision Detection 5.1.5). */
export function closestOnTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap); if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp); if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, scale(ab, d1 / (d1 - d3)));
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp); if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, scale(ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add(b, scale(sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6))));
  const denom = 1 / (va + vb + vc); return add(a, add(scale(ab, vb * denom), scale(ac, vc * denom)));
}

/** Uniform-grid accelerated point-to-mesh distance. Exact for the stored triangles. */
export class MeshDistance {
  private readonly cells = new Map<string, number[]>();
  private readonly cell: number;
  private readonly origin: Vec3;
  private readonly max: Vec3;
  constructor(private readonly mesh: MeshData) {
    validateMesh(mesh); requireThat(triangleCount(mesh) > 0, 'empty_geometry');
    const b = bounds(meshPoints(mesh)); this.origin = b.min; this.max = b.max;
    this.cell = Math.max(diagonal(b) / Math.max(4, Math.cbrt(triangleCount(mesh)) * 2), 1e-9);
    for (let t = 0; t < triangleCount(mesh); t++) {
      const tb = bounds(triangle(mesh, t)), lo = this.index(tb.min), hi = this.index(tb.max);
      for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
        const key = x + ',' + y + ',' + z; const list = this.cells.get(key); if (list) list.push(t); else this.cells.set(key, [t]);
      }
    }
  }
  private index(p: Vec3): Vec3 { return [0, 1, 2].map(k => Math.floor((p[k] - this.origin[k]) / this.cell)) as Vec3; }
  distance(p: Vec3): number {
    const c = this.index(p), hi = this.index(this.max); let best = Infinity;
    // Rings grow in Chebyshev cell distance. Any triangle not yet visited lies at least (ring * cell) away.
    const start = Math.max(0, ...[0, 1, 2].map(k => c[k] < 0 ? -c[k] : c[k] > hi[k] ? c[k] - hi[k] : 0));
    const last = start + Math.max(hi[0], hi[1], hi[2]) + 1;
    for (let ring = start; ring <= last; ring++) {
      for (let x = Math.max(0, c[0] - ring); x <= Math.min(hi[0], c[0] + ring); x++)
        for (let y = Math.max(0, c[1] - ring); y <= Math.min(hi[1], c[1] + ring); y++)
          for (let z = Math.max(0, c[2] - ring); z <= Math.min(hi[2], c[2] + ring); z++) {
            if (Math.max(Math.abs(x - c[0]), Math.abs(y - c[1]), Math.abs(z - c[2])) !== ring) continue;
            for (const t of this.cells.get(x + ',' + y + ',' + z) ?? []) { const [a, b, cc] = triangle(this.mesh, t); best = Math.min(best, distance(p, closestOnTriangle(p, a, b, cc))); }
          }
      if (best <= ring * this.cell) return best;
    }
    return best;
  }
}

export function mergeMeshes(meshes: MeshData[]): MeshData {
  const positions: number[] = [], indices: number[] = [];
  for (const m of meshes) { validateMesh(m); const offset = positions.length / 3; positions.push(...m.positions); indices.push(...m.indices.map(i => i + offset)); }
  return { positions, indices };
}
export function transformMesh(mesh: MeshData, f: (p: Vec3) => Vec3): MeshData {
  validateMesh(mesh); return { positions: meshPoints(mesh).flatMap(f), indices: [...mesh.indices] };
}
/** Regular grid surface z=f(x,y) or any param map (u,v)->xyz; used for fixtures and realized previews. */
export function gridMesh(nu: number, nv: number, map: (u: number, v: number) => Vec3): MeshData {
  requireThat(Number.isInteger(nu) && Number.isInteger(nv) && nu >= 1 && nv >= 1 && (nu + 1) * (nv + 1) <= MAX_VERTICES, 'invalid_grid');
  const positions: number[] = [], indices: number[] = [];
  for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) positions.push(...map(i / nu, j / nv));
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const a = i * (nv + 1) + j, b = a + nv + 1; indices.push(a, b, a + 1, a + 1, b, b + 1);
  }
  return { positions, indices };
}
/** Axis-aligned closed box. */
export function boxMesh(min: Vec3, max: Vec3): MeshData {
  const p = (x: number, y: number, z: number): number[] => [x ? max[0] : min[0], y ? max[1] : min[1], z ? max[2] : min[2]];
  const positions = [p(0,0,0), p(1,0,0), p(1,1,0), p(0,1,0), p(0,0,1), p(1,0,1), p(1,1,1), p(0,1,1)].flat();
  const indices = [0,2,1, 0,3,2, 4,5,6, 4,6,7, 0,1,5, 0,5,4, 1,2,6, 1,6,5, 2,3,7, 2,7,6, 3,0,4, 3,4,7];
  return { positions, indices };
}

export function encodeMesh(mesh: MeshData): Uint8Array {
  validateMesh(mesh); return new TextEncoder().encode(JSON.stringify({ schema: MESH_SCHEMA, positions: mesh.positions, indices: mesh.indices }));
}
export function decodeMesh(data: Uint8Array): MeshData {
  let value: unknown;
  try { value = JSON.parse(new TextDecoder().decode(data)); } catch { requireThat(false, 'mesh_decode_failed'); }
  const v = value as { schema?: unknown; positions?: number[]; indices?: number[] };
  requireThat(v && v.schema === MESH_SCHEMA, 'mesh_schema_unsupported');
  const mesh = { positions: v.positions!, indices: v.indices! }; validateMesh(mesh); return snapshot(mesh);
}

/**
 * Merges vertices with bit-identical positions. Exported meshes split vertices at UV/normal seams; the neutral mesh
 * carries positions only, so welding them changes no geometry but restores shared-vertex connectivity.
 */
export function weldVertices(mesh: MeshData): MeshData {
  validateMesh(mesh); const map = new Map<string, number>(), remap: number[] = [], positions: number[] = [];
  for (let i = 0; i < mesh.positions.length / 3; i++) {
    const key = `${mesh.positions[i * 3]},${mesh.positions[i * 3 + 1]},${mesh.positions[i * 3 + 2]}`;
    let next = map.get(key); if (next === undefined) { next = positions.length / 3; map.set(key, next); positions.push(mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]); }
    remap.push(next);
  }
  return { positions, indices: mesh.indices.map(i => remap[i]) };
}
/** Connected components by shared vertex index; used as the built-in credential-free decomposition. */
export function connectedComponents(mesh: MeshData): MeshData[] {
  validateMesh(mesh); const count = mesh.positions.length / 3, parent = times(count, (i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let t = 0; t < triangleCount(mesh); t++) {
    const [a, b, c] = [0, 1, 2].map(k => find(mesh.indices[t * 3 + k]));
    parent[b] = a; parent[find(c)] = find(a);
  }
  const groups = new Map<number, number[]>();
  for (let t = 0; t < triangleCount(mesh); t++) { const root = find(mesh.indices[t * 3]); const g = groups.get(root); if (g) g.push(t); else groups.set(root, [t]); }
  // Deterministic order: by lowest triangle index of each component.
  return [...groups.values()].sort((a, b) => a[0] - b[0]).map(tris => {
    const remap = new Map<number, number>(), positions: number[] = [], indices: number[] = [];
    for (const t of tris) for (let k = 0; k < 3; k++) {
      const old = mesh.indices[t * 3 + k]; let next = remap.get(old);
      if (next === undefined) { next = positions.length / 3; remap.set(old, next); positions.push(...vertex(mesh, old)); }
      indices.push(next);
    }
    return { positions, indices };
  });
}
