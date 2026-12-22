// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef } from '@aimo/contracts';
import type { ExecutionRecord } from '../records.js';
import { Store, now } from '../store.js';
import { prefixValues } from './policy-projection.js';

/**
 * Durable receipts of host executions a worker started.
 *
 * The worker's own tool loop is not where these facts live: a worker can crash, be cancelled or stop on a
 * provider failure after its probe ran, and what the probe did must still reach the parent and every later
 * worker of the same package (2026-09-24, worker `62ba6966`, probe `8cda7300`). So the identity of the call is
 * recorded when the worker's execution is admitted, and receipts are derived from the durable execution record
 * — the host's own account — whenever it changes after dispatch. Unresolved dispatched executions get receipts
 * too: an unknown write is exactly what a successor must not overlook. A receipt is keyed by execution and
 * revision: producing it again is a no-op, and each revision is registered on its work package exactly once.
 */
export interface WorkerExecutionAdmission { runId: string; toolCallId: string; taskId: string; workPackageId: string; stepId?: string; admittedAt: string }
/** Reported effects as recorded; `observation` is `complete` only when the host explicitly said so. */
export interface ReceiptEffects { created: number; deleted: number; modified?: number; truncated: boolean; observation: 'complete' | 'partial' | 'unknown'; rolledBack?: boolean }
/**
 * What the evidence says about document changes. Only `not_dispatched` and a complete observation with zero
 * changes prove that a write changed nothing; a failed, cancelled, timed-out or unresolved write otherwise
 * `may_have_applied` — outcome alone never proves the absence of an effect.
 */
export type WriteDisposition = 'read_only' | 'not_dispatched' | 'no_change_observed' | 'applied' | 'may_have_applied';
export interface WorkerExecutionReceipt {
  receiptId: string; runId: string; taskId: string; workPackageId: string; stepId?: string;
  executionId: string; revision: number; toolCallId: string;
  target: ExecutionRecord['submit']['target'];
  call: { kind: string; name?: string; lane?: string };
  outcome: ExecutionRecord['snapshot']['outcome']; completeness: ExecutionRecord['snapshot']['resultCompleteness'];
  dispatchState: ExecutionRecord['snapshot']['dispatchState'];
  dispatch: 'not_dispatched' | 'dispatched';
  sourceEvidence?: string;
  /** False only when every step was a registered read-only operation. */
  writes: boolean;
  effects: ReceiptEffects | null;
  rolledBack?: boolean;
  disposition: WriteDisposition;
  errorCode?: string; artifactRefs: ArtifactRef[]; reportRef?: ArtifactRef; recordedAt: string;
}
const ADMISSION = 'worker_execution_admission', RECEIPT = 'work_package_receipt', CHECKPOINT = 'worker_receipt_checkpoint';

