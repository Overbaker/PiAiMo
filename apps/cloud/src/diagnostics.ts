// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Internal fault attribution.
 *
 * A 5xx that is not a published protocol error carries a deliberately generic message, so the
 * only way back to its cause is the traceId the caller already sees. Without a record keyed by
 * that traceId the error is unattributable: a Connector upload can fail with HTTP 500 twice in a
 * row and leave nothing behind on either side (2026-09-14 execution dd9cee85).
 *
 * Records go to stderr as one JSON line, not to SQLite: the store is itself a plausible fault
 * source, and a diagnostic that needs a writable database disappears exactly when it is needed.
 *
 * Nothing here may carry request bodies, uploaded bytes, cookies, bearer tokens or upload/download
 * tickets. Route identity plus the resource id is enough to locate the call; the payload is not.
 */
export interface FaultContext {
  operationId?: string;
  /** Path `{id}` only. Never `{ticket}` — download tickets are bearer secrets. */
  resourceId?: string;
  actorKind?: 'user' | 'device' | 'uploadTicket' | 'anonymous';
}
export interface FaultRecord extends FaultContext {
  ts: string;
  level: 'error';
  event: 'internal_fault';
  traceId: string;
  faultClass: string;
  message: string;
  stack?: string;
}
/** Bound one field so a hostile or looping input cannot turn the log into the incident. */
const bounded = (value: string, max = 512): string => (value.length > max ? value.slice(0, max) + '…' : value);
export function faultRecord(error: unknown, traceId: string, context: FaultContext, withStack: boolean): FaultRecord {
  const failure = error instanceof Error ? error : undefined;
  return {
    ts: new Date().toISOString(),
    level: 'error',
    event: 'internal_fault',
    traceId,
    ...(context.operationId ? { operationId: context.operationId } : {}),
    ...(context.resourceId ? { resourceId: context.resourceId } : {}),
    ...(context.actorKind ? { actorKind: context.actorKind } : {}),
    faultClass: bounded(failure?.constructor?.name ?? typeof error, 96),
    message: bounded(failure?.message ?? String(error)),
    ...(withStack && failure?.stack ? { stack: bounded(failure.stack, 4096) } : {}),
  };
}
export class FaultLog {
  constructor(private sink: (line: string) => void = line => process.stderr.write(line), private readonly withStack = process.env.AIMO_LOG_STACK === '1') {}
  /** Returns the record so callers can assert on it without scraping the sink. */
  record(error: unknown, traceId: string, context: FaultContext): FaultRecord {
    const record = faultRecord(error, traceId, context, this.withStack);
    // A broken sink must not replace the original fault with a logging fault.
    try { this.sink(JSON.stringify(record) + '\n'); } catch { /* ignore */ }
    return record;
  }
  /** Test seam: redirect this log's sink and restore it. */
  redirect(sink: (line: string) => void): () => void {
    const previous = this.sink;
    this.sink = sink;
    return () => { this.sink = previous; };
  }
}
/**
 * Faults raised deep inside the model tool layer have no request to hang an injected log on.
 * They share one process-wide log rather than each growing its own plumbing; `redirect` gives
 * tests a seam without turning the logger into a constructor argument on every call path.
 */
export const sharedFaultLog = new FaultLog();
