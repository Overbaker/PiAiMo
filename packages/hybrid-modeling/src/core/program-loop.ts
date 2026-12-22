// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { HybridError, requireThat, type Json, type ModelPort, type Vec3 } from './contracts.js';
import { evaluatePatch, fitBezierPatch, patchLoss, validatePatch, type BezierPatch, type FitResult, type SurfaceSample } from './surfaces.js';
import { nonempty, object, snapshot } from './validation.js';

/** Exact degree elevation in u: the surface is unchanged, the control net gains one cross-section row. */
export function elevateDegreeU(patch: BezierPatch, topologyRevision: string): BezierPatch {
  validatePatch(patch); requireThat(patch.degreeU < 8, 'unsupported_degree'); requireThat(nonempty(topologyRevision) && topologyRevision !== patch.topologyRevision, 'topology_revision_required');
  const n = patch.degreeU, cols = patch.degreeV + 1, row = (i: number) => patch.points.slice(i * cols, i * cols + cols), points: Vec3[] = [];
  for (let i = 0; i <= n + 1; i++) {
    const a = i / (n + 1), prev = i > 0 ? row(i - 1) : null, cur = i <= n ? row(i) : null;
    for (let j = 0; j < cols; j++) points.push([0, 1, 2].map(k => (prev ? a * prev[j][k] : 0) + (cur ? (1 - a) * cur[j][k] : 0)) as Vec3);
  }
  const next = { ...patch, degreeU: n + 1, points, topologyRevision }; validatePatch(next); return snapshot(next);
}
/** Closest-parameter correspondence (grid seed + local refinement). Rebuilt whenever topology changes. */
export function correspond(patch: BezierPatch, points: Vec3[], grid = 24): { u: number; v: number }[] {
  validatePatch(patch);
  const seeds: { u: number; v: number; p: Vec3 }[] = [];
  for (let i = 0; i <= grid; i++) for (let j = 0; j <= grid; j++) seeds.push({ u: i / grid, v: j / grid, p: evaluatePatch(patch, i / grid, j / grid) });
  const d2 = (a: Vec3, b: Vec3) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  return points.map(p => {
    let best = seeds.reduce((m, s) => d2(s.p, p) < d2(m.p, p) ? s : m, seeds[0]), step = 1 / grid;
    while (step > 1e-6) {
      let moved = false;
      for (const [du, dv] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
        const u = Math.min(1, Math.max(0, best.u + du)), v = Math.min(1, Math.max(0, best.v + dv)), q = evaluatePatch(patch, u, v);
        if (d2(q, p) < d2(best.p, p)) { best = { u, v, p: q }; moved = true; }
      }
      if (!moved) step /= 2;
    }
    return { u: best.u, v: best.v };
  });
}

export interface ProgramState { topologyRevision: string; sectionsU: number; sectionsV: number; }
export interface ProgramDiagnostics { loss: number; tolerance: number; reason: FitResult['reason']; residualByUBand: number[]; }
export interface ProgramProposal { operation: 'add-section' | 'stop'; reason: string; }
export interface ProgramAdvice { proposal: ProgramProposal; observedModel: { provider: string; id: string }; }
/** A discrete program adviser. Its input is limited to the current candidate program and measured diagnostics. */
export interface ProgramAdvisor { propose(input: { program: ProgramState; diagnostics: ProgramDiagnostics }, signal: AbortSignal): Promise<ProgramAdvice>; }
export interface AdvisorProfile { provider: string; model: string; instruction: string; }
/** Wraps an injected model port; malformed output and identity drift are structured failures, never guessed repairs. */
export function modelAdvisor(model: ModelPort, profile: AdvisorProfile): ProgramAdvisor {
  requireThat(nonempty(profile.provider) && nonempty(profile.model) && typeof profile.instruction === 'string', 'model_profile_invalid');
  return { async propose(input, signal) {
    const result = await model.complete({ provider: profile.provider, id: profile.model, instruction: profile.instruction, input: input as unknown as Json }, signal);
    if (result.observedModel?.provider !== profile.provider || result.observedModel?.id !== profile.model) throw new HybridError('model_identity_mismatch', `${result.observedModel?.provider}/${result.observedModel?.id}`);
    let output: Record<string, Json>;
    try { output = object(result.output); } catch { throw new HybridError('program_output_invalid', 'not an object'); }
    if (!['add-section', 'stop'].includes(output.operation as string) || typeof output.reason !== 'string' || Object.keys(output).some(k => !['operation', 'reason'].includes(k))) throw new HybridError('program_output_invalid', 'unsupported proposal');
    return { proposal: { operation: output.operation as ProgramProposal['operation'], reason: output.reason as string }, observedModel: result.observedModel };
  } };
}

