// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Vec3 } from './contracts.js';
import { bounds, diagonal, meshPoints, validateMesh, type MeshData } from './mesh.js';
import { evaluatePatch, validateFit, type DerivativeDomain, type PatchFitInput } from './surfaces.js';

/**
 * Builds a fixed-topology height-field patch fitting problem from any mesh (generated, imported or segmented).
 * Correspondence is the normalized plan position, valid for roof/terrain-like parts that are single-valued in z;
 * other parts need a different correspondence and must not reuse this derivative domain.
 */
export function patchFitFromMesh(mesh: MeshData, degreeU: number, degreeV: number, domain: DerivativeDomain, options: { maxSamples?: number; maxIterations?: number; tolerance?: number } = {}): PatchFitInput {
  validateMesh(mesh); requireThat(Number.isInteger(degreeU) && Number.isInteger(degreeV) && degreeU >= 1 && degreeV >= 1 && degreeU <= 8 && degreeV <= 8, 'unsupported_degree');
  const points = meshPoints(mesh), b = bounds(points), dx = b.max[0] - b.min[0], dy = b.max[1] - b.min[1];
  requireThat(dx > 0 && dy > 0, 'mesh_not_height_field');
  const meanZ = points.reduce((s, p) => s + p[2], 0) / points.length, reach = diagonal(b);
  const control: Vec3[] = [];
  for (let i = 0; i <= degreeU; i++) for (let j = 0; j <= degreeV; j++) control.push([b.min[0] + dx * i / degreeU, b.min[1] + dy * j / degreeV, meanZ]);
  const patch = { ...domain, degreeU, degreeV, points: control };
  const stride = Math.max(1, Math.ceil(points.length / (options.maxSamples ?? 2048)));
  const samples = points.filter((_, i) => i % stride === 0).map(p => ({ u: (p[0] - b.min[0]) / dx, v: (p[1] - b.min[1]) / dy, target: p, weight: 1 }));
  const fit: PatchFitInput = { patch, samples, bounds: control.flatMap(p => [[p[0], p[0]], [p[1], p[1]], [b.min[2] - reach, b.max[2] + reach]] as [number, number][]),
    maxIterations: options.maxIterations ?? 2000, tolerance: options.tolerance ?? 1e-8 };
  validateFit(fit); return fit;
}
export function patchMesh(patch: Parameters<typeof evaluatePatch>[0], resolution = 16): MeshData {
  const positions: number[] = [], indices: number[] = [];
  for (let i = 0; i <= resolution; i++) for (let j = 0; j <= resolution; j++) positions.push(...evaluatePatch(patch, i / resolution, j / resolution));
  for (let i = 0; i < resolution; i++) for (let j = 0; j < resolution; j++) { const a = i * (resolution + 1) + j, c = a + resolution + 1; indices.push(a, c, a + 1, a + 1, c, c + 1); }
  return { positions, indices };
}