/** Record which task and package a worker execution belongs to. Call before the execution is submitted. */
export function admitWorkerExecution(store: Store, admission: Omit<WorkerExecutionAdmission, 'admittedAt'>): void {
  const key = admission.runId + ':' + admission.toolCallId;
  if (!store.get(ADMISSION, key)) store.put(ADMISSION, key, { ...admission, admittedAt: now() } satisfies WorkerExecutionAdmission);
}
const settled = (snapshot: ExecutionRecord['snapshot']) => snapshot.outcome !== 'unknown' || snapshot.dispatchState === 'terminal' || snapshot.dispatchState === 'suppressed';
function dispatchOf(execution: ExecutionRecord): WorkerExecutionReceipt['dispatch'] | undefined {
  if (execution.result?.sourceEvidence === 'not_dispatched' || execution.snapshot.dispatchState === 'suppressed') return 'not_dispatched';
  if (execution.sent || ['dispatch_intent', 'observed_running', 'terminal'].includes(execution.snapshot.dispatchState)) return 'dispatched';
  // Admitted but never sent: settled means it was refused before dispatch; otherwise nothing to report yet.
  return settled(execution.snapshot) ? 'not_dispatched' : undefined;
}
function describe(execution: ExecutionRecord): WorkerExecutionReceipt['call'] {
  const call = execution.submit.operationOrCode as { kind: string; name?: unknown; lane?: unknown };
  return { kind: call.kind, ...(typeof call.name === 'string' ? { name: call.name } : {}), ...(typeof call.lane === 'string' ? { lane: call.lane } : {}) };
}
function writes(execution: ExecutionRecord): boolean {
  const call = execution.submit.operationOrCode as { kind: string; steps?: unknown[] };
  const steps = call.kind === 'sequence' && Array.isArray(call.steps) ? call.steps.length : 1;
  return (execution.readOnlySteps?.length ?? 0) !== steps;
}
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
/** Effects exactly as reported. Fields newer hosts may add (modified count, observation, rollback) are carried when present. */
function effectsOf(execution: ExecutionRecord): { effects: ReceiptEffects | null; rolledBack?: boolean } {
  const report = execution.result?.report as (Record<string, unknown> & { effects?: Record<string, unknown> | null }) | null | undefined;
  const raw = report?.effects;
  const rolledBack = raw?.rolledBack === true || report?.rolledBack === true ? true : undefined;
  if (!raw) return { effects: null, ...(rolledBack ? { rolledBack } : {}) };
  const modified = count(raw.modifiedCount);
  const observation = raw.observation === 'complete' || raw.complete === true ? 'complete' : raw.observation === 'partial' ? 'partial' : 'unknown';
  return { effects: { created: count(raw.createdCount) ?? 0, deleted: count(raw.deletedCount) ?? 0, ...(modified !== undefined ? { modified } : {}),
    truncated: raw.createdIdsTruncated === true || raw.deletedIdsTruncated === true, observation, ...(rolledBack ? { rolledBack } : {}) }, ...(rolledBack ? { rolledBack } : {}) };
}
export function writeDisposition(receipt: Pick<WorkerExecutionReceipt, 'writes' | 'dispatch' | 'effects' | 'outcome'>): WriteDisposition {
  if (!receipt.writes) return 'read_only';
  if (receipt.dispatch === 'not_dispatched') return 'not_dispatched';
  const effects = receipt.effects;
  if (effects && effects.observation === 'complete' && !effects.truncated && effects.created === 0 && effects.deleted === 0 && effects.modified === 0) return 'no_change_observed';
  return receipt.outcome === 'succeeded' ? 'applied' : 'may_have_applied';
}
/**
 * Materialize receipts for every dispatched or settled revision of the package tasks' admitted executions, then
 * return all of the package's receipts in the order they were first recorded. Idempotent; safe on any read path.
 */
