// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Vec3 } from './contracts.js';
import { snapshot } from './validation.js';

export interface BezierPatch {
  topologyRevision: string; objectiveRevision: string; correspondenceRevision: string;
  /** Tensor control net, flattened in u-major order. */
  degreeU: number; degreeV: number; points: Vec3[];
}
export interface SurfaceSample { u: number; v: number; target: Vec3; weight: number; }
export interface PatchFitInput {
  patch: BezierPatch; samples: SurfaceSample[];
  /** One lower/upper pair per flattened xyz coordinate; equal bounds fix a coordinate. */
  bounds: [number, number][]; maxIterations: number; tolerance: number;
}
export interface DerivativeDomain { topologyRevision: string; objectiveRevision: string; correspondenceRevision: string; }
export function validatePatch(patch: BezierPatch): void {
  requireThat(patch && [patch.topologyRevision,patch.objectiveRevision,patch.correspondenceRevision].every(x => typeof x === 'string' && x.length > 0), 'invalid_patch_revision');
  requireThat([patch.degreeU,patch.degreeV].every(n => Number.isInteger(n) && n >= 1 && n <= 8), 'unsupported_degree');
  requireThat(Array.isArray(patch.points) && patch.points.length === (patch.degreeU + 1) * (patch.degreeV + 1), 'invalid_control_net');
  requireThat(patch.points.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)), 'invalid_control_point');
}
function bernstein(degree: number, t: number): number[] {
  const b = [1];
  for (let n = 1; n <= degree; n++) {
    b[n] = 0;
    for (let j = n; j >= 1; j--) b[j] = (1 - t) * (b[j] ?? 0) + t * b[j - 1];
    b[0] *= 1 - t;
  }
  return b;
}
export function patchBasis(patch: BezierPatch, u: number, v: number): number[] {
  validatePatch(patch); requireThat(Number.isFinite(u) && u >= 0 && u <= 1 && Number.isFinite(v) && v >= 0 && v <= 1, 'parameter_out_of_domain');
  const bu = bernstein(patch.degreeU, u), bv = bernstein(patch.degreeV, v);
  return bu.flatMap(a => bv.map(b => a * b));
}
export function evaluatePatch(patch: BezierPatch, u: number, v: number): Vec3 {
  const basis = patchBasis(patch, u, v);
  return [0,1,2].map(axis => basis.reduce((sum, w, i) => sum + w * patch.points[i][axis], 0)) as Vec3;
}
/** Exact d(sample xyz)/d(flattened control xyz), valid for fixed topology and uv correspondence. */
export function patchJacobian(patch: BezierPatch, u: number, v: number, domain: DerivativeDomain): number[][] {
  requireThat(domain.topologyRevision === patch.topologyRevision && domain.objectiveRevision === patch.objectiveRevision && domain.correspondenceRevision === patch.correspondenceRevision, 'derivative_domain_stale');
  const basis = patchBasis(patch, u, v);
  return [0,1,2].map(axis => basis.flatMap(w => [0,1,2].map(component => component === axis ? w : 0)));
}
export function patchFromValues(patch: BezierPatch, values: number[]): BezierPatch {
  requireThat(values.length === patch.points.length * 3 && values.every(Number.isFinite), 'invalid_parameters');
  return { ...patch, points: patch.points.map((_, i) => values.slice(i * 3, i * 3 + 3) as Vec3) };
}
export function validateFit(input: PatchFitInput): void {
  validatePatch(input.patch);
  requireThat(Array.isArray(input.samples) && input.samples.length > 0 && input.samples.length <= 4096, 'invalid_samples');
  for (const s of input.samples) {
    patchBasis(input.patch, s.u, s.v);
    requireThat(Array.isArray(s.target) && s.target.length === 3 && s.target.every(Number.isFinite) && Number.isFinite(s.weight) && s.weight > 0, 'invalid_sample');
  }
  const values = input.patch.points.flat();
  requireThat(Array.isArray(input.bounds) && input.bounds.length === values.length && input.bounds.every((b,i) => Array.isArray(b) && b.length === 2 && b.every(Number.isFinite) && b[0] <= values[i] && values[i] <= b[1]), 'invalid_bounds');
  requireThat(Number.isInteger(input.maxIterations) && input.maxIterations >= 1 && input.maxIterations <= 10000 && Number.isFinite(input.tolerance) && input.tolerance > 0, 'invalid_fit_budget');
}
export function patchLoss(patch: BezierPatch, samples: SurfaceSample[]): number {
  const total = samples.reduce((s, x) => s + x.weight, 0);
  requireThat(total > 0 && Number.isFinite(total), 'invalid_weights');
  return samples.reduce((loss, s) => {
    const p = evaluatePatch(patch, s.u, s.v);
    return loss + s.weight * p.reduce((sum, x, axis) => sum + (x - s.target[axis]) ** 2, 0);
  }, 0) / total;
}
export function patchGradient(patch: BezierPatch, samples: SurfaceSample[], domain: DerivativeDomain): number[] {
  const gradient = Array(patch.points.length * 3).fill(0) as number[];
  const total = samples.reduce((sum, s) => sum + s.weight, 0); requireThat(total > 0 && Number.isFinite(total), 'invalid_weights');
  for (const s of samples) {
    const p = evaluatePatch(patch, s.u, s.v), jacobian = patchJacobian(patch, s.u, s.v, domain);
    for (let k = 0; k < gradient.length; k++) for (let axis = 0; axis < 3; axis++) gradient[k] += 2 * s.weight / total * (p[axis] - s.target[axis]) * jacobian[axis][k];
  }
  return gradient;
}
export interface FitResult { patch: BezierPatch; initialLoss: number; finalLoss: number; iterations: number; reason: 'tolerance' | 'budget' | 'stationary'; method: 'analytic-gradient' | 'coordinate-search'; }
/** Two independent solvers over the same surface contract; no host writes or model calls. */
export function fitBezierPatch(input: PatchFitInput, method: FitResult['method'], signal?: AbortSignal): FitResult {
  validateFit(input); requireThat(['analytic-gradient','coordinate-search'].includes(method), 'solver_unsupported');
  const frozen = snapshot(input); let patch = frozen.patch, loss = patchLoss(patch, frozen.samples);
  const initialLoss = loss; let iterations = 0, reason: FitResult['reason'] = 'budget';
  let steps = frozen.bounds.map(([a,b]) => (b-a) / 4);
  while (iterations < frozen.maxIterations) {
    signal?.throwIfAborted();
    if (loss <= frozen.tolerance) { reason = 'tolerance'; break; }
    iterations++;
    const values = patch.points.flat(); let candidate = patch, next = loss;
    if (method === 'analytic-gradient') {
      const gradient = patchGradient(patch, frozen.samples, frozen.patch);
      let rate = 1;
      for (let trial = 0; trial < 30; trial++, rate /= 2) {
        const adjusted = values.map((v,k) => Math.max(frozen.bounds[k][0], Math.min(frozen.bounds[k][1], v - rate * gradient[k])));
        const proposed = patchFromValues(patch, adjusted), score = patchLoss(proposed, frozen.samples);
        if (score < next) { candidate = proposed; next = score; break; }
      }
    } else {
      for (let k = 0; k < values.length; k++) {
        for (const sign of [-1,1]) {
          signal?.throwIfAborted(); const adjusted = candidate.points.flat();
          adjusted[k] = Math.max(frozen.bounds[k][0], Math.min(frozen.bounds[k][1], adjusted[k] + sign * steps[k]));
          const proposed = patchFromValues(patch, adjusted), score = patchLoss(proposed, frozen.samples);
          if (score < next) { candidate = proposed; next = score; }
        }
      }
      if (next === loss) steps = steps.map(s => s / 2);
    }
    if (next === loss && (method === 'analytic-gradient' || Math.max(...steps) < 1e-10)) { reason = 'stationary'; break; }
    patch = candidate; loss = next;
  }
  if (loss <= frozen.tolerance) reason = 'tolerance';
  return snapshot({ patch, initialLoss, finalLoss: loss, iterations, reason, method });
}
export interface SurfaceDetailBinding { topologyRevision: string; u: number; v: number; offset: Vec3; }
export function evaluateDetail(patch: BezierPatch, binding: SurfaceDetailBinding): Vec3 {
  requireThat(binding.topologyRevision === patch.topologyRevision, 'detail_requires_rebinding');
  requireThat(binding.offset.length === 3 && binding.offset.every(Number.isFinite), 'invalid_offset');
  const p = evaluatePatch(patch, binding.u, binding.v);
  return p.map((v,i) => v + binding.offset[i]) as Vec3;
}
