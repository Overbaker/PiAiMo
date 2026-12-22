// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { hash, parse, scopeKey, MemoryError } from '../contracts/index.js';
import type { BackfillRecord, BackfillRequest, BackfillPage, Scope, Policy, KVStore, Job } from '../contracts/index.js';
import { LearningQueue } from './queue.js';

/** Explicit host-fed historical pages. The module never scans ambient chat directories. */
export class HistoricalImport {
  constructor(private readonly store: KVStore, private readonly queue: LearningQueue) {}
  create(scope: Scope, raw: BackfillRequest, policy: Policy): BackfillRecord {
    const request = parse<BackfillRequest>('backfill', raw);
    if (request.from > request.through) throw new MemoryError('backfill_range_invalid');
    const id = hash({ scope, key: request.key }), key = scopeKey(scope) + ':' + id;
    return this.store.transaction(() => {
      const previous = this.store.get<BackfillRecord>('backfills', key);
      if (previous) { if (hash(previous.request) !== hash(request)) throw new MemoryError('idempotency_conflict'); return previous; }
      const record: BackfillRecord = { id, scope, request, cursor: request.from - 1, state: 'open', imported: 0, missing: 0, committedCostCeiling: 0, maxAttempts: policy.maxAttempts, attemptCostLimit: policy.attemptCostLimit };
      this.store.insert('backfills', key, record); return record;
    });
  }
  get(scope: Scope, id: string): BackfillRecord {
    const record = this.store.get<BackfillRecord>('backfills', scopeKey(scope) + ':' + id);
    if (!record) throw new MemoryError('backfill_not_found'); return record;
  }
  append(scope: Scope, id: string, raw: BackfillPage, policy: Policy): BackfillRecord {
    const page = parse<BackfillPage>('backfillPage', raw);
    return this.store.transaction(() => {
      const record = this.get(scope, id), receiptKey = scopeKey(scope) + ':' + id + ':' + hash(page.key);
      const prior = this.store.get<{ hash: string; result: BackfillRecord }>('backfill_pages', receiptKey);
      if (prior) { if (prior.hash !== hash(page)) throw new MemoryError('idempotency_conflict'); return prior.result; }
      if (record.state !== 'open') throw new MemoryError('backfill_not_open');
      if (page.expectedCursor !== record.cursor || page.through <= record.cursor || page.through > record.request.through) throw new MemoryError('backfill_cursor_conflict');
      if (policy.maxAttempts > record.maxAttempts || policy.attemptCostLimit > record.attemptCostLimit) throw new MemoryError('backfill_budget_policy_changed');
      let next = record.cursor + 1;
      const gaps: { from: number; through: number }[] = [];
      for (const event of page.events) {
        if (scopeKey(event.scope) !== scopeKey(scope) || event.streamId !== record.request.streamId || event.sequence < next || event.sequence > page.through) throw new MemoryError('backfill_event_out_of_range');
        if (event.sequence > next) gaps.push({ from: next, through: event.sequence - 1 });
        next = event.sequence + 1;
        const receipt = this.queue.ingest(event, policy, record.id);
        const membershipKey = scopeKey(scope) + ':' + id + ':' + receipt.jobId;
        if (!this.store.get('backfill_jobs', membershipKey)) {
          const job = this.store.get<Job>('jobs', receipt.jobId)!;
          const owned = job.backfillId === id;
          if (owned) {
            const reserve = record.maxAttempts * record.attemptCostLimit;
            if (record.committedCostCeiling + reserve > record.request.maxCost) throw new MemoryError('backfill_budget_exhausted');
            record.committedCostCeiling += reserve;
          }
          this.store.insert('backfill_jobs', membershipKey, { jobId: receipt.jobId, owned });
        }
      }
      if (next <= page.through) gaps.push({ from: next, through: page.through });
      const missing = gaps.reduce((n, g) => n + g.through - g.from + 1, 0);
      record.cursor = page.through; record.imported += page.events.length; record.missing += missing;
      if (gaps.length) this.store.insert('backfill_gaps', receiptKey, gaps);
      if (record.cursor === record.request.through) record.state = record.missing ? 'partial' : 'imported';
      this.store.put('backfills', scopeKey(scope) + ':' + id, record);
      this.store.insert('backfill_pages', receiptKey, { hash: hash(page), result: record });
      return record;
    });
  }
  status(scope: Scope, id: string): BackfillRecord & { reviews: Record<string, number>; knownCost: number; unknownCost: boolean } {
    const record = this.get(scope, id), reviews: Record<string, number> = {};
    let after = '', knownCost = 0, unknownCost = false;
    for (;;) {
      const page = this.store.scan<{ jobId: string; owned: boolean }>('backfill_jobs', scopeKey(scope) + ':' + id + ':', after, 1000); if (!page.length) break;
      for (const row of page) {
        after = row.key; const job = this.store.get<Job>('jobs', row.value.jobId);
        const state = job?.state ?? 'missing'; reviews[state] = (reviews[state] ?? 0) + 1;
        if (row.value.owned) for (const a of job?.attempts ?? []) { if (a.usage?.cost === undefined || a.usage.cost === null) unknownCost = true; else knownCost += a.usage.cost; }
      }
    }
    return { ...record, reviews, knownCost, unknownCost };
  }
  cancel(scope: Scope, id: string): string[] {
    return this.store.transaction(() => {
      const record = this.get(scope, id); record.state = 'cancelled'; this.store.put('backfills', scopeKey(scope) + ':' + id, record);
      const owned: string[] = []; let after = '';
      for (;;) {
        const page = this.store.scan<{ jobId: string; owned: boolean }>('backfill_jobs', scopeKey(scope) + ':' + id + ':', after, 1000); if (!page.length) break;
        for (const row of page) { after = row.key; if (row.value.owned) { this.queue.cancel(row.value.jobId); owned.push(row.value.jobId); } }
      }
      return owned;
    });
  }
}
