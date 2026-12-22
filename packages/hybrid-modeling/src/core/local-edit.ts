// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Vec3 } from './contracts.js';
import { verifyProfile, type EvaluationProfile, type EvaluationResult, type Metric } from './evaluation.js';
import { inRegion, validateIntent, type IntentRevision } from './intent.js';
import { bounds, diagonal, distance } from './mesh.js';
import { snapshot } from './validation.js';

/** A parametric surface evaluator (u,v) -> xyz. Parameter correspondence defines "the same place" before and after. */
export type SurfaceMap = (u: number, v: number) => Vec3;
export interface InterfaceAnchor { id: string; u: number; v: number; point: Vec3; }
export interface LocalEditInput {
  profile: EvaluationProfile; intent: IntentRevision; baseline: SurfaceMap; candidate: SurfaceMap; candidateId: string;
  interfaces?: InterfaceAnchor[]; grid?: number;
}
function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}
/**
 * Local edit success and preservation drift (design §8 defaults): targets within editTolerance, protected-region P95
 * displacement within protectedP95Ratio of the baseline diagonal, and interface anchors within interfaceTolerance.
 * Every tolerance comes from the frozen profile; results carry its hash.
 */
export function evaluateLocalEdit(input: LocalEditInput): EvaluationResult {
  verifyProfile(input.profile); validateIntent(input.intent);
  requireThat(input.profile.intentRevision === input.intent.revision, 'profile_intent_mismatch');
  const t = input.profile.thresholds, grid = input.grid ?? 16; requireThat(Number.isInteger(grid) && grid >= 2 && grid <= 128, 'invalid_grid');
  const samples: { u: number; v: number }[] = [];
  for (let i = 0; i <= grid; i++) for (let j = 0; j <= grid; j++) samples.push({ u: i / grid, v: j / grid });
  const diag = diagonal(bounds(samples.map(s => input.baseline(s.u, s.v)))); requireThat(diag > 0, 'degenerate_reference');
  const metrics: Metric[] = [];
  for (const target of input.intent.targets) {
    const gap = distance(input.candidate(target.u, target.v), target.point), tol = t.editTolerance * diag;
    metrics.push({ id: 'edit.' + target.id, kind: 'edit-target', value: gap, threshold: tol, unit: input.profile.unit, passed: gap <= tol, gating: true });
  }
  const protectedSamples = [
    ...input.intent.protectedAnchors.map(a => ({ u: a.u, v: a.v })),
    ...samples.filter(s => input.intent.protectedRegions.some(r => inRegion(r, s.u, s.v))),
  ];
  // Everything outside edit regions is implicitly preserved unless the intent names neighbours that must follow.
  const outside = samples.filter(s => !input.intent.editRegions.some(r => inRegion(r, s.u, s.v)));
  const drift = (list: { u: number; v: number }[]) => list.map(s => distance(input.candidate(s.u, s.v), input.baseline(s.u, s.v)));
  const protectedP95 = percentile(drift(protectedSamples), 0.95), tolP = t.protectedP95Ratio * diag;
  metrics.push({ id: 'protected.p95', kind: 'protected-p95', value: protectedP95, threshold: tolP, unit: input.profile.unit, passed: protectedP95 <= tolP, gating: protectedSamples.length > 0 });
  metrics.push({ id: 'outside-edit.p95', kind: 'protected-p95', value: percentile(drift(outside), 0.95), threshold: null, unit: input.profile.unit, passed: null, gating: false });
  for (const anchor of input.interfaces ?? []) {
    const gap = distance(input.candidate(anchor.u, anchor.v), anchor.point), tol = t.interfaceTolerance * diag;
    metrics.push({ id: 'interface.' + anchor.id, kind: 'interface', value: gap, threshold: tol, unit: input.profile.unit, passed: gap <= tol, gating: true });
  }
  const failures = metrics.filter(m => m.gating && m.passed === false).map(m => m.id);
  return snapshot({ profileId: input.profile.id, profileVersion: input.profile.version, profileHash: input.profile.hash, candidate: input.candidateId, metrics, failures, passed: failures.length === 0, referenceDiagonal: diag });
}
