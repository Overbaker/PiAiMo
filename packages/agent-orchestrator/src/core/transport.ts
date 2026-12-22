// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Transport failure classification and the bounded resume schedule for worker model requests.
 *
 * Only a transient transport failure is resumed: a connection reset or timeout (including Node's unclassified
 * `fetch failed`, which is how a dropped connection surfaced in the 2026-09-24 incident), a retryable 5xx, or a 429
 * that is not quota exhaustion. Authentication, quota exhaustion, invalid requests, length stops and explicit aborts
 * are never resumed by this path, and neither is anything the classifier does not recognise.
 */
export type TransportFailureClass = 'transient' | 'auth' | 'quota' | 'invalid_request' | 'length' | 'aborted' | 'unclassified';
export interface TransportFailure {
  class: TransportFailureClass;
  /** Short identifier of the rule that matched; never provider text. */
  code: string;
  /** Provider retry-after hint in milliseconds, when the error text carried one. */
  retryAfterMs?: number;
}
/** Resumes per work package, shared by every worker of the package and never reset by restart. */
export const TRANSPORT_RESUME_LIMIT = 2;
/** Delay before the first and the second resume. */
export const TRANSPORT_RESUME_DELAYS_MS: readonly number[] = [2_000, 5_000];
/** A provider retry-after hint is honoured up to this bound. */
export const TRANSPORT_RETRY_AFTER_CAP_MS = 30_000;

const rules: readonly { class: TransportFailureClass; code: string; pattern: RegExp }[] = [
  { class: 'auth', code: 'auth', pattern: /\b40[13]\b|unauthori[sz]ed|forbidden|authenticat|invalid[ _-]?api[ _-]?key|incorrect api key|permission[ _-]?denied|access[ _-]?denied/i },
  { class: 'quota', code: 'quota_exhausted', pattern: /insufficient[ _-]?quota|quota|billing|out of budget|usage[ _-]?limit|credit balance|available balance|FreeUsageLimitError|GoUsageLimitError/i },
  { class: 'invalid_request', code: 'invalid_request', pattern: /\b(?:400|404|413|422)\b|invalid[ _-]?request|bad request|context[ _-]?length|maximum context|prompt is too long|unsupported parameter/i },
  { class: 'transient', code: 'rate_limited', pattern: /\b429\b|rate[ _-]?limit|too many requests/i },
  { class: 'transient', code: 'server_error', pattern: /\b(?:500|502|503|504|520|521|522|524|529)\b|overloaded|service[ _-]?unavailable|bad gateway|gateway[ _-]?time-?out|internal[ _-]?server[ _-]?error|server[ _-]?error/i },
  { class: 'transient', code: 'connection_reset', pattern: /ECONNRESET|connection[ _-]?(?:reset|error|lost|refused|closed)|ECONNREFUSED|EPIPE|socket hang up|other side closed|reset before headers|upstream[ _-]?connect|network[ _-]?error|EAI_AGAIN|ENOTFOUND|getaddrinfo|terminated|stream ended|ended without|premature close/i },
  { class: 'transient', code: 'timeout', pattern: /ETIMEDOUT|timed? ?out|timeout/i },
  // An unclassified `fetch failed` carries no cause; it is how a dropped connection reaches the worker.
  { class: 'transient', code: 'fetch_failed', pattern: /fetch failed/i },
];

function retryAfter(text: string): number | undefined {
  const match = /retry[- _]?after["':=\s]*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)?/i.exec(text)
    ?? /(?:try again|retry) in (\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)\b/i.exec(text);
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return undefined;
  return Math.round(match[2]?.toLowerCase().startsWith('m') ? value : value * 1000);
}

/** Classify a failed assistant message (Pi's `stopReason` + `errorMessage`). */
export function classifyTransportFailure(message: { stopReason?: string; errorMessage?: string }): TransportFailure {
  if (message.stopReason === 'aborted') return { class: 'aborted', code: 'aborted' };
  if (message.stopReason === 'length') return { class: 'length', code: 'length' };
  const text = message.errorMessage ?? '';
  const rule = rules.find(candidate => candidate.pattern.test(text));
  if (!rule) return { class: 'unclassified', code: 'unclassified' };
  const hint = rule.class === 'transient' ? retryAfter(text) : undefined;
  return { class: rule.class, code: rule.code, ...(hint !== undefined ? { retryAfterMs: hint } : {}) };
}

/**
 * Delay before resume `attempt` (1-based) of a package, or undefined when the package has no resume left.
 * A retry-after hint lengthens the delay up to the cap; it never shortens the schedule.
 */
export function transportResumeDelay(attempt: number, retryAfterMs?: number): number | undefined {
  if (!Number.isSafeInteger(attempt) || attempt < 1 || attempt > TRANSPORT_RESUME_LIMIT) return undefined;
  const scheduled = TRANSPORT_RESUME_DELAYS_MS[attempt - 1]!;
  const hint = retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? Math.min(retryAfterMs, TRANSPORT_RETRY_AFTER_CAP_MS) : 0;
  return Math.max(scheduled, hint);
}
