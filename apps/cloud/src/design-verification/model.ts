// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { DesignBasisScope, DesignCriterion, DesignEvaluation, DesignVerificationProjection } from '@aimo/contracts';
export type { DesignBasisScope, DesignCriterion, DesignEvaluation, DesignVerificationProjection } from '@aimo/contracts';
export const DESIGN_EVALUATOR_VERSION = '1';
export function canonicalDesignJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalDesignJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => JSON.stringify(k) + ':' + canonicalDesignJson(v)).join(',') + '}';
  return JSON.stringify(value) ?? 'null';
}
export function designDigest(value: unknown): string { return 'sha256:' + createHash('sha256').update(canonicalDesignJson(value)).digest('hex'); }
/** Scope manifest is deliberately excluded: unrelated requirements do not invalidate this criterion. */
export function designEvaluationFingerprint(scope: DesignBasisScope, criterion: DesignCriterion): string {
  return designDigest({ projectId: scope.projectId, directionId: scope.directionId, criterionId: criterion.criterionId, definitionDigest: criterion.definitionDigest, targets: [...criterion.targets].sort((a,b) => canonicalDesignJson(a).localeCompare(canonicalDesignJson(b))), evaluatorVersion: DESIGN_EVALUATOR_VERSION });
}
/** Construct only after authorization and exact immutable execution/input identity checks. Never deserialize project files as this type. */
export interface AuthorizedDesignEvidence {
  admitted: true;
  criterion?: DesignCriterion;
  evidenceRef: string;
  dependencyFingerprint: string;
  observedAt: string;
  freshUntil?: string;
  supersedes?: string[];
  measurements?: Array<{ metric: string; unit: string; value: number; resourceId: string; version: string }>;
  review?: { accepted: boolean; acceptanceMethod: string; obligationId: string };
  fact?: { accepted: boolean; acceptanceMethod: string; complete: boolean };
}
export function designVerificationCounts(criteria: DesignCriterion[], evaluations: DesignEvaluation[]): DesignVerificationProjection['counts'] {
  const counts = { required: { satisfied: 0, violated: 0, unknown: 0, stale: 0 }, advisory: { satisfied: 0, violated: 0, unknown: 0, stale: 0 } };
  const seen = new Set<string>();
  for (const c of criteria) {
    const key = c.criterionId + ':' + canonicalDesignJson(c.targets);
    if (seen.has(key)) continue;
    seen.add(key);
    const matches = evaluations.filter(e => e.criterionId === c.criterionId && e.definitionDigest === c.definitionDigest);
    counts[c.importance][matches.length === 1 ? matches[0]!.verdict : 'unknown']++;
  }
  return counts;
}
