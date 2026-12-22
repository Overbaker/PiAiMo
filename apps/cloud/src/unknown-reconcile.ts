// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionRecord } from './records.js';
import type { Store } from './store.js';

export interface ReconcileState { attempts: number; nextAt: number; notRunning?: boolean; reason?: 'host_process_replaced' }
/** Capacity evidence is separate from immutable execution/result facts. */
export function holdsCapacity(record: ExecutionRecord, notRunning: boolean, at = Date.now()): boolean {
  if (!record.sent) return false;
  if (record.snapshot.outcome !== 'unknown' && ['terminal', 'suppressed'].includes(record.snapshot.dispatchState)) return false;
  return !(record.snapshot.outcome === 'unknown' && Date.parse(record.submit.deadlineUtc) <= at && notRunning);
}

export class UnknownReconciler {
  constructor(readonly store: Store, readonly query: (executionId: string) => boolean) {
    store.db.exec(`CREATE INDEX IF NOT EXISTS executions_unknown_deadline ON records(
      json_extract(data,'$.sent'), json_extract(data,'$.snapshot.outcome'),
      unixepoch(json_extract(data,'$.submit.deadlineUtc'),'subsec') * 1000
    ) WHERE bucket='execution'`);
  }
  state(id: string): ReconcileState | undefined { return this.store.get<ReconcileState>('unknown_reconcile', id); }
  notRunning(id: string): boolean { return this.state(id)?.notRunning === true; }
  receipt(id: string, activity: 'running' | 'not_running' | 'unknown', reason?: 'host_process_replaced'): void {
    if (activity !== 'not_running') return;
    const prior = this.state(id) ?? { attempts: 0, nextAt: 0 };
    this.store.put('unknown_reconcile', id, { ...prior, notRunning: true, ...(reason ? { reason } : {}) });
  }
  tick(at = Date.now()): void {
    // Only deserialize a bounded batch of due unknowns. The partial index excludes other buckets.
    const due = this.store.db.prepare(`SELECT e.data FROM records e
      LEFT JOIN records r ON r.bucket='unknown_reconcile' AND r.id=e.id
      WHERE e.bucket='execution' AND json_extract(e.data,'$.sent')=1
        AND json_extract(e.data,'$.snapshot.outcome')='unknown'
        AND unixepoch(json_extract(e.data,'$.submit.deadlineUtc'),'subsec') * 1000 <= ?
        AND coalesce(json_extract(r.data,'$.notRunning'),0)=0
        AND coalesce(json_extract(r.data,'$.attempts'),0)<12
        AND coalesce(json_extract(r.data,'$.nextAt'),unixepoch(json_extract(e.data,'$.submit.deadlineUtc'),'subsec') * 1000 + 30000) <= ?
      ORDER BY coalesce(json_extract(r.data,'$.nextAt'),0), e.id LIMIT 32`).all(at, at);
    for (const entry of due) {
      const record = JSON.parse(String(entry.data)) as ExecutionRecord;
      if (!record.sent || record.snapshot.outcome !== 'unknown') continue;
      const deadline = Date.parse(record.submit.deadlineUtc);
      if (!Number.isFinite(deadline) || deadline > at) continue;
      const id = record.submit.executionId;
      const state = this.state(id) ?? { attempts: 0, nextAt: deadline + 30_000 };
      if (state.notRunning || state.attempts >= 12 || at < state.nextAt) continue;
      // Persist the attempt before sending, so a process crash cannot reset the budget.
      const next = { ...state, attempts: state.attempts + 1, nextAt: at + ([60_000, 120_000][state.attempts] ?? 300_000) };
      this.store.put('unknown_reconcile', id, next);
      if (!this.query(id)) this.store.put('unknown_reconcile', id, { ...state, nextAt: at + 30_000 });
    }
  }
}
