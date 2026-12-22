// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { DatabaseSync } from 'node:sqlite';
import type { RunRecord } from './records.js';

/**
 * Task 3.5 evaluation over already recorded runs: first effective tool latency, model turns,
 * invalid tool calls and task success, grouped by the pinned skill bundle so a dedicated-skill
 * release can be compared with the one before it on the same scenarios. It reads existing run
 * diagnostics only; it never starts a model, and its no-progress signal is an observation, never
 * a refusal.
 */
export interface RecordedRun {
  runId: string;
  conversationId: string;
  scenario: string;
  bundle: string;
  phase: string;
  outcome: string | null;
  modelTurns: number;
  invalidToolCalls: number;
  firstEffectiveToolMs: number | null;
}
export interface Distribution { count: number; min: number | null; median: number | null; p90: number | null; max: number | null; mean: number | null }
export interface GroupEvaluation {
  bundle: string;
  runs: number;
  terminal: number;
  succeeded: number;
  /** succeeded / terminal; null when no run has finished. Unfinished runs are not failures. */
  successRate: number | null;
  firstEffectiveToolMs: Distribution;
  /** Terminal runs that never reached an effective tool call. */
  withoutEffectiveTool: number;
  modelTurns: Distribution;
  invalidToolCalls: { total: number; perRun: number | null };
  /** Observation only: runs spending at least `noProgressTurns` turns without an effective tool. */
  noProgressObserved: string[];
}
export interface Evaluation {
  generatedFrom: 'recorded-runs';
  noProgressPolicy: 'observe-only';
  noProgressTurns: number;
  groups: GroupEvaluation[];
  comparison?: { baseline: string; candidate: string; scenarios: string[]; delta: { successRate: number | null; medianFirstEffectiveToolMs: number | null; medianModelTurns: number | null; invalidToolCallsPerRun: number | null } };
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function distribution(values: number[]): Distribution {
  const sorted = values.filter(finite).sort((a, b) => a - b);
  if (!sorted.length) return { count: 0, min: null, median: null, p90: null, max: null, mean: null };
  const at = (quantile: number) => sorted[Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1)]!;
  const middle = sorted.length / 2;
  const median = sorted.length % 2 ? sorted[Math.floor(middle)]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return { count: sorted.length, min: sorted[0]!, median, p90: at(0.9), max: sorted.at(-1)!, mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length };
}

/** Projects a stored run record; the scenario is the frozen user intent unless the caller names one. */
export function recordedRun(record: RunRecord, scenario?: (record: RunRecord) => string): RecordedRun {
  const metrics = record.metrics ?? { modelTurns: 0, invalidToolCalls: 0 };
  return {
    runId: record.run.runId, conversationId: record.run.conversationId,
    scenario: scenario ? scenario(record) : record.run.frozenInput?.intent?.trim() ?? '',
    bundle: record.bundle?.manifest?.contentHash ?? 'unknown',
    phase: record.run.phase, outcome: record.run.outcome ?? null,
    modelTurns: finite(metrics.modelTurns) ? metrics.modelTurns : 0,
    invalidToolCalls: finite(metrics.invalidToolCalls) ? metrics.invalidToolCalls : 0,
    firstEffectiveToolMs: finite(metrics.firstEffectiveToolMs) ? metrics.firstEffectiveToolMs : null,
  };
}

export function evaluateRuns(runs: RecordedRun[], options: { noProgressTurns?: number; baseline?: string; candidate?: string } = {}): Evaluation {
  const noProgressTurns = options.noProgressTurns ?? 8;
  const byBundle = new Map<string, RecordedRun[]>();
  for (const run of runs) byBundle.set(run.bundle, [...(byBundle.get(run.bundle) ?? []), run]);
  const group = (bundle: string, members: RecordedRun[]): GroupEvaluation => {
    const terminal = members.filter(run => run.phase === 'terminal');
    const succeeded = terminal.filter(run => run.outcome === 'succeeded').length;
    const invalid = members.reduce((sum, run) => sum + run.invalidToolCalls, 0);
    return {
      bundle, runs: members.length, terminal: terminal.length, succeeded,
      successRate: terminal.length ? succeeded / terminal.length : null,
      firstEffectiveToolMs: distribution(members.flatMap(run => run.firstEffectiveToolMs === null ? [] : [run.firstEffectiveToolMs])),
      withoutEffectiveTool: terminal.filter(run => run.firstEffectiveToolMs === null).length,
      modelTurns: distribution(members.map(run => run.modelTurns)),
      invalidToolCalls: { total: invalid, perRun: members.length ? invalid / members.length : null },
      noProgressObserved: members.filter(run => run.firstEffectiveToolMs === null && run.modelTurns >= noProgressTurns).map(run => run.runId),
    };
  };
  const groups = [...byBundle.entries()].map(([bundle, members]) => group(bundle, members)).sort((a, b) => a.bundle.localeCompare(b.bundle));
  const evaluation: Evaluation = { generatedFrom: 'recorded-runs', noProgressPolicy: 'observe-only', noProgressTurns, groups };
  if (options.baseline && options.candidate) {
    // Paired comparison: only scenarios recorded under both bundles, so the delta is like for like.
    const scenarios = (bundle: string) => new Set((byBundle.get(bundle) ?? []).map(run => run.scenario));
    const shared = [...scenarios(options.baseline)].filter(scenario => scenarios(options.candidate!).has(scenario)).sort();
    const paired = (bundle: string) => group(bundle, (byBundle.get(bundle) ?? []).filter(run => shared.includes(run.scenario)));
    const before = paired(options.baseline); const after = paired(options.candidate);
    const minus = (a: number | null, b: number | null) => a === null || b === null ? null : a - b;
    evaluation.comparison = { baseline: options.baseline, candidate: options.candidate, scenarios: shared, delta: {
      successRate: minus(after.successRate, before.successRate),
      medianFirstEffectiveToolMs: minus(after.firstEffectiveToolMs.median, before.firstEffectiveToolMs.median),
      medianModelTurns: minus(after.modelTurns.median, before.modelTurns.median),
      invalidToolCallsPerRun: minus(after.invalidToolCalls.perRun, before.invalidToolCalls.perRun),
    } };
  }
  return evaluation;
}

/**
 * Reads run records from a copy of a Cloud volume's `aimo.sqlite`, read-only. It never takes the
 * volume owner lock, so point it at a snapshot, not at a live production volume.
 */
export function readRecordedRuns(databasePath: string): RunRecord[] {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try { return (db.prepare("SELECT data FROM records WHERE bucket='run'").all() as Array<{ data: string }>).map(row => JSON.parse(row.data) as RunRecord); }
  finally { db.close(); }
}
