// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type Derivative, type Json } from './contracts.js';
import type { EvaluationResult } from './evaluation.js';
import { nonempty, snapshot } from './validation.js';

/** Per-part capability actually achieved and tested, not inferred from a file type. */
export type PartRepresentation = 'mesh' | 'control-structure' | 'parameter-program' | 'differentiable';
export interface ReportParameter { name: string; value: number; unit: string; min: number; max: number; affects: string[]; }
export interface ReportPart {
  partId: string; label: string; required: boolean; representation: PartRepresentation; derivative: Derivative;
  residualMesh: boolean; parameters: ReportParameter[]; unmet: string[];
  metrics: { id: string; value: number; threshold: number | null; unit: string; passed: boolean | null }[];
}
/**
 * User-readable hybrid result (schema aimo/hybrid-result/v1): reference vs current, per-part controls, residual meshes,
 * derivative capability, errors and unmet requirements. `fullyParametric` is derived, never supplied by a producer.
 */
export interface HybridResultReport {
  schemaVersion: 'aimo/hybrid-result/v1'; title: string;
  assemblyRevision: string; intentRevision: string;
  profile: { id: string; version: number; hash: string; unit: string };
  previews: { reference: Json | null; current: Json | null };
  parts: ReportPart[]; metrics: ReportPart['metrics']; unmet: string[];
  evaluationPassed: boolean; fullyParametric: boolean; status: 'complete' | 'partial' | 'failed';
  convergence: { round: number; score: number }[];
  candidates: { id: string; label: string; score: number | null; accepted: boolean }[];
  stop: { reason: string; usage: Record<string, number> } | null;
  provenance: { sources: string[]; generator: string | null; bypass: boolean };
}
export function fullyParametric(parts: ReportPart[], unmet: string[], evaluationPassed: boolean): boolean {
  return evaluationPassed && unmet.length === 0 && parts.length > 0 && parts.every(p => !p.required || (p.representation !== 'mesh' && p.parameters.length > 0 && p.unmet.length === 0));
}
export function buildHybridResult(input: Omit<HybridResultReport, 'schemaVersion' | 'fullyParametric' | 'status' | 'metrics' | 'unmet' | 'evaluationPassed' | 'profile'> & { evaluation: EvaluationResult; profileUnit: string; unmet?: string[] }): HybridResultReport {
  requireThat(nonempty(input.title) && nonempty(input.assemblyRevision) && input.parts.length > 0, 'invalid_hybrid_result');
  requireThat(new Set(input.parts.map(p => p.partId)).size === input.parts.length, 'duplicate_parts');
  const e = input.evaluation;
  const metrics = e.metrics.map(m => ({ id: m.id, value: m.value, threshold: m.threshold, unit: m.unit, passed: m.passed }));
  const unmet = [...new Set([...(input.unmet ?? []), ...e.failures.map(f => 'metric:' + f), ...input.parts.flatMap(p => p.unmet.map(u => `${p.partId}:${u}`)),
    ...input.parts.filter(p => p.required && (p.representation === 'mesh' || p.parameters.length === 0)).map(p => `${p.partId}:required_edit_capability_missing`)])];
  const full = fullyParametric(input.parts, unmet, e.passed);
  const { evaluation: _e, profileUnit, unmet: _u, ...rest } = input;
  return snapshot({ ...rest, schemaVersion: 'aimo/hybrid-result/v1', profile: { id: e.profileId, version: e.profileVersion, hash: e.profileHash, unit: profileUnit },
    metrics, unmet, evaluationPassed: e.passed, fullyParametric: full, status: full ? 'complete' : input.parts.some(p => p.representation !== 'mesh' && p.parameters.length > 0) ? 'partial' : 'failed' });
}
