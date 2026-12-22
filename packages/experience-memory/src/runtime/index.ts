// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { MemoryCatalog, LearningQueue, memoryKey } from '../core/index.js';
import { MemoryError, hash, parse, refKey, scopeKey } from '../contracts/index.js';
import type { AdapterRegistry, Modules, KVStore, Scope, Policy, Ref, LearningEvent, Job, Source, Snapshot, ReviewResult, Memory, IndexWork, Feedback } from '../contracts/index.js';
import { abortable } from './async.js';
import { HistoricalImport } from '../core/backfill.js';
import { snapshotBatches } from './batches.js';
import { validateConsolidation } from './consolidation.js';
import type { ConsolidationOperation } from '../contracts/index.js';
import { Retention } from './retention.js';
import type { BackupInfo } from '../contracts/index.js';
import type { BackfillRequest, BackfillPage, BackfillRecord } from '../contracts/index.js';

export class ExperienceMemory {
  readonly catalog: MemoryCatalog;
  readonly queue: LearningQueue;
  private readonly imports: HistoricalImport;
  private readonly retention: Retention;
  private active = new Map<string, { controller: AbortController; done: Promise<unknown> }>();
  private switching = false;
  private physical = new Set<Promise<unknown>>();
  private timer?: ReturnType<typeof setTimeout>;
  private pumpWork?: Promise<void>;
  private pumping = false;
  private config: Modules;
  constructor(readonly store: KVStore, readonly adapters: AdapterRegistry, initial: Modules, readonly now = Date.now) {
    this.config = this.checkModules(store.get<Modules>('config', 'modules') ?? initial);
    if (!store.get('config', 'modules')) store.put('config', 'modules', this.config);
    this.catalog = new MemoryCatalog(store, now); this.queue = new LearningQueue(store, now);
    this.imports = new HistoricalImport(store, this.queue);
    this.retention = new Retention(store, this.catalog, now);
  }
  private checkModules(raw: Modules): Modules {
    const config = parse<Modules>('modules', raw);
    for (const name of ['source', 'review', 'index', 'artifact', 'policy', 'capacity'] as const) if (!Object.hasOwn(this.adapters[name], config[name])) throw new MemoryError('adapter_unavailable:' + name);
    if (config.backup && !this.adapters.backup?.[config.backup]) throw new MemoryError('adapter_unavailable:backup');
    return config;
  }
  modules(): Modules { return structuredClone(this.config); }
  private current(epoch: number): void {
    if (this.config.revision !== epoch || this.store.get<Modules>('config', 'modules')?.revision !== epoch || this.config.mode === 'off') throw new MemoryError('configuration_changed');
  }
  private requireCurrentConfiguration(): void {
    if (this.store.get<Modules>('config', 'modules')?.revision !== this.config.revision) throw new MemoryError('configuration_changed');
  }
  private async authorize(scope: Scope, action: 'learn' | 'read' | 'manage', refs: Ref[] = []): Promise<Policy> {
    parse('scope', scope);
    this.requireCurrentConfiguration();
    if (this.catalog.revoked(scope, refs)) throw new MemoryError('source_revoked');
    const port = this.adapters.policy[this.config.policy]!;
    if (!await port.authorize(scope, action, refs)) throw new MemoryError('access_denied');
    return parse<Policy>('policy', await port.get(scope));
  }
  async switchModules(next: Modules, expected: number, drainMs = 30000): Promise<Modules> {
    if (this.switching) throw new MemoryError('switch_in_progress');
    if (expected !== this.config.revision || next.revision !== expected + 1) throw new MemoryError('revision_conflict');
    const checked = this.checkModules(next);
    this.switching = true;
    try {
      // Admission stops first. In-flight physical requests must finish before adapters can detach.
      for (const work of this.active.values()) work.controller.abort(new MemoryError('configuration_changed'));
      if (!Number.isSafeInteger(drainMs) || drainMs < 1 || drainMs > 600000) throw new MemoryError('invalid_timeout');
      const drained = Promise.allSettled([...this.active.values()].map(w => w.done)).then(() => Promise.allSettled([...this.physical]));
      try { await abortable(drained, AbortSignal.timeout(drainMs)); } catch { throw new MemoryError('switch_busy'); }
      this.store.transaction(() => {
        if (this.store.get<Modules>('config', 'modules')?.revision !== expected) throw new MemoryError('revision_conflict');
        this.store.put('config', 'modules', checked);
        this.store.insert('configuration_history', String(checked.revision), { before: this.config, after: checked, at: this.now() });
      });
      this.config = checked;
      return this.modules();
    } finally { this.switching = false; }
  }
  async ingest(raw: LearningEvent): Promise<{ eventId: string; jobId: string; duplicate: boolean }> {
    const event = parse<LearningEvent>('event', raw), epoch = this.config.revision;
    if (this.switching || this.config.mode === 'off') throw new MemoryError('learning_disabled');
    const policy = await this.authorize(event.scope, 'learn', event.sourceRefs);
    this.current(epoch); if (!policy.enabled) throw new MemoryError('learning_disabled');
    const receipt = this.queue.ingest(event, policy);
    this.store.put('scopes', scopeKey(event.scope), event.scope); return receipt;
  }
  async jobs(scope: Scope, after = '', limit = 100): Promise<{ items: Job[]; cursor: string | null }> {
    await this.authorize(scope, 'manage');
    const page = this.store.scan<Job>('jobs', '', after, Math.min(limit, 1000));
    return { items: page.filter(r => scopeKey(r.value.scope) === scopeKey(scope)).map(r => r.value), cursor: page.length === limit ? page.at(-1)!.key : null };
  }
  async runNext(): Promise<Job | undefined> {
    if (this.switching || this.config.mode === 'off') return undefined;
    let after = '';
    for (;;) {
      const page = this.store.scan<Job>('jobs', '', after, 100); if (!page.length) return undefined;
      for (const { key, value: job } of page) {
        after = key;
        if (!['queued', 'blocked'].includes(job.state) || job.availableAt > this.now() || this.active.has(job.id)) continue;
        return this.run(job.id);
      }
    }
  }
  async run(id: string): Promise<Job> {
    if (this.switching || this.config.mode === 'off') throw new MemoryError('learning_disabled');
    if (this.active.has(id)) throw new MemoryError('job_running');
    const controller = new AbortController();
    const done = this.execute(id, controller.signal);
    this.active.set(id, { controller, done });
    try { return await done; } finally { this.active.delete(id); }
  }
  private async execute(id: string, parentSignal: AbortSignal): Promise<Job> {
    let job = this.store.get<Job>('jobs', id); if (!job) throw new MemoryError('job_not_found');
    const config = this.modules();
    let policy: Policy;
    try {
      policy = this.jobPolicy(await this.authorize(job.scope, 'learn', this.jobRefs(job)), job);
      this.current(config.revision);
      job = this.queue.claim(id, policy, config);
    } catch (error) {
      const current = this.store.get<Job>('jobs', id)!;
      if (['queued', 'blocked', 'interrupted'].includes(current.state)) {
        current.state = 'blocked'; current.failure = error instanceof MemoryError ? error.code : 'policy_unavailable'; current.availableAt = this.now() + 1000;
        this.store.put('jobs', id, current);
      }
      return current;
    }
    const attempt = job.attempts.at(-1)!;
    const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(policy.timeoutMs)]);
    let release: (() => void) | undefined;
    let called = false;
    try {
      const events = this.queue.events(job), refs = [...new Map(this.jobRefs(job).map(r => [refKey(r), r])).values()];
      if (refs.length > 128) throw new MemoryError('snapshot_sources_over_budget');
      const sources: Source[] = [];
      let sourceBytes = 0;
      for (const ref of job.kind === 'consolidate' ? [] : refs) {
        signal.throwIfAborted();
        const source = await abortable(this.adapters.source[config.source]!.read(job.scope, ref, signal), signal);
        if (!source) throw new MemoryError('source_missing');
        const parsed = parse<Source>('source', source);
        sourceBytes += Buffer.byteLength(parsed.text);
        if (sourceBytes > policy.inputTokens) throw new MemoryError('snapshot_content_over_budget');
        if (refKey(parsed.ref) !== refKey(ref) || hash(parsed.text) !== ref.hash) throw new MemoryError('source_hash_mismatch');
        sources.push(parsed);
      }
      if (sources.some(s => s.complete === false)) throw new MemoryError('source_incomplete');
      const library: (Memory & { body: string })[] = [];
      if (job.kind === 'consolidate') for (const target of job.targets ?? []) {
        const m = await this.read(job.scope, target.id, 'detail', true) as Memory & { body: string };
        if (m.revision !== target.revision) throw new MemoryError('revision_conflict'); library.push(m);
      }
      const snapshots: Snapshot[] = job.kind === 'consolidate'
        ? [{ events: [], sources: [], completeness: 'complete', digest: JSON.stringify({ memories: library }), extractorVersion: 'curator-v1' }]
        : policy.batchTokens ? snapshotBatches(events, sources, policy.batchTokens, policy.maxBatches ?? 16) : [buildSnapshot(events, sources, policy.inputTokens)];
      if (snapshots.reduce((n, s) => n + Buffer.byteLength(s.digest), 0) > policy.inputTokens) throw new MemoryError('snapshot_total_over_budget');
      const latest = this.jobPolicy(await this.authorize(job.scope, 'learn', refs), job);
      if (!latest.enabled || latest.revision !== policy.revision) throw new MemoryError('policy_changed');
      this.current(config.revision); signal.throwIfAborted();
      const result: ReviewResult = { candidates: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
      for (const [batch, snapshot] of snapshots.entries()) {
        signal.throwIfAborted(); this.current(config.revision);
        const livePolicy = this.jobPolicy(await this.authorize(job.scope, 'learn', refs), job);
        if (hash(livePolicy) !== hash(policy) || !livePolicy.enabled) throw new MemoryError('policy_changed');
        const consumedInput = result.usage.input + result.usage.cacheRead + result.usage.cacheWrite;
        if (result.usage.cost === null || result.usage.cost >= policy.attemptCostLimit || consumedInput >= policy.inputTokens || result.usage.output >= policy.outputTokens) throw new MemoryError('budget_exhausted');
        const ownerId = job.id + '/' + attempt.token + '/' + batch;
        release = await this.adapters.capacity[config.capacity]!.acquire(job.scope, policy.model, signal, ownerId);
        signal.throwIfAborted();
        const callId = String(batch);
        this.queue.beginCall(id, attempt.token, callId); called = true;
        const physicalRelease = release; release = undefined;
        const budget = { ...policy, inputTokens: policy.inputTokens - consumedInput, outputTokens: policy.outputTokens - result.usage.output, attemptCostLimit: policy.attemptCostLimit - result.usage.cost };
        const provider = Promise.resolve().then(() => this.adapters.review[config.review]!.review({ jobId: job!.id, scope: job!.scope, ownerId, snapshot, model: policy.model, policy: budget, ...(job!.kind === 'consolidate' ? { purpose: 'consolidate' as const } : {}) }, signal));
        const physical = provider.then(raw => {
          this.queue.recordUsage(id, attempt.token, raw.usage, raw.observedModel, callId); return raw;
        }, error => {
          if (error && typeof error === 'object' && 'usage' in error) this.queue.recordUsage(id, attempt.token, error.usage, error.observedModel, callId);
          throw error;
        }).finally(() => { physicalRelease?.(); this.physical.delete(physical); });
        this.physical.add(physical);
        const response = parse<ReviewResult>('review', await abortable(physical, signal));
        result.usage = this.store.get<Job>('jobs', id)!.attempts.at(-1)!.usage!;
        result.candidates.push(...response.candidates);
        if (response.operations?.length) {
          if (job.kind !== 'consolidate') throw new MemoryError('unexpected_consolidation');
          result.operations = [...result.operations ?? [], ...response.operations];
        }
        signal.throwIfAborted();
        if (result.usage.input + result.usage.cacheRead + result.usage.cacheWrite > policy.inputTokens || result.usage.output > policy.outputTokens || result.usage.cost !== null && result.usage.cost > policy.attemptCostLimit) throw new MemoryError('budget_exhausted');
        if (response.observedModel && hash(response.observedModel) !== hash(policy.model)) throw new MemoryError('model_mismatch');
        if (result.candidates.length > 32) throw new MemoryError('candidate_budget_exhausted');
      }
      if (job.kind === 'consolidate' && result.candidates.length) throw new MemoryError('unexpected_candidates');
      const operations = job.kind === 'consolidate' ? validateConsolidation(result.operations ?? [], library, policy.curatorMaxOperations ?? 8) : [];
      const prepared = new Map<string, Ref>();
      for (const op of operations) if (op.action === 'patch' || op.action === 'merge') {
        const body = op.action === 'patch' ? op.body! : JSON.stringify([op.target, ...op.sources!].map(v => library.find(m => m.id === v.id)), null, 2);
        if (Buffer.byteLength(body) > 262144) throw new MemoryError('consolidation_content_limit');
        const ref = parse<Ref>('ref', await this.adapters.artifact[config.artifact]!.put(job.scope, body));
        if (ref.hash !== hash(body)) throw new MemoryError('artifact_hash_mismatch'); prepared.set(op.target.id, ref);
      }
      const artifacts: Ref[] = [];
      for (const c of result.candidates) {
        const ref = parse<Ref>('ref', await abortable(this.adapters.artifact[config.artifact]!.put(job.scope, c.body), signal));
        if (ref.hash !== hash(c.body)) throw new MemoryError('artifact_hash_mismatch'); artifacts.push(ref);
      }
      const dependencies = [...refs, ...sources.flatMap(s => s.evidence.flatMap(e => e.artifact ? [e.artifact] : [])), ...result.candidates.flatMap(c => c.codeRef ? [c.codeRef] : [])];
      const finalPolicy = this.jobPolicy(await this.authorize(job.scope, 'learn', dependencies), job);
      if (!finalPolicy.enabled || hash(finalPolicy) !== hash(policy)) throw new MemoryError('policy_changed');
      this.current(config.revision); signal.throwIfAborted();
      return this.store.transaction(() => {
        this.queue.owns(id, attempt.token, config.revision);
        const saved = result.candidates.map((c, i) => this.catalog.create(job!.scope, c, sources, artifacts[i]!, finalPolicy, config.mode === 'active', config.artifact));
        if (job!.kind === 'consolidate') {
          for (const target of job!.targets ?? []) if (this.catalog.get(job!.scope, target.id)?.revision !== target.revision) throw new MemoryError('revision_conflict');
          const apply = !job!.dryRun && config.mode === 'active';
          if (apply) for (const op of operations) {
            const memory = this.catalog.get(job!.scope, op.target.id)!;
            if (op.action === 'archive') saved.push(this.catalog.change(job!.scope, memory.id, memory.revision, 'archive', 'curator'));
            if (op.action === 'patch') {
              const bodyRef = prepared.get(memory.id)!;
              this.store.put('body_backend', memoryKey(job!.scope, refKey(bodyRef)), config.artifact);
              saved.push(this.catalog.save({ ...memory, bodyRef, abstract: op.abstract!, overview: op.overview!, facts: op.facts!, state: 'candidate', decision: 'curator_patch_candidate', contentHash: hash({ bodyRef, facts: op.facts }) }, memory.revision, 'curator', 'patch'));
            }
            if (op.action === 'merge') {
              saved.push(this.catalog.merge(job!.scope, memory.id, memory.revision, op.sources!, 'curator', prepared.get(memory.id)!, config.artifact));
              saved.push(...op.sources!.map(v => this.catalog.get(job!.scope, v.id)!));
            }
          }
          this.store.put('consolidation_reports', job!.id, { operations, targets: job!.targets, applied: apply, at: this.now() });
          if (!job!.dryRun) this.store.put('curated_at', scopeKey(job!.scope), this.now());
        }
        for (const memory of saved) if (job!.kind === 'consolidate' || this.catalog.available(memory)) this.catalog.enqueueIndex(memory, config.index, this.adapters.index[config.index]!.profile);
        return this.queue.finish(id, attempt.token, config.revision, saved.map(m => m.id));
      });
    } catch (error) {
      if (!called) this.queue.recordUsage(id, attempt.token, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
      this.queue.fail(id, attempt.token, error instanceof MemoryError ? error.code : signal.aborted ? 'cancelled_or_timeout' : 'review_failed');
      return this.store.get<Job>('jobs', id)!;
    } finally { release?.(); }
  }
  private jobRefs(job: Job): Ref[] {
    if (job.kind !== 'consolidate') return this.queue.events(job).flatMap(e => e.sourceRefs);
    return (job.targets ?? []).flatMap(v => { const m = this.catalog.get(job.scope, v.id, v.revision); if (!m) throw new MemoryError('memory_not_found'); return m.sourceRefs; });
  }
  private jobPolicy(policy: Policy, job: Job): Policy {
    if (job.kind !== 'consolidate') return policy;
    if (!policy.consolidate) throw new MemoryError('consolidation_disabled');
    return { ...policy, model: policy.curatorModel ?? policy.model };
  }
  async consolidate(scope: Scope, key: string, dryRun = false): Promise<Job | { state: 'disabled' | 'empty' }> {
    const policy = await this.authorize(scope, 'manage');
    if (!policy.consolidate) return { state: 'disabled' };
    this.current(this.config.revision);
    if (!key || key.length > 512) throw new MemoryError('invalid_request_key');
    const id = 'curator-' + hash({ scope, key, dryRun });
    let job = this.store.get<Job>('jobs', id);
    if (!job) {
      const selected: Memory[] = []; let after = '';
      for (;;) {
        const page = this.catalog.list(scope, after, 100); if (!page.length) break;
        for (const row of page) {
          after = row.key; const m = row.value;
          if (m.pinned || this.catalog.revoked(scope, m.sourceRefs) || !['published', 'stale', 'candidate'].includes(m.state)) continue;
          await this.authorize(scope, 'read', m.sourceRefs); selected.push(m);
          if (selected.length >= (policy.curatorMaxMemories ?? 8)) break;
        }
        if (selected.length >= (policy.curatorMaxMemories ?? 8)) break;
      }
      if (!selected.length) return { state: 'empty' };
      const neighbors = await this.similar(scope, selected[0]!.id, policy.curatorMaxMemories ?? 8);
      for (const neighbor of neighbors.items) {
        if (!neighbor.compatible || selected.some(m => m.id === neighbor.id)) continue;
        const m = this.catalog.get(scope, neighbor.id); if (m && !m.pinned) selected.splice(1, 0, m);
      }
      selected.splice(policy.curatorMaxMemories ?? 8);
      job = { id, scope, streamId: 'curator', kind: 'consolidate', targets: selected.map(m => ({ id: m.id, revision: m.revision })), dryRun, eventIds: [], state: 'queued', availableAt: this.now(), createdAt: this.now(), attempts: [] };
      this.store.transaction(() => { if (!this.store.get('jobs', id)) this.store.insert('jobs', id, job); });
    }
    if (!['queued', 'blocked'].includes(job.state)) return job;
    return this.run(id);
  }
  async similar(scope: Scope, id: string, limit = 8): Promise<{ status: string; items: { id: string; revision: number; compatible: boolean; similarity: number }[] }> {
    const seed = this.catalog.get(scope, id); if (!seed) throw new MemoryError('memory_not_found');
    await this.authorize(scope, 'manage', seed.sourceRefs);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 32) throw new MemoryError('invalid_limit');
    let result;
    try { result = await this.adapters.index[this.config.index]!.search(scope, seed.abstract, limit); }
    catch { return { status: 'degraded', items: [] }; }
    const items = []; let status = result.complete ? 'complete' : 'partial';
    for (const hit of result.hits) {
      const m = this.catalog.get(scope, hit.memoryId);
      if (!m || m.id === id || m.revision !== hit.revision || !Number.isFinite(hit.score)) continue;
      try { await this.authorize(scope, 'read', m.sourceRefs); } catch { status = 'partial'; continue; }
      items.push({ id: m.id, revision: m.revision, similarity: hit.score, compatible: !m.pinned && m.identity === seed.identity && m.kind === seed.kind && m.outcome === seed.outcome && hash(m.environment) === hash(seed.environment) && ['published', 'stale', 'candidate'].includes(m.state) });
    }
    return { status, items };
  }
  async consolidationReport(scope: Scope, id: string): Promise<unknown> {
    const job = this.store.get<Job>('jobs', id);
    if (!job || scopeKey(job.scope) !== scopeKey(scope) || job.kind !== 'consolidate') throw new MemoryError('job_not_found');
    await this.authorize(scope, 'manage', this.jobRefs(job));
    return this.store.get('consolidation_reports', id) ?? { state: job.state };
  }
  async cancel(scope: Scope, id: string): Promise<void> {
    await this.authorize(scope, 'manage');
    const job = this.store.get<Job>('jobs', id); if (!job || scopeKey(scope) !== scopeKey(job.scope)) throw new MemoryError('job_not_found');
    this.active.get(id)?.controller.abort(); this.queue.cancel(id);
  }
  async recover(scope: Scope): Promise<number> {
    const policy = await this.authorize(scope, 'manage');
    return this.queue.recover(s => scopeKey(scope) === scopeKey(s) ? policy : undefined, scope);
  }
  async startBackfill(scope: Scope, request: BackfillRequest): Promise<BackfillRecord> {
    const epoch = this.config.revision, policy = await this.authorize(scope, 'manage'); this.current(epoch);
    if (!policy.enabled || this.switching) throw new MemoryError('learning_disabled');
    return this.imports.create(scope, request, policy);
  }
  async appendBackfill(scope: Scope, id: string, raw: BackfillPage): Promise<BackfillRecord> {
    const page = parse<BackfillPage>('backfillPage', raw), epoch = this.config.revision;
    const policy = await this.authorize(scope, 'manage', page.events.flatMap(e => e.sourceRefs)); this.current(epoch);
    if (!policy.enabled || this.switching) throw new MemoryError('learning_disabled');
    return this.store.transaction(() => {
      const result = this.imports.append(scope, id, page, policy); this.store.put('scopes', scopeKey(scope), scope); return result;
    });
  }
  async backfillStatus(scope: Scope, id: string): Promise<ReturnType<HistoricalImport['status']>> {
    await this.authorize(scope, 'manage'); return this.imports.status(scope, id);
  }
  async cancelBackfill(scope: Scope, id: string): Promise<void> {
    await this.authorize(scope, 'manage');
    for (const jobId of this.imports.cancel(scope, id)) this.active.get(jobId)?.controller.abort();
  }
  async retry(scope: Scope, id: string): Promise<Job> {
    const policy = await this.authorize(scope, 'manage');
    return this.store.transaction(() => {
      const job = this.store.get<Job>('jobs', id);
      if (!job || scopeKey(job.scope) !== scopeKey(scope)) throw new MemoryError('job_not_found');
      if (!['failed', 'blocked', 'interrupted'].includes(job.state)) throw new MemoryError('job_not_retryable');
      if (job.attempts.length >= policy.maxAttempts) throw new MemoryError('attempts_exhausted');
      job.state = 'queued'; job.availableAt = this.now(); delete job.failure; this.store.put('jobs', id, job); return job;
    });
  }
  async list(scope: Scope, after = '', limit = 100): Promise<{ items: (Memory & { indexState: string })[]; cursor: string | null }> {
    await this.authorize(scope, 'manage');
    const page = this.catalog.list(scope, after, limit), items: (Memory & { indexState: string })[] = [];
    for (const { value: m } of page) { if (this.store.get('purged_memory', memoryKey(scope, m.id))) continue; try { await this.authorize(scope, 'read', m.sourceRefs); items.push({ ...m, indexState: this.catalog.indexState(m, this.config.index, this.adapters.index[this.config.index]!.profile) }); } catch { /* Revoked content must not leak through management. */ } }
    return { items, cursor: page.length === limit ? page.at(-1)!.key : null };
  }
  async read(scope: Scope, id: string, level: 'abstract' | 'overview' | 'detail' = 'abstract', management = false): Promise<unknown> {
    const m = this.catalog.get(scope, id); if (!m) throw new MemoryError('memory_not_found');
    await this.authorize(scope, management ? 'manage' : 'read', m.sourceRefs);
    if (!management && !this.catalog.available(m)) throw new MemoryError('memory_unavailable');
    if (level === 'abstract') return { id, revision: m.revision, abstract: m.abstract, state: m.state };
    if (level === 'overview') return { id, revision: m.revision, overview: m.overview, sourceRefs: m.sourceRefs, environment: m.environment, decision: m.decision };
    const backend = this.store.get<string>('body_backend', memoryKey(scope, refKey(m.bodyRef)));
    const port = backend ? this.adapters.artifact[backend] : undefined; if (!port) throw new MemoryError('artifact_adapter_unavailable');
    const body = await port.read(scope, m.bodyRef);
    if (hash(body) !== m.bodyRef.hash) throw new MemoryError('artifact_hash_mismatch');
    await this.authorize(scope, 'read', m.sourceRefs);
    return { ...m, body };
  }
  async mutate(scope: Scope, request: { id: string; expected: number; key: string; action: 'publish' | 'reject' | 'archive' | 'restore' | 'pin' | 'unpin'; actor: string }): Promise<Memory> {
    const m = this.catalog.get(scope, request.id); if (!m) throw new MemoryError('memory_not_found');
    await this.authorize(scope, 'manage', m.sourceRefs);
    return this.catalog.command(scope, request.key, request, () => {
      const saved = this.catalog.change(scope, request.id, request.expected, request.action, request.actor);
      this.catalog.enqueueIndex(saved, this.config.index, this.adapters.index[this.config.index]!.profile); return saved;
    });
  }
  async rollback(scope: Scope, request: { id: string; expected: number; revision: number; key: string; actor: string }): Promise<Memory> {
    const m = this.catalog.get(scope, request.id, request.revision); if (!m) throw new MemoryError('memory_not_found');
    await this.authorize(scope, 'manage', m.sourceRefs);
    return this.catalog.command(scope, request.key, request, () => {
      const saved = this.catalog.rollback(scope, request.id, request.expected, request.revision, request.actor);
      this.catalog.enqueueIndex(saved, this.config.index, this.adapters.index[this.config.index]!.profile); return saved;
    });
  }
  async merge(scope: Scope, request: { targetId: string; expected: number; sources: { id: string; revision: number }[]; key: string; actor: string }): Promise<Memory> {
    await this.authorize(scope, 'manage');
    const prior = this.catalog.receipt<Memory>(scope, request.key, request);
    if (prior) { await this.authorize(scope, 'manage', prior.sourceRefs); return prior; }
    const epoch = this.config.revision;
    const selected = [{ id: request.targetId, revision: request.expected }, ...request.sources];
    if (selected.length < 2 || selected.length > 32) throw new MemoryError('invalid_merge');
    const contents: (Memory & { body: string })[] = [];
    for (const item of selected) {
      const m = await this.read(scope, item.id, 'detail', true) as Memory & { body: string };
      if (m.revision !== item.revision) throw new MemoryError('revision_conflict'); contents.push(m);
    }
    const body = contents.map(m => `## ${m.id}@${m.revision}\n${m.abstract}\n${m.overview}\n${m.body}\nLimitations: ${m.limitations.join('; ')}\nCode: ${m.codeRef ? JSON.stringify(m.codeRef) : 'none'}`).join('\n\n');
    if (Buffer.byteLength(body) > 262144) throw new MemoryError('merge_too_large');
    const ref = parse<Ref>('ref', await this.adapters.artifact[this.config.artifact]!.put(scope, body));
    if (ref.hash !== hash(body)) throw new MemoryError('artifact_hash_mismatch');
    await this.authorize(scope, 'manage', contents.flatMap(m => m.sourceRefs)); this.current(epoch);
    return this.catalog.command(scope, request.key, request, () => {
      const saved = this.catalog.merge(scope, request.targetId, request.expected, request.sources, request.actor, ref, this.config.artifact);
      for (const m of [saved, ...request.sources.map(s => this.catalog.get(scope, s.id)!)]) this.catalog.enqueueIndex(m, this.config.index, this.adapters.index[this.config.index]!.profile);
      return saved;
    });
  }
  async exportProcedure(scope: Scope, id: string): Promise<{ memoryId: string; revision: number; files: Record<string, string> }> {
    const memory = await this.read(scope, id, 'detail', true) as Memory & { body: string };
    await this.authorize(scope, 'manage', memory.sourceRefs);
    if (memory.kind !== 'procedure' || !this.catalog.available(memory)) throw new MemoryError('procedure_not_published');
    // Returned files are a reviewable package; this method never writes to an agent's skill directories.
    return { memoryId: id, revision: memory.revision, files: {
      'SKILL.md': `---\nname: experience-${id}\ndescription: ${JSON.stringify(memory.abstract)}\n---\n\n${memory.overview}\n\n${memory.body}\n\nSee references/provenance.json for applicability and evidence.\n`,
      'references/provenance.json': JSON.stringify({ memoryId: id, revision: memory.revision, sourceRefs: memory.sourceRefs, codeRef: memory.codeRef, environment: memory.environment, limitations: memory.limitations, decision: memory.decision }, null, 2)
    } };
  }
  async history(scope: Scope, id: string): Promise<unknown> {
    const memory = this.catalog.get(scope, id); if (!memory) throw new MemoryError('memory_not_found');
    await this.authorize(scope, 'manage', memory.sourceRefs);
    const versions = this.store.scan<Memory>('revisions', memoryKey(scope, id) + ':', '', 1000);
    const visible = [];
    for (const { value: m } of versions) { try { await this.authorize(scope, 'read', m.sourceRefs); visible.push(m); } catch { /* omit revoked revisions */ } }
    return visible;
  }
  async revoke(scope: Scope, sourceId: string): Promise<number> {
    await this.authorize(scope, 'manage');
    const count = this.catalog.revoke(scope, sourceId);
    this.store.put('backup_invalidations', scopeKey(scope), true); await this.invalidateBackups(scope);
    await this.reindex(scope); return count;
  }
  async maintain(scope: Scope, dryRun = false): Promise<unknown> {
    const policy = await this.authorize(scope, 'manage');
    const actions = this.catalog.maintain(scope, policy, dryRun);
    if (!dryRun) {
      await this.invalidateBackups(scope);
      await this.retention.collect(scope, this.adapters.artifact);
      await this.backupPort(false)?.prune(scope);
    }
    if (!dryRun) await this.reindex(scope);
    if (!dryRun && policy.consolidate) {
      const last = this.store.get<number>('curated_at', scopeKey(scope));
      if (last === undefined) this.store.put('curated_at', scopeKey(scope), this.now());
      else if (this.now() - last >= policy.maintenanceMs) await this.consolidate(scope, 'scheduled:' + last);
    }
    return actions;
  }
  private backupPort(required = true) {
    const port = this.config.backup ? this.adapters.backup?.[this.config.backup] : undefined;
    if (!port && required) throw new MemoryError('backup_not_configured'); return port;
  }
  private async invalidateBackups(scope: Scope): Promise<void> {
    if (this.store.get('backup_invalidations', scopeKey(scope))) {
      const owners = this.store.scan<string>('backup_owners', scopeKey(scope) + ':', '', 1000).map(r => r.value);
      if (this.config.backup) owners.push(this.config.backup);
      for (const owner of new Set(owners)) {
        const port = this.adapters.backup?.[owner]; if (!port) throw new MemoryError('backup_adapter_unavailable');
        await port.invalidate(scope);
      }
      this.store.delete('backup_invalidations', scopeKey(scope));
    }
  }
  async purge(scope: Scope, ids: string[], key: string): Promise<{ removed: number; pending: number }> {
    const policy = await this.authorize(scope, 'manage');
    const request = this.retention.prepare(scope, ids, key);
    if (request.state === 'prepared') {
      this.store.put('backup_invalidations', scopeKey(scope), true); await this.invalidateBackups(scope);
      this.retention.removeMetadata(request, Math.max(60000, policy.timeoutMs * 2), { backend: this.config.index, profile: this.adapters.index[this.config.index]!.profile });
    }
    this.store.compact?.();
    const result = await this.retention.collect(scope, this.adapters.artifact); await this.backupPort(false)?.prune(scope); return result;
  }
  async createBackup(scope: Scope, ttlMs = 7 * 86400000): Promise<BackupInfo> {
    await this.authorize(scope, 'manage'); await this.invalidateBackups(scope);
    if (this.retention.pending(scope).length) throw new MemoryError('purge_in_progress');
    const port = this.backupPort()!, generation = await port.generation(scope);
    const memories: Memory[] = [], bodies = new Map<string, { ref: Ref; body: string }>(); let after = '', bytes = 0;
    for (;;) {
      const page = this.catalog.list(scope, after, 100); if (!page.length) break;
      for (const row of page) {
        after = row.key; if (!this.catalog.get(scope, row.value.id) || this.catalog.revoked(scope, row.value.sourceRefs) || row.value.state === 'revoked') continue;
        const detail = await this.read(scope, row.value.id, 'detail', true) as Memory & { body: string };
        const { body, ...m } = detail; memories.push(m); bodies.set(refKey(m.bodyRef), { ref: m.bodyRef, body });
        bytes += Buffer.byteLength(JSON.stringify(detail)); if (bytes > 32 * 1024 * 1024) throw new MemoryError('backup_too_large');
      }
    }
    if (this.retention.pending(scope).length || memories.some(m => this.catalog.get(scope, m.id)?.revision !== m.revision)) throw new MemoryError('backup_snapshot_changed');
    this.store.put('backup_owners', scopeKey(scope) + ':' + this.config.backup!, this.config.backup!);
    return port.write(scope, { version: 1, scope, memories, bodies: [...bodies.values()] }, ttlMs, generation);
  }
  async restoreBackup(scope: Scope, id: string, key: string): Promise<number> {
    await this.authorize(scope, 'manage');
    if (this.config.mode !== 'off' || this.active.size || this.physical.size || this.retention.pending(scope).length) throw new MemoryError('restore_requires_quiescence');
    const prior = this.catalog.receipt<number>(scope, key, { restore: id }); if (prior !== undefined) return prior;
    await this.invalidateBackups(scope); const port = this.backupPort()!;
    const data = await port.read(scope, id), prepared: { memory: Memory; bodyRef: Ref }[] = [];
    for (const raw of data.memories) {
      const memory = parse<Memory>('memory', raw); if (scopeKey(memory.scope) !== scopeKey(scope)) throw new MemoryError('backup_scope_invalid');
      await this.authorize(scope, 'manage', memory.sourceRefs);
      if (this.store.get('purged_memory', memoryKey(scope, memory.id))) throw new MemoryError('memory_purged');
      const body = data.bodies.find(b => refKey(b.ref) === refKey(memory.bodyRef))?.body;
      if (body === undefined || hash(body) !== memory.bodyRef.hash) throw new MemoryError('backup_body_invalid');
      const bodyRef = await this.adapters.artifact[this.config.artifact]!.put(scope, body); if (bodyRef.hash !== hash(body)) throw new MemoryError('artifact_hash_mismatch');
      prepared.push({ memory, bodyRef });
    }
    await port.read(scope, id); this.requireCurrentConfiguration();
    return this.catalog.command(scope, key, { restore: id }, () => {
      for (const { memory, bodyRef } of prepared) {
        if (this.catalog.revoked(scope, memory.sourceRefs) || this.store.get('purged_memory', memoryKey(scope, memory.id))) throw new MemoryError('source_revoked');
        let current = this.catalog.get(scope, memory.id);
        if (!current) {
          current = { ...memory, state: 'candidate' };
          this.store.put('memories', memoryKey(scope, memory.id), current);
          this.store.insert('revisions', memoryKey(scope, memory.id) + ':' + String(memory.revision).padStart(12, '0'), current);
        }
        this.store.put('body_backend', memoryKey(scope, refKey(bodyRef)), this.config.artifact);
        const restored = this.catalog.save({ ...memory, bodyRef, state: 'candidate', decision: 'backup_restore_candidate' }, current.revision, 'backup', 'restore:' + id);
        this.catalog.enqueueIndex(restored, this.config.index, this.adapters.index[this.config.index]!.profile);
      }
      return prepared.length;
    });
  }
  async reindex(scope: Scope): Promise<number> {
    await this.authorize(scope, 'manage');
    let after = '', count = 0;
    for (;;) {
      const page = this.catalog.list(scope, after, 1000); if (!page.length) break;
      for (const { key, value: m } of page) { after = key; this.catalog.enqueueIndex(m, this.config.index, this.adapters.index[this.config.index]!.profile); count++; }
    } return count;
  }
  async flushIndex(limit = 100): Promise<number> {
    if (this.config.mode === 'off' || this.switching) return 0;
    let count = 0, after = '';
    for (;;) {
      const page = this.store.scan<IndexWork>('index', '', after, 100); if (!page.length || count >= limit) return count;
      for (const { key, value: work } of page) {
        after = key;
        if (work.state === 'indexed' || count >= limit) continue;
        const port = this.adapters.index[work.backend]; if (!port) continue;
        count++;
        try {
          const m = this.catalog.get(work.scope, work.memoryId);
          if (work.action === 'remove' || !m || m.revision !== work.revision || !this.catalog.available(m) || work.backend !== this.config.index || work.profile !== port.profile) {
            const receipt = await port.remove(work.scope, work.memoryId, work.revision, work.key);
            if (receipt.key !== work.key) throw new MemoryError('index_receipt_mismatch');
            if (receipt.status === 'indexed') { work.state = 'indexed'; this.store.put('index', key, work); }
            continue;
          }
          await this.authorize(m.scope, 'read', m.sourceRefs);
          const receipt = await port.upsert({ scope: m.scope, memoryId: m.id, revision: m.revision, hash: m.contentHash, text: m.abstract + '\n' + m.overview + '\n' + m.facts.map(f => f.text).join('\n'), profile: port.profile }, key);
          if (receipt.key !== key) throw new MemoryError('index_receipt_mismatch');
          await this.authorize(m.scope, 'read', m.sourceRefs);
          if (this.catalog.get(m.scope, m.id)?.revision !== m.revision || !this.catalog.available(this.catalog.get(m.scope, m.id)!)) throw new MemoryError('index_superseded');
          if (receipt.status === 'indexed') { work.state = 'indexed'; this.store.put('indexed_revision', memoryKey(m.scope, m.id), { revision: m.revision, backend: work.backend, profile: work.profile }); }
          delete work.error; this.store.put('index', key, work);
        } catch (error) { work.state = 'failed'; work.error = error instanceof MemoryError ? error.code : 'index_unavailable'; this.store.put('index', key, work); }
      }
    }
  }
  async search(scope: Scope, query: string, environment: Record<string, string> = {}, limit = 5, tokenBudget = 2000): Promise<{ retrievalId: string; status: string; truncated: boolean; hits: { memory: Pick<Memory, 'id' | 'revision' | 'abstract' | 'environment' | 'sourceRefs' | 'decision'>; rank: number }[] }> {
    await this.authorize(scope, 'read');
    if (this.config.mode !== 'active') throw new MemoryError('recall_disabled');
    if (!query.trim() || query.length > 16000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(tokenBudget) || tokenBudget < 1 || tokenBudget > 32000) throw new MemoryError('invalid_query');
    environment = parse<Record<string, string>>('environment', environment);
    let status = 'complete', truncated = false;
    const index = this.adapters.index[this.config.index]!;
    const candidates = new Map<string, { memory: Memory; rank: number }>();
    const eligible = (m: Memory) => this.catalog.available(m) && Object.entries(m.environment).every(([k, v]) => environment[k] === v);
    const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    // Bounded lexical fallback. Coverage is reported rather than silently claiming a full corpus scan.
    const local = this.catalog.list(scope, '', 1000);
    if (local.length === 1000) status = 'partial';
    for (const { value: m } of local) {
      if (!eligible(m)) continue;
      const haystack = (m.id + ' ' + m.identity + ' ' + m.abstract + ' ' + m.overview + ' ' + m.facts.map(f => f.text).join(' ')).toLocaleLowerCase();
      const score = words.filter(w => haystack.includes(w)).length;
      if (score) candidates.set(m.id, { memory: m, rank: score / words.length });
      const indexed = this.store.get<{ revision: number; backend: string; profile: string }>('indexed_revision', memoryKey(scope, m.id));
      if (!indexed || indexed.revision !== m.revision || indexed.backend !== this.config.index || indexed.profile !== index.profile) status = 'partial';
    }
    try {
      const result = await index.search(scope, query, Math.min(100, limit * 4));
      if (!result.complete) status = 'partial';
      for (const [rank, hit] of result.hits.entries()) {
        const m = this.catalog.get(scope, hit.memoryId);
        const indexed = this.store.get<{ revision: number; backend: string; profile: string }>('indexed_revision', memoryKey(scope, hit.memoryId));
        if (!m || m.revision !== hit.revision || !eligible(m) || !Number.isFinite(hit.score) || indexed?.revision !== m.revision || indexed.backend !== this.config.index || indexed.profile !== index.profile) { status = 'partial'; continue; }
        const existing = candidates.get(m.id); candidates.set(m.id, { memory: m, rank: (existing?.rank ?? 0) + 1 / (rank + 1) });
      }
    } catch { status = 'degraded'; }
    const hits = []; let used = 0;
    for (const item of [...candidates.values()].sort((a, b) => b.rank - a.rank || a.memory.id.localeCompare(b.memory.id))) {
      try { await this.authorize(scope, 'read', item.memory.sourceRefs); } catch { status = 'partial'; continue; }
      const { id, revision, abstract, environment, sourceRefs, decision } = item.memory;
      const compact = { id, revision, abstract, environment, sourceRefs, decision };
      const size = Buffer.byteLength(JSON.stringify(compact));
      if (used + size > tokenBudget || hits.length >= limit) { truncated = true; continue; }
      used += size; hits.push({ memory: compact, rank: item.rank });
    }
    const retrievalId = randomUUID();
    this.store.insert('retrievals', memoryKey(scope, retrievalId), { memories: hits.map(h => ({ id: h.memory.id, revision: h.memory.revision })), at: this.now() });
    return { retrievalId, status, truncated, hits };
  }
  async feedback(scope: Scope, raw: Feedback): Promise<Feedback> {
    const feedback = parse<Feedback>('feedback', raw);
    await this.authorize(scope, 'read', feedback.evidenceRefs);
    const m = this.catalog.get(scope, feedback.memoryId, feedback.revision); if (!m) throw new MemoryError('memory_not_found');
    await this.authorize(scope, 'read', m.sourceRefs);
    if (feedback.outcome !== 'unknown') {
      const evidence: Source[] = [];
      for (const ref of feedback.evidenceRefs) {
        const source = await this.adapters.source[this.config.source]!.read(scope, ref, AbortSignal.timeout(30000));
        if (!source || refKey(source.ref) !== refKey(ref) || hash(source.text) !== ref.hash) throw new MemoryError('feedback_evidence_missing');
        evidence.push(source);
      }
      const status = feedback.outcome === 'failure' ? 'fail' : 'pass';
      if (!evidence.some(s => s.lineage === feedback.consumer && s.evidence.some(e => e.kind === 'execution' && e.status === status))) throw new MemoryError('feedback_evidence_missing');
    }
    return this.store.transaction(() => this.catalog.feedback(scope, feedback));
  }
  start(intervalMs = 1000, onError: (code: string) => void = () => {}): void {
    if (this.pumping) throw new MemoryError('pump_already_started');
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 10 || intervalMs > 60000) throw new MemoryError('invalid_interval');
    this.pumping = true;
    const tick = () => {
      if (!this.pumping) return;
      this.pumpWork = (async () => {
        if (this.switching || this.config.mode === 'off') return;
        let after = '';
        for (;;) {
          const page = this.store.scan<Scope>('scopes', '', after, 100); if (!page.length) break;
          for (const row of page) {
            after = row.key;
            if (!this.pumping || this.switching) return;
            try { await this.recover(row.value); await this.maintain(row.value); }
            catch (error) { onError(error instanceof MemoryError ? error.code : 'maintenance_unavailable'); }
          }
        }
        await this.runNext(); await this.flushIndex();
      })().catch(error => onError(error instanceof MemoryError ? error.code : 'pump_failed')).finally(() => {
        if (this.pumping) this.timer = setTimeout(tick, intervalMs);
      });
    };
    this.timer = setTimeout(tick, intervalMs);
  }
  async close(drainMs = 30000): Promise<void> {
    this.pumping = false; clearTimeout(this.timer);
    this.switching = true;
    for (const work of this.active.values()) work.controller.abort();
    await Promise.allSettled([...this.active.values()].map(w => w.done));
    await this.pumpWork;
    if (this.physical.size) { try { await abortable(Promise.allSettled([...this.physical]), AbortSignal.timeout(drainMs)); } catch { throw new MemoryError('physical_requests_pending'); } }
  }
}

export function buildSnapshot(events: LearningEvent[], sources: Source[], budget: number): Snapshot {
  const outline = sources.map(s => ({ ref: s.ref, lineage: s.lineage, evidence: s.evidence, environment: s.environment }));
  const header = JSON.stringify(outline);
  // UTF-8 bytes are a conservative upper bound; never cut the only evidence reference to fit.
  if (Buffer.byteLength(header) > budget) throw new MemoryError('snapshot_evidence_over_budget');
  let remaining = budget - Buffer.byteLength(header), digest = header;
  for (const source of [...sources].reverse()) {
    const text = '\n' + JSON.stringify({ ref: source.ref, text: source.text });
    if (Buffer.byteLength(text) > remaining) throw new MemoryError('snapshot_content_over_budget');
    digest += text; remaining -= Buffer.byteLength(text);
  }
  return { events: structuredClone(events), sources: structuredClone(sources), completeness: 'complete', digest, extractorVersion: 'experience-v1' };
}
