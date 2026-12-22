// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { MemoryError, canonical, hash, parse, scopeKey } from '../contracts/index.js';
import type { KVStore, LearningEvent, Job, Scope, Policy, Coverage, Usage, Modules, BackfillRecord, Attempt } from '../contracts/index.js';

const streamKey = (scope: Scope, stream: string) => scopeKey(scope) + ':' + hash(stream);
const entryKey = (scope: Scope, eventId: string) => scopeKey(scope) + ':' + eventId;
export class LearningQueue {
  constructor(readonly store: KVStore, readonly now = Date.now) {}
  ingest(raw: LearningEvent, policy: Policy, backfillId?: string): { eventId: string; jobId: string; duplicate: boolean } {
    const event = parse<LearningEvent>('event', raw);
    const { payloadHash, ...payload } = event;
    if (hash(payload) !== payloadHash) throw new MemoryError('event_hash_mismatch');
    return this.store.transaction(() => {
      const key = entryKey(event.scope, event.eventId);
      const prior = this.store.get<{ event: LearningEvent; jobId: string }>('events', key);
      if (prior) { if (canonical(prior.event) !== canonical(event)) throw new MemoryError('event_id_conflict'); return { eventId: event.eventId, jobId: prior.jobId, duplicate: true }; }
      const stream = streamKey(event.scope, event.streamId);
      const position = stream + ':' + String(event.sequence).padStart(12, '0');
      const slot = this.store.get<{ revision: number; eventId: string }>('positions', position);
      if (slot && event.sourceRevision <= slot.revision) throw new MemoryError('source_revision_conflict');
      const pendingKey = stream + ':' + (backfillId ?? 'online');
      const queued = this.store.get<string>('pending_stream', pendingKey);
      let job = queued ? this.store.get<Job>('jobs', queued) : undefined;
      if (!job || job.state !== 'queued' || job.eventIds.length >= 128) {
        job = { id: randomUUID(), scope: event.scope, streamId: event.streamId, eventIds: [], state: 'queued', availableAt: this.now() + policy.debounceMs, createdAt: this.now(), attempts: [], ...(backfillId ? { backfillId } : {}) };
        this.store.put('pending_stream', pendingKey, job.id);
      }
      job.eventIds.push(event.eventId);
      this.store.put('jobs', job.id, job);
      this.store.insert('events', key, { event, jobId: job.id });
      this.store.put('positions', position, { revision: event.sourceRevision, eventId: event.eventId });
      const coverage = this.coverage(event.scope, event.streamId);
      coverage.received = Math.max(coverage.received, event.sequence);
      if (slot && event.sequence <= coverage.processed) coverage.processed = event.sequence - 1;
      this.store.put('coverage', stream, coverage);
      return { eventId: event.eventId, jobId: job.id, duplicate: false };
    });
  }
  coverage(scope: Scope, stream: string): Coverage { return this.store.get('coverage', streamKey(scope, stream)) ?? { received: 0, processed: 0 }; }
  events(job: Job): LearningEvent[] { return job.eventIds.map(id => this.store.get<{ event: LearningEvent }>('events', entryKey(job.scope, id))!.event); }
  claim(id: string, policy: Policy, modules: Modules): Job {
    return this.store.transaction(() => {
      const job = this.store.get<Job>('jobs', id); if (!job) throw new MemoryError('job_not_found');
      if (!['queued', 'blocked', 'interrupted'].includes(job.state) || job.availableAt > this.now()) throw new MemoryError('job_not_ready');
      if (!policy.enabled || modules.mode === 'off') throw new MemoryError('learning_disabled');
      if (job.backfillId) {
        const backfill = this.store.get<BackfillRecord>('backfills', scopeKey(job.scope) + ':' + job.backfillId);
        if (!backfill || backfill.state === 'cancelled') throw new MemoryError('backfill_cancelled');
        if (policy.maxAttempts > backfill.maxAttempts || policy.attemptCostLimit > backfill.attemptCostLimit) throw new MemoryError('backfill_budget_policy_changed');
      }
      if (job.attempts.length >= policy.maxAttempts) throw new MemoryError('attempts_exhausted');
      const lock = this.store.get<{ jobId: string; until: number }>('running_scope', scopeKey(job.scope));
      if (lock && lock.until > this.now()) throw new MemoryError('scope_busy');
      const day = new Date(this.now()).toISOString().slice(0, 10), costKey = scopeKey(job.scope) + ':' + day;
      const spent = this.store.get<number>('daily_cost', costKey) ?? 0;
      if (policy.attemptCostLimit <= 0 || spent + policy.attemptCostLimit > policy.dailyCost) throw new MemoryError('budget_exhausted');
      const token = randomUUID(), expiresAt = this.now() + policy.timeoutMs;
      job.attempts.push({ token, epoch: modules.revision, startedAt: this.now(), expiresAt, model: policy.model, reserved: policy.attemptCostLimit });
      job.state = 'running'; delete job.failure;
      this.store.put('daily_cost', costKey, spent + policy.attemptCostLimit);
      this.store.put('running_scope', scopeKey(job.scope), { jobId: job.id, until: expiresAt });
      this.store.put('jobs', id, job); return job;
    });
  }
  owns(jobId: string, token: string, epoch: number): Job {
    const job = this.store.get<Job>('jobs', jobId), attempt = job?.attempts.at(-1);
    if (!job || job.state !== 'running' || attempt?.token !== token || attempt.epoch !== epoch || attempt.expiresAt <= this.now()) throw new MemoryError('attempt_fenced');
    return job;
  }
  beginCall(jobId: string, token: string, callId: string): void {
    this.store.transaction(() => {
      const job = this.store.get<Job>('jobs', jobId), a = job?.attempts.at(-1);
      if (!a || !job || a.token !== token) throw new MemoryError('attempt_fenced');
      this.owns(jobId, token, a.epoch); a.calls ??= [];
      if (a.calls.some(c => c.id === callId) || a.calls.length >= 64) throw new MemoryError('call_conflict');
      a.calls.push({ id: callId }); if (a.usage) a.usage.cost = null; this.store.put('jobs', jobId, job);
    });
  }
  private settle(job: Job, a: Attempt): void {
    const allKnown = a.usage?.cost !== null && a.usage?.cost !== undefined && !a.calls?.some(c => !c.usage || c.usage.cost === null);
    const knownCost = a.calls?.reduce((n, c) => n + (c.usage?.cost ?? 0), 0) ?? a.usage?.cost ?? 0;
    const charged = a.outcome && allKnown ? knownCost : Math.max(a.reserved, knownCost);
    const key = scopeKey(job.scope) + ':' + new Date(a.startedAt).toISOString().slice(0, 10);
    this.store.put('daily_cost', key, Math.max(0, (this.store.get<number>('daily_cost', key) ?? a.reserved) + charged - (a.charged ?? a.reserved)));
    a.charged = charged;
  }
  recordUsage(jobId: string, token: string, raw: Usage, observedModel?: { provider: string; id: string }, callId = 'default'): void {
    const usage = parse<Usage>('usage', raw);
    this.store.transaction(() => {
      const job = this.store.get<Job>('jobs', jobId); if (!job) throw new MemoryError('job_not_found');
      const a = job.attempts.find(a => a.token === token); if (!a) throw new MemoryError('attempt_not_found');
      a.calls ??= [];
      let call = a.calls.find(c => c.id === callId);
      if (call?.usage) { if (hash(call.usage) !== hash(usage)) throw new MemoryError('usage_conflict'); return; }
      if (!call) { call = { id: callId }; a.calls.push(call); }
      call.usage = usage; if (observedModel) { call.observedModel = observedModel; a.observedModel = observedModel; }
      const values = a.calls.flatMap(c => c.usage ? [c.usage] : []);
      a.usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
      for (const u of values) { a.usage.input += u.input; a.usage.output += u.output; a.usage.cacheRead += u.cacheRead; a.usage.cacheWrite += u.cacheWrite; a.usage.cost! += u.cost ?? 0; }
      if (a.calls.some(c => !c.usage || c.usage.cost === null)) a.usage.cost = null;
      this.settle(job, a);
      this.store.put('jobs', jobId, job);
    });
  }
  finish(jobId: string, token: string, epoch: number, memoryIds: string[]): Job {
    return this.store.transaction(() => {
    const job = this.owns(jobId, token, epoch);
    job.state = memoryIds.length ? 'proposed' : 'no_change'; job.memoryIds = memoryIds;
    job.attempts.at(-1)!.outcome = job.state;
    this.settle(job, job.attempts.at(-1)!);
    const stream = streamKey(job.scope, job.streamId);
    for (const event of this.events(job)) this.store.put('processed', stream + ':' + String(event.sequence).padStart(12, '0'), event.sourceRevision);
    const coverage = this.coverage(job.scope, job.streamId);
    while (coverage.processed < coverage.received) {
      const key = stream + ':' + String(coverage.processed + 1).padStart(12, '0');
      const latest = this.store.get<{ revision: number }>('positions', key);
      if (!latest || this.store.get<number>('processed', key) !== latest.revision) break;
      coverage.processed++;
    }
    this.store.put('coverage', stream, coverage);
    this.store.put('jobs', job.id, job); this.release(job); return job;
    });
  }
  fail(jobId: string, token: string, reason: string): void {
    this.store.transaction(() => {
      const job = this.store.get<Job>('jobs', jobId); if (!job || job.state !== 'running' || job.attempts.at(-1)?.token !== token) return;
      job.state = 'failed'; job.failure = reason; job.attempts.at(-1)!.outcome = reason;
      this.settle(job, job.attempts.at(-1)!);
      this.store.put('jobs', jobId, job); this.release(job);
    });
  }
  recover(policy: (scope: Scope) => Policy | undefined, onlyScope?: Scope): number {
    let count = 0, after = '';
    this.store.transaction(() => {
      for (;;) {
        const page = this.store.scan<Job>('jobs', '', after, 1000); if (!page.length) break;
        for (const { key, value: job } of page) {
          after = key;
          if (onlyScope && scopeKey(job.scope) !== scopeKey(onlyScope)) continue;
          if (job.state !== 'running' || job.attempts.at(-1)!.expiresAt > this.now()) continue;
          job.state = 'interrupted'; job.failure = 'lease_expired'; job.attempts.at(-1)!.outcome = 'interrupted';
          const p = policy(job.scope);
          if (p?.enabled && p.resumeInterrupted && job.attempts.length < p.maxAttempts) job.state = 'queued';
          this.store.put('jobs', job.id, job); this.release(job); count++;
        }
      }
    }); return count;
  }
  cancel(id: string): void {
    this.store.transaction(() => {
    const job = this.store.get<Job>('jobs', id); if (!job) throw new MemoryError('job_not_found');
    if (['proposed', 'no_change', 'failed', 'cancelled'].includes(job.state)) return;
    job.state = 'cancelled'; if (job.attempts.length) { job.attempts.at(-1)!.outcome = 'cancelled'; this.settle(job, job.attempts.at(-1)!); } this.store.put('jobs', id, job); this.release(job);
    });
  }
  private release(job: Job): void {
    const lock = this.store.get<{ jobId: string }>('running_scope', scopeKey(job.scope));
    if (lock?.jobId === job.id) this.store.delete('running_scope', scopeKey(job.scope));
  }
}
