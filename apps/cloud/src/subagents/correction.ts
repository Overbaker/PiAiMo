// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef } from '@aimo/contracts';
import { latestReceipts, type WorkerExecutionReceipt } from './execution-receipts.js';

/**
 * What a correction tells the worker about its package, derived from recorded evidence only.
 *
 * `compile_only`: no host execution of the package is recorded as dispatched (candidates may have been saved).
 * `applied`: at least one write succeeded on the host. `uncertain`: a write failed, was cancelled, timed out or is
 * unresolved after dispatch, and nothing proves it changed nothing — so it may have applied. `executed`: read-only
 * executions succeeded and every write is proven not to have changed a document (not dispatched, or a complete
 * observation with zero changes). `failed`: executions failed and none of them can have written.
 * Outcome alone never becomes "nothing was applied": the earlier fixed prefix "kept its host writes" claimed writes
 * compile-only packages never made, and the opposite claim for a failed write would be just as unfounded.
 */
export type PackageState = 'compile_only' | 'executed' | 'applied' | 'uncertain' | 'failed';
export function packageState(receipts: readonly WorkerExecutionReceipt[]): PackageState {
  const latest = latestReceipts(receipts);
  if (!latest.length) return 'compile_only';
  if (latest.some(receipt => receipt.disposition === 'applied')) return 'applied';
  if (latest.some(receipt => receipt.disposition === 'may_have_applied')) return 'uncertain';
  if (latest.some(receipt => receipt.outcome === 'succeeded')) return 'executed';
  return 'failed';
}
const ids = (receipts: readonly WorkerExecutionReceipt[]) => receipts.slice(0, 8).map(receipt => receipt.executionId + (receipt.rolledBack ? ' (host reported rollback)' : '')).join(', ') + (receipts.length > 8 ? ', …' : '');
export function stateSentence(receipts: readonly WorkerExecutionReceipt[], validation?: string): string {
  const latest = latestReceipts(receipts), state = packageState(receipts);
  if (state === 'compile_only') return 'State: compile-only. The previous output was saved' + (validation ? ' (compile check: ' + validation + ')' : '') + '; no host execution of this package is recorded as dispatched.';
  const applied = latest.filter(receipt => receipt.disposition === 'applied');
  const uncertain = latest.filter(receipt => receipt.disposition === 'may_have_applied');
  const readOnly = latest.filter(receipt => receipt.disposition === 'read_only' && receipt.outcome === 'succeeded');
  const unchanged = latest.filter(receipt => receipt.disposition === 'not_dispatched' || receipt.disposition === 'no_change_observed');
  const failed = latest.filter(receipt => receipt.outcome !== 'succeeded' && receipt.disposition !== 'may_have_applied');
  const maybe = uncertain.length ? ' ' + uncertain.length + ' write execution(s) failed or are unresolved after dispatch and may have changed documents (' + ids(uncertain) + '); re-read the target before relying on its state.' : '';
  const reads = readOnly.length ? ' ' + readOnly.length + ' read-only execution(s) succeeded (' + ids(readOnly) + ').' : '';
  if (state === 'applied') return 'State: applied. ' + applied.length + ' host write(s) succeeded and remain in the documents (' + ids(applied) + ').' + maybe + reads;
  if (state === 'uncertain') return 'State: uncertain.' + maybe + reads;
  const proven = unchanged.length ? ' ' + unchanged.length + ' write execution(s) are proven to have changed nothing (not dispatched, or fully observed with no change): ' + ids(unchanged) + '.' : ' No write execution ran.';
  if (state === 'executed') return 'State: executed.' + reads + proven;
  return 'State: failed. ' + failed.length + ' execution(s) failed (' + ids(failed) + ').' + proven;
}
/** The correction prompt: facts, the exact baseline and the fixed difference-only instruction. */
export function correctionInstruction(input: { receipts: readonly WorkerExecutionReceipt[]; baseline?: ArtifactRef; validation?: string; difference: string }): string {
  return ['The parent reviewed this work package and asks for a correction.', stateSentence(input.receipts, input.validation),
    input.baseline ? 'Baseline: ' + input.baseline.artifactId + '@' + input.baseline.version + ' (in your inputRefs). Correct that exact version.' : 'Baseline: no candidate has been saved yet in this package.',
    'Change only what the difference below requires; do not rewrite the whole candidate. Save the corrected result and report exactly what changed relative to the baseline.',
    'Difference:', input.difference].join('\n');
}
