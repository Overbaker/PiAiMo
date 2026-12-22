// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionSnapshot } from '@aimo/contracts';
import type { ExecutionReceipt } from '@aimo/host-api';

export const EXECUTION_WAIT_MS = 120_000;
/** A wait returns early once every unsettled execution is still unsent after this grace (checked every poll). */
export const UNSENT_GRACE_MS = 15_000;
export const UNSENT_POLL_MS = 2_000;
export const UNRESOLVED_EXECUTION_GUIDANCE = 'This execution is unresolved; its host effect is unknown. Reconcile the original execution once with aimo_execution action=reconcile, inspect the target document state read-only, and report the uncertainty to the person. Do not replay the write.';

export function executionResolved(snapshot: ExecutionSnapshot): boolean {
  return ['terminal', 'suppressed'].includes(snapshot.dispatchState);
}

export function executionUnresolved(snapshot: ExecutionSnapshot, deadlineUtc?: string, now = Date.now()): boolean {
  if (executionResolved(snapshot)) return false;
  return snapshot.outcome === 'unknown' && (snapshot.error?.code === 'execution_unresolved' || snapshot.error?.category === 'transport')
    || deadlineUtc !== undefined && Date.parse(deadlineUtc) <= now;
}

export function withResolutionGuidance(receipt: ExecutionReceipt): ExecutionReceipt {
  return receipt.outcome === 'unknown' ? { ...receipt, report: { ...receipt.report,
    unresolved: true, guidance: UNRESOLVED_EXECUTION_GUIDANCE } } : receipt;
}