export interface AlternationVersion {
  index: number; patch: BezierPatch; fit: FitResult; correspondenceRevision: string; proposal?: ProgramProposal; observedModel?: { provider: string; id: string };
}
export interface AlternationResult {
  versions: AlternationVersion[]; converged: boolean; stopReason: 'tolerance' | 'advisor_stop' | 'round_budget';
  usage: { modelCalls: number; solverIterations: number };
}
export interface AlternationInput {
  patch: BezierPatch; reference: Vec3[]; tolerance: number; maxRounds: number; maxIterations: number;
  /** Correspondence rebuild/refit cycles per topology (default 8). */
  correspondenceUpdates?: number;
  /** Bounds for a (possibly new) topology; fixed coordinates carry equal lower/upper values. */
  bounds(patch: BezierPatch): [number, number][];
}
/**
 * Alternates numeric continuous fitting (fixed topology, analytic gradients) with discrete program adjustment by an
 * adviser. A section change produces a new topologyRevision and correspondenceRevision, rebuilds correspondence and
 * refits; earlier versions stay in the history unchanged and their derivative domains no longer apply.
 */
export async function alternateProgramAndGeometry(input: AlternationInput, advisor: ProgramAdvisor, signal: AbortSignal): Promise<AlternationResult> {
  validatePatch(input.patch); requireThat(input.reference.length > 0 && Number.isInteger(input.maxRounds) && input.maxRounds >= 1, 'invalid_alternation');
  const versions: AlternationVersion[] = [], usage = { modelCalls: 0, solverIterations: 0 };
  let patch = input.patch;
  for (let round = 0; round < input.maxRounds; round++) {
    signal.throwIfAborted();
    // Correspondence is piecewise constant: rebuild it, fit with fixed (u,v), repeat while the loss improves.
    let fit: FitResult | undefined, samples: SurfaceSample[] = [], correspondenceRevision = '';
    for (let update = 1; update <= (input.correspondenceUpdates ?? 8); update++) {
      correspondenceRevision = `${patch.topologyRevision}:corr-${update}`;
      patch = { ...(fit?.patch ?? patch), correspondenceRevision };
      const uv = correspond(patch, input.reference);
      samples = input.reference.map((target, i) => ({ ...uv[i], target, weight: 1 }));
      const next = fitBezierPatch({ patch, samples, bounds: input.bounds(patch), maxIterations: input.maxIterations, tolerance: input.tolerance }, 'analytic-gradient', signal);
      usage.solverIterations += next.iterations;
      const improved = !fit || next.finalLoss < fit.finalLoss * 0.999;
      fit = next;
      if (fit.finalLoss <= input.tolerance || !improved) break;
    }
    if (!fit) throw new HybridError('fit_not_run');
    const version: AlternationVersion = { index: versions.length, patch: fit.patch, fit, correspondenceRevision };
    versions.push(version);
    if (fit.finalLoss <= input.tolerance) return snapshot({ versions, converged: true, stopReason: 'tolerance', usage });
    const bands = 4, residual = Array(bands).fill(0) as number[], counts = Array(bands).fill(0) as number[];
    for (const s of samples) { const b = Math.min(bands - 1, Math.floor(s.u * bands)); residual[b] += patchLoss(fit.patch, [s]); counts[b]++; }
    const diagnostics: ProgramDiagnostics = { loss: fit.finalLoss, tolerance: input.tolerance, reason: fit.reason, residualByUBand: residual.map((r, i) => counts[i] ? r / counts[i] : 0) };
    usage.modelCalls++;
    const advice = await advisor.propose({ program: { topologyRevision: fit.patch.topologyRevision, sectionsU: fit.patch.degreeU + 1, sectionsV: fit.patch.degreeV + 1 }, diagnostics }, signal);
    version.proposal = advice.proposal; version.observedModel = advice.observedModel;
    if (advice.proposal.operation === 'stop') return snapshot({ versions, converged: false, stopReason: 'advisor_stop', usage });
    patch = elevateDegreeU(fit.patch, `${input.patch.topologyRevision}/sections-${fit.patch.degreeU + 2}`);
  }
  return snapshot({ versions, converged: false, stopReason: 'round_budget', usage });
}