export function syncPackageReceipts(store: Store, runId: string, workPackageId: string, taskIds: readonly string[]): WorkerExecutionReceipt[] {
  store.transaction(() => {
    for (const taskId of taskIds) for (const admission of prefixValues<WorkerExecutionAdmission>(store, ADMISSION, runId + ':w:' + taskId + ':')) {
      if (admission.runId !== runId || admission.taskId !== taskId || admission.workPackageId !== workPackageId) continue;
      const executionId = store.get<string>('tool_call', runId + ':' + admission.toolCallId);
      const execution = executionId ? store.get<ExecutionRecord>('execution', executionId) : undefined;
      const dispatch = execution && dispatchOf(execution);
      if (!execution || !dispatch) continue;
      const snapshot = execution.snapshot, receiptId = snapshot.executionId + ':' + snapshot.revision;
      const key = runId + ':' + workPackageId + ':' + receiptId;
      if (store.get(RECEIPT, key)) continue;
      const base = { writes: writes(execution), dispatch, ...effectsOf(execution), outcome: snapshot.outcome };
      store.put(RECEIPT, key, {
        receiptId, runId, taskId, workPackageId, ...(admission.stepId ? { stepId: admission.stepId } : {}),
        executionId: snapshot.executionId, revision: snapshot.revision, toolCallId: admission.toolCallId,
        target: execution.submit.target, call: describe(execution), completeness: snapshot.resultCompleteness, dispatchState: snapshot.dispatchState,
        ...(execution.result?.sourceEvidence ? { sourceEvidence: execution.result.sourceEvidence } : {}),
        ...base, disposition: writeDisposition(base),
        ...(snapshot.error?.code ? { errorCode: snapshot.error.code } : {}), artifactRefs: snapshot.artifactRefs.slice(0, 64),
        ...(snapshot.reportRef ? { reportRef: snapshot.reportRef } : {}), recordedAt: now(),
      } satisfies WorkerExecutionReceipt);
    }
  });
  return packageReceipts(store, runId, workPackageId);
}
export function packageReceipts(store: Store, runId: string, workPackageId: string): WorkerExecutionReceipt[] {
  return prefixValues<WorkerExecutionReceipt>(store, RECEIPT, runId + ':' + workPackageId + ':').filter(receipt => receipt.runId === runId && receipt.workPackageId === workPackageId);
}
/** The latest receipt of each execution, in first-recorded order of the executions. */
export function latestReceipts(receipts: readonly WorkerExecutionReceipt[]): WorkerExecutionReceipt[] {
  const latest = new Map<string, WorkerExecutionReceipt>();
  for (const receipt of receipts) { const prior = latest.get(receipt.executionId); if (!prior || receipt.revision >= prior.revision) latest.set(receipt.executionId, receipt); }
  return [...latest.values()];
}
/** How many of the most recent executions are shown with full detail; older ones keep identity, state and references. */
export const RECEIPT_DETAIL_LIMIT = 16;
/**
 * Projection for the parent and for later workers of the package: every execution's identity and latest state,
 * never dropped; call details and artifact lists only for the most recent ones, older ones by reference
 * (`reportRef`, readable through the package) so the projection stays bounded without losing an execution.
 */
export function receiptsView(receipts: readonly WorkerExecutionReceipt[]): Record<string, unknown>[] {
  const latest = latestReceipts(receipts);
  return latest.map((receipt, index) => {
    const detailed = index >= latest.length - RECEIPT_DETAIL_LIMIT;
    return { executionId: receipt.executionId, revision: receipt.revision, taskId: receipt.taskId, ...(receipt.stepId ? { stepId: receipt.stepId } : {}),
      outcome: receipt.outcome, completeness: receipt.completeness, dispatch: receipt.dispatch, writes: receipt.writes, disposition: receipt.disposition,
      ...(receipt.rolledBack ? { rolledBack: true } : {}), ...(receipt.errorCode ? { errorCode: receipt.errorCode } : {}), ...(receipt.reportRef ? { reportRef: receipt.reportRef } : {}),
      ...(detailed ? { call: receipt.call, ...(receipt.effects ? { effects: receipt.effects } : {}), artifactRefs: receipt.artifactRefs.slice(0, 8), ...(receipt.artifactRefs.length > 8 ? { artifactCount: receipt.artifactRefs.length } : {}) }
        : { artifactCount: receipt.artifactRefs.length }) };
  });
}
/** Receipt ids a task's transcript already holds (its starting context, its own tool results, a resume prompt). */
export function receiptCheckpoint(store: Store, taskId: string): string[] { return store.get<string[]>(CHECKPOINT, taskId) ?? []; }
export function markReceiptsDelivered(store: Store, taskId: string, receiptIds: readonly string[]): void {
  if (!receiptIds.length) return;
  store.transaction(() => {
    const prior = receiptCheckpoint(store, taskId), merged = [...new Set([...prior, ...receiptIds])];
    if (merged.length !== prior.length) store.put(CHECKPOINT, taskId, merged);
  });
}
