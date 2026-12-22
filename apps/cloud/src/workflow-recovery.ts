// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Pure policy. The caller persists admission before scheduling another model turn. */
export type ModelFailureKind = 'transport' | 'auth' | 'authentication' | 'quota' | 'request' | 'length' | 'aborted' | 'unknown';
export function classifyModelFailure(stopReason?: string, message = ''): ModelFailureKind | undefined {
  if (stopReason === 'length') return 'length';
  if (stopReason === 'aborted') return 'aborted';
  if (stopReason !== 'error') return undefined;
  // Permanent errors take precedence over transport words in nested provider messages.
  if (/\b(401|403|unauthori[sz]ed|authentication|invalid.api.key|refresh_token_reused|invalid_grant)\b/i.test(message)) return 'auth';
  if (/usage[\s_-]+limit[\s_-]+(?:has[\s_-]+been[\s_-]+)?reached|quota[\s_-]+exceeded|insufficient_quota|\b(429|quota|rate.limit|insufficient.credit)\b/i.test(message)) return 'quota';
  if (/\b(400|invalid.request|context.length|maximum.context)\b/i.test(message)) return 'request';
  if (/WebSocket closed 1006\b|\b(ECONNRESET|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)\b|connection reset|network timeout/i.test(message)) return 'transport';
  return 'unknown';
}

export interface RecoveryBudget { attempts: number; transports: number; stalls: number; progress: number; normalAttempts: number; }
export interface RecoveryFacts {
  phase: string; stopped?: string; failure?: ModelFailureKind; cancelled: boolean; shuttingDown: boolean;
  complete: boolean; unsafe: boolean; completionRejected: boolean; repairableCompletion: boolean;
  verifiedProgress: number;
}
export type RecoveryDecision = { kind: 'stop'; reason: 'blocked' | 'total' | 'transport' | 'stalled' } | { kind: 'continue'; cause: 'transport' | 'repair' | 'unfinished'; delayMs: number; budget: RecoveryBudget };
export function decideRecovery(budget: RecoveryBudget, facts: RecoveryFacts): RecoveryDecision {
  if (facts.complete || facts.phase !== 'running' || facts.cancelled || facts.shuttingDown || facts.unsafe
    || facts.completionRejected && !facts.repairableCompletion
    || facts.failure && facts.failure !== 'transport'
    || !facts.failure && facts.stopped !== 'stop') return { kind: 'stop', reason: 'blocked' };
  if (budget.attempts >= 8) return { kind: 'stop', reason: 'total' };
  if (facts.failure === 'transport') {
    if (budget.transports >= 2) return { kind: 'stop', reason: 'transport' };
    return { kind: 'continue', cause: 'transport', delayMs: budget.transports ? 5000 : 2000, budget: { ...budget, attempts: budget.attempts + 1, transports: budget.transports + 1 } };
  }
  const progressed = facts.verifiedProgress > budget.progress;
  const stalls = progressed ? 0 : budget.normalAttempts ? budget.stalls + 1 : 0;
  if (stalls >= 2) return { kind: 'stop', reason: 'stalled' };
  return { kind: 'continue', cause: facts.completionRejected ? 'repair' : 'unfinished', delayMs: 0,
    budget: { ...budget, attempts: budget.attempts + 1, normalAttempts: budget.normalAttempts + 1, stalls, progress: Math.max(budget.progress, facts.verifiedProgress) } };
}

/** Poll only the local cancellation predicate; no model or host work happens during this wait. */
export async function waitForRecovery(milliseconds: number, cancelled: () => boolean): Promise<boolean> {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (cancelled()) return false;
    await new Promise(resolve => setTimeout(resolve, Math.min(50, Math.max(0, deadline - Date.now()))));
  }
  return !cancelled();
}

/** Stable ordering makes the primary error and pagination independent of collector order. Exceptions propagate. */
export function completionReport(checkedRevision: number, collectors: Array<() => import('@aimo/contracts').CompletionUnmet[]>, offset = 0): import('@aimo/contracts').CompletionReport {
  const unmet = [...new Map(collectors.flatMap(collect => collect()).map(entry => [entry.id, entry])).values()]
    .sort((a, b) => completionPriority(a.code) - completionPriority(b.code) || a.id.localeCompare(b.id));
  return { status: unmet.length ? 'unmet' : 'verified', checkedRevision, unmet: unmet.slice(offset, offset + 64),
    ...(offset + 64 < unmet.length ? { nextCursor: String(offset + 64) } : {}) };
}

// E8 retains the legacy primary refusal while collecting every unmet condition.
function completionPriority(code: string): number {
  const order = ['completion_unverified', 'lightweight_delivery_required', 'model_file_delivery_required', 'creation_unverified', 'gh_delivery_required', 'rhino_delivery_required', 'host_delivery_required', 'visual_declaration_required', 'visual_evidence_blocked', 'visual_review_required', 'worker_required_pending', 'detail_transfer_quality_required', 'plan_incomplete'];
  const index = order.indexOf(code); return index < 0 ? order.length : index;
}
