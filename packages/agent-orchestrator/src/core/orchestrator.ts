// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Queue/settle/pending-steer lifecycle adapted from tintinweb/pi-subagents agent-manager.ts.
// See vendor/SOURCE-MANIFEST.json and vendor/pi-subagents.LICENSE.
import { abortable } from '../vendor/abortable.js';
import { resolveWorkerModel } from './models.js';
import { modelKey, OrchestrationError, sameScope, terminal } from './types.js';
import type { OrchestratorLimits, OrchestratorOptions, RunnerEvent, RunningWorker, TaskInput, TaskRecord, TaskScope, WorkerCapacity, WorkerModelPolicy } from './types.js';

const defaults: OrchestratorLimits = { concurrent: 16, perRun: 4, perPrincipal: 8, perProvider: 8, queued: 256, perRunQueued: 32 };
/**
 * Default limits. The per-run default rises from 4 to 6 only once handoff integrity (steer delivery, reference
 * authorization, durable execution receipts, bounded transport resume) has passed acceptance; the global,
 * per-principal and per-provider defaults do not change. Explicitly configured limits always win.
 */
export function defaultOrchestratorLimits(handoffIntegrityAccepted = false): OrchestratorLimits {
  return { ...defaults, perRun: handoffIntegrityAccepted ? 6 : defaults.perRun };
}
/** Concurrency and deadline limits only. Token usage is recorded and shown, never limited (2026-09-24). */
const limitKeys = ['concurrent', 'perRun', 'perPrincipal', 'perProvider', 'queued', 'perRunQueued', 'queueTimeoutMs', 'taskTimeoutMs'] as const;
type Live = { controller: AbortController; task: TaskRecord; worker?: RunningWorker; promise?: Promise<void>; };

export class AgentOrchestrator {
  private readonly live = new Map<string, Live>();
  private readonly queue: string[] = [];
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Set<() => void>();
  private readonly closedRuns = new Set<string>();
  private lastRun?: string;
  private stopped = false;
  private fatalError?: OrchestrationError;
  readonly limits: OrchestratorLimits;
  private readonly now: () => number;
  constructor(private readonly options: OrchestratorOptions) {
    this.now = options.now ?? Date.now;
    // Legacy token fields (runTokens, hardRunTokens, reservationTokens) are ignored rather than rejected.
    const configured = (options.limits ?? {}) as Record<string, unknown>;
    this.limits = defaultOrchestratorLimits(options.handoffIntegrityAccepted === true);
    for (const key of limitKeys) if (configured[key] !== undefined) (this.limits as unknown as Record<string, unknown>)[key] = configured[key];
    for (const value of Object.values(this.limits)) if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) throw new OrchestrationError('worker_limits_invalid');
    // Only this owner's persisted records are passed to the adapter. Restart never launches a model.
    options.store.transaction(() => {
      for (const task of options.store.list()) if (!terminal(task.state)) {
        task.state = 'interrupted'; task.failureCode = 'worker_restarted'; task.finishedAt = this.now(); task.revision++;
        options.store.put(task);
      }
    });
  }

  submit(scope: TaskScope, submissionKey: string, inputs: TaskInput[], policy: WorkerModelPolicy): TaskRecord[] {
    if (!submissionKey || !Object.values(scope).every(value => typeof value === 'string' && value.length > 0)) throw new OrchestrationError('worker_scope_invalid');
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 8) throw new OrchestrationError('worker_batch_invalid');
    const payloadHash = this.options.hash({ inputs, policy });
    const prior = this.list(scope).filter(task => task.submissionKey === submissionKey);
    if (prior.length) {
      if (prior.length !== inputs.length || prior.some(task => task.payloadHash !== payloadHash)) throw new OrchestrationError('worker_submission_conflict');
      return prior;
    }
    if (this.stopped || this.closedRuns.has(this.scopeKey(scope))) throw new OrchestrationError('worker_admission_closed');
    // `queued` stays global on purpose. `limits.queued` is a cross-run invariant, and counting only
    // this run's queue here would widen it silently — every run would get its own allowance of the
    // shared limit. What changes is the cost, not the question: in-flight records instead of history.
    const queued = this.options.store.listLive().filter(task => task.state === 'queued');
    if (queued.length + inputs.length > this.limits.queued || queued.filter(task => sameScope(task.scope, scope)).length + inputs.length > this.limits.perRunQueued) throw new OrchestrationError('worker_queue_full');
    // No token limit takes part in admission: usage is recorded and shown only.
    // Validate the entire batch before writing or launching any child.
    const prepared = inputs.map(input => {
      if (!input || typeof input.instruction !== 'string' || !input.instruction.trim() || input.instruction.length > 65536 || !Array.isArray(input.inputRefs)) throw new OrchestrationError('worker_task_invalid');
      if (input.dependency !== undefined && !['required', 'advisory'].includes(input.dependency)) throw new OrchestrationError('worker_dependency_invalid');
      if (input.resume !== undefined && (!input.resume || typeof input.resume.taskId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.resume.taskId) || typeof input.resume.prompt !== 'string' || !input.resume.prompt.trim() || input.resume.prompt.length > 16384)) throw new OrchestrationError('worker_task_invalid');
      const preset = input.preset && Object.hasOwn(policy.presets ?? {}, input.preset) ? policy.presets![input.preset] : undefined;
      const resolved = resolveWorkerModel({ ...policy, serviceFastModel: preset?.model ?? policy.serviceFastModel }, input.model);
      const thinkingLevel = input.thinkingLevel ?? policy.thinkingByModel?.[modelKey(resolved.model)] ?? preset?.thinkingLevel;
      if (thinkingLevel !== undefined && !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(thinkingLevel)) throw new OrchestrationError('worker_thinking_invalid');
      this.options.validate?.(scope, input, resolved.model);
      return { input, thinkingLevel, ...resolved };
    });
    const batchId = this.options.id();
    const tasks: TaskRecord[] = prepared.map(({ input, thinkingLevel, requested, model }) => ({
      id: this.options.id(), batchId, submissionKey, payloadHash, scope: structuredClone(scope), input: structuredClone(input),
      requestedModel: structuredClone(requested), resolvedModel: model, modelPolicyRevision: policy.revision,
      ...(thinkingLevel ? { thinkingLevel } : {}),
      state: 'queued', revision: 1, acceptance: 'pending', modelVerification: 'unverified', queuedAt: this.now(),
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: null }, priceIncomplete: false, steering: [],
    }));
    this.options.store.transaction(() => { for (const task of tasks) this.options.store.put(task); });
    for (const task of tasks) {
      this.queue.push(task.id);
      this.arm(task.id, this.limits.queueTimeoutMs);
      this.notify(task);
    }
    // A Cloud tool may include this admission in an outer receipt transaction.
    // Defer physical launch until that synchronous transaction has committed.
    queueMicrotask(() => this.drainQueue());
    return tasks.map(task => this.require(scope, task.id));
  }

  /** Scoped reads go through the store's scoped entry point; the filter keeps the axes exact. */
  list(scope: TaskScope): TaskRecord[] { return this.options.store.listScope(scope).filter(task => sameScope(task.scope, scope)); }
  require(scope: TaskScope, id: string): TaskRecord {
    const task = this.options.store.get(id);
    if (!task || !sameScope(task.scope, scope)) throw new OrchestrationError('worker_not_found');
    return task;
  }
  async wait(scope: TaskScope, ids: string[], mode: 'any' | 'all' = 'all', timeoutMs = 30_000, signal?: AbortSignal): Promise<TaskRecord[]> {
    if (!ids.length || !Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 30_000) throw new OrchestrationError('worker_wait_invalid');
    if (this.fatalError) throw this.fatalError;
    const records = () => ids.map(id => this.require(scope, id));
    const isReady = () => mode === 'all' ? records().every(task => terminal(task.state)) : records().some(task => terminal(task.state));
    if (isReady() || timeoutMs === 0) return records();
    let listener = () => {}; let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = new Promise<void>((resolve, reject) => {
      listener = () => {
        try { if (this.fatalError) reject(this.fatalError); else if (isReady()) resolve(); }
        catch (error) { reject(error); }
      };
      this.listeners.add(listener); timer = setTimeout(resolve, timeoutMs); listener();
    });
    try { await abortable(pending, signal); return records(); }
    finally { if (timer) clearTimeout(timer); this.listeners.delete(listener); }
  }

  steer(scope: TaskScope, id: string, message: string): TaskRecord {
    const task = this.require(scope, id);
    if (terminal(task.state)) throw new OrchestrationError('worker_not_running');
    if (!message.trim() || message.length > 16384) throw new OrchestrationError('worker_steer_invalid');
    const steerId = this.options.id();
    this.update(id, record => { record.steering.push({ id: steerId, message, at: this.now() }); });
    const live = this.live.get(id);
    if (live?.worker) queueMicrotask(() => {
      const committed = this.options.store.get(id);
      if (committed && !terminal(committed.state) && committed.steering.some(item => item.id === steerId)) void Promise.resolve(live.worker!.steer(message)).catch(() => this.diagnostic(id, 'worker_steer_failed'));
    });
    return this.require(scope, id);
  }
  cancel(scope: TaskScope, id: string): TaskRecord { this.require(scope, id); this.stopTask(id, 'cancelled'); return this.require(scope, id); }
  cancelRun(scope: TaskScope): void {
    this.closedRuns.add(this.scopeKey(scope));
    for (const task of this.list(scope)) if (!terminal(task.state)) this.stopTask(task.id, 'cancelled');
  }
  reopenRun(scope: TaskScope): void {
    if (this.stopped) throw new OrchestrationError('worker_admission_closed');
    this.closedRuns.delete(this.scopeKey(scope));
  }
  completeRun(scope: TaskScope): void {
    if (this.blockers(scope).length) throw new OrchestrationError('worker_required_pending');
    this.cancelRun(scope);
  }
  /**
   * Whether one more task could be admitted for this scope right now. This is the question a parent
   * implicitly answers every time it writes code itself instead of delegating, and the answer has to be
   * the *admission* rule, not the start rule: a task that only gets queued is still delegated, so
   * `hasSlot` (which governs when a queued task starts running) deliberately plays no part here.
   * `perProvider` is likewise absent — it depends on the model the hypothetical task would resolve to,
   * which nobody has chosen yet. Read-only: this admits nothing and reserves nothing.
   */
  capacity(scope: TaskScope): WorkerCapacity {
    // The same split as `submit`: the queue totals are global (in-flight records), everything else is
    // this run only. This is read on every generation-scale parent tool call, so neither may scan history.
    const queued = this.options.store.listLive().filter(task => task.state === 'queued');
    const queuedInRun = queued.filter(task => sameScope(task.scope, scope)).length;
    const open = !this.stopped && !this.closedRuns.has(this.scopeKey(scope));
    return {
      observedAt: new Date(this.now()).toISOString(),
      admits: open && queued.length < this.limits.queued && queuedInRun < this.limits.perRunQueued,
      admissionOpen: open, queuedTotal: queued.length, queuedInRun,
      liveInRun: this.list(scope).filter(task => !terminal(task.state)).length,
      limits: { queued: this.limits.queued, perRunQueued: this.limits.perRunQueued, perRun: this.limits.perRun },
    };
  }
  blockers(scope: TaskScope): TaskRecord[] {
    return this.list(scope).filter(task => task.input.dependency === 'required' && task.acceptance !== 'accepted' && task.acceptance !== 'superseded');
  }
  /** Caller validates domain baseline/source evidence; acceptance is not host execution. */
  decide(scope: TaskScope, id: string, decision: 'accepted' | 'rejected' | 'superseded', expectedRevision: number, validate: (task: TaskRecord) => void): TaskRecord {
    const task = this.require(scope, id);
    if (task.revision !== expectedRevision) throw new OrchestrationError('worker_revision_conflict');
    if (decision === 'accepted' && task.state !== 'succeeded') throw new OrchestrationError('worker_result_unavailable');
    validate(task);
    if (decision === 'superseded' && !terminal(task.state)) this.stopTask(id, 'cancelled');
    this.update(id, record => { record.acceptance = decision; });
    return this.require(scope, id);
  }
  /** In-flight records only: shutdown never needs the history (terminal records stay as they are). */
  shutdown(): void { this.stopped = true; for (const task of this.options.store.listLive()) if (!terminal(task.state)) this.stopTask(task.id, 'cancelled'); }
  /** Wait for physical sessions to finish; logical cancellation alone does not release slots. */
  async settled(): Promise<void> { await Promise.all([...this.live.values()].map(live => live.promise)); }

  /** Stable usage policy for tool descriptions/worker startup; never includes changing usage. There is no token limit. */
  usagePolicy() {
    return { scope: 'all_workers_in_this_run' as const, limit: null,
      basis: ['input', 'output', 'cacheRead', 'cacheWrite'] as const, cachedInputCountsEveryRequest: true,
      unit: 'input-equivalent-tokens', rawUsageSeparate: true, unknownPricePolicy: 'conservative-raw',
      meaning: 'Usage and cost are recorded and shown only; no token limit refuses, pauses or stops work. Context-window overflow is handled by the worker session itself (automatic compaction).',
      taskTimeoutMs: this.limits.taskTimeoutMs ?? null };
  }
  /** Recorded usage of every worker in the run; cancellations and retries retain usage. Observation only. */
  usage(scope: TaskScope) {
    const tasks = this.list(scope);
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let inputEquivalent = 0, cost = 0, priceIncomplete = false;
    for (const task of tasks) {
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) tokens[key] += task.usage[key];
      inputEquivalent += this.taskTokens(task);
      if (task.priceIncomplete) priceIncomplete = true; else cost += task.usage.cost ?? 0;
    }
    return { ...this.usagePolicy(), observedAt: this.now(), rawUsed: tasks.reduce((sum, task) => sum + this.rawTokens(task), 0), inputEquivalent, tokens,
      cost: priceIncomplete ? null : cost, priceIncomplete,
      taskWeights: tasks.filter(task => task.budgetWeights).map(task => ({ taskId: task.id, ...task.budgetWeights })) };
  }
  private scopeKey(scope: TaskScope): string { return JSON.stringify([scope.principalId, scope.projectId, scope.conversationId, scope.runId]); }
  private rawTokens(task: TaskRecord): number { return task.usage.input + task.usage.output + task.usage.cacheRead + task.usage.cacheWrite; }
  private taskTokens(task: TaskRecord): number { return task.budgetTokens ?? this.rawTokens(task); }
  private hasSlot(task: TaskRecord): boolean {
    const live = [...this.live.values()].map(entry => entry.task);
    return live.length < this.limits.concurrent
      && live.filter(other => sameScope(other.scope, task.scope)).length < this.limits.perRun
      && live.filter(other => other.scope.principalId === task.scope.principalId).length < this.limits.perPrincipal
      && live.filter(other => other.resolvedModel.provider === task.resolvedModel.provider).length < this.limits.perProvider;
  }
  private drainQueue(): void {
    if (this.stopped) return;
    for (const id of [...this.queue]) if (!this.options.store.get(id)) { this.clearTimer(id); this.queue.splice(this.queue.indexOf(id), 1); }
    while (true) {
      if (this.stopped) break;
      const eligible = this.queue.map(id => this.options.store.get(id)).filter((task): task is TaskRecord => !!task && task.state === 'queued' && !this.closedRuns.has(this.scopeKey(task.scope)) && this.hasSlot(task));
      const task = eligible.find(record => this.scopeKey(record.scope) !== this.lastRun) ?? eligible[0];
      if (!task) break;
      this.queue.splice(this.queue.indexOf(task.id), 1); this.lastRun = this.scopeKey(task.scope);
      this.start(task);
    }
  }
  private start(task: TaskRecord): void {
    const live: Live = { task, controller: new AbortController() };
    this.live.set(task.id, live); // Reserve synchronously before calling an async runner.
    try { this.update(task.id, record => { record.state = 'running'; record.startedAt = this.now(); }); }
    catch { this.live.delete(task.id); return; }
    this.arm(task.id, this.limits.taskTimeoutMs);
    // The closure settles exactly once. The physical slot stays occupied until run() settles.
    live.promise = (async () => {
      try {
        const result = await this.options.runner.run(this.options.store.get(task.id)!, live.controller.signal,
          event => this.event(task.id, event), worker => {
            live.worker = worker;
            if (live.controller.signal.aborted) return;
            for (const steer of this.options.store.get(task.id)!.steering) void Promise.resolve(worker.steer(steer.message)).catch(() => this.diagnostic(task.id, 'worker_steer_failed'));
          });
        // A partial result is evidence, never a delivery: it cannot make the task `succeeded`.
        if (!terminal(this.options.store.get(task.id)!.state)) this.update(task.id, record => {
          const failureCode = result.failureCode ?? (result.partial ? 'worker_partial' : undefined);
          record.result = failureCode === result.failureCode ? result : { ...result, failureCode }; record.failureCode = failureCode;
          if (result.stop) record.stop = result.stop;
          record.state = failureCode ? 'failed' : 'succeeded'; record.finishedAt = this.now();
        });
        // The task already stopped (cancel, deadline, supersede). Whatever the runner still hands back — a
        // partial stop or a complete result that raced the cancel — is kept as partial evidence only, so its
        // refs stay visible without granting acceptance or execution authority.
        else if (result.stop || result.text || result.artifactRefs?.length) this.update(task.id, record => {
          if (result.text || result.artifactRefs?.length) record.result = { ...result, partial: true, failureCode: record.failureCode ?? result.failureCode };
          if (result.stop) record.stop = result.stop;
        });
      } catch (error) {
        if (!this.stopped && !terminal(this.options.store.get(task.id)!.state)) {
          try { this.update(task.id, record => {
            record.state = 'failed'; record.failureCode = error instanceof OrchestrationError ? error.code : 'worker_execution_failed'; record.finishedAt = this.now();
          }); } catch { /* update() already fenced admission and physical work. */ }
        }
      } finally {
        this.clearTimer(task.id); this.live.delete(task.id);
        // After the final record committed; the callback decides on its own whether the stop was unexpected.
        queueMicrotask(() => {
          const ended = this.options.store.get(task.id);
          if (ended && !this.stopped) try { this.options.sessionEnded?.(structuredClone(ended)); } catch { /* The committed task stays as it is. */ }
        });
        this.drainQueue();
      }
    })();
  }
  private event(id: string, event: RunnerEvent): void {
    const task = this.options.store.get(id)!;
    // Late model usage still matters for accounting; late output never revives cancelled work.
    if (event.type === 'model-end') {
      this.update(id, record => {
        if (event.observedModel) {
          record.observedModel = event.observedModel;
          record.modelVerification = modelKey(event.observedModel) === modelKey(record.resolvedModel) ? 'matched' : 'mismatch';
        }
        const raw = event.usage.input + event.usage.output + event.usage.cacheRead + event.usage.cacheWrite;
        record.budgetTokens = this.taskTokens(record) + (event.budgetTokens ?? raw);
        if (event.budgetWeights) record.budgetWeights = event.budgetWeights;
        for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) record.usage[key] += event.usage[key];
        if (event.usage.cost === null) { record.priceIncomplete = true; record.usage.cost = null; }
        else if (!record.priceIncomplete) record.usage.cost = (record.usage.cost ?? 0) + event.usage.cost;
      });
      if (!terminal(task.state) && event.observedModel && modelKey(event.observedModel) !== modelKey(task.resolvedModel)) this.stopTask(id, 'failed', 'model_mismatch');
    } else if (event.type === 'model-start') {
      // A stopped task sends nothing further. No token admission: the request is never refused for usage.
      if (terminal(task.state)) throw new OrchestrationError(task.failureCode ?? 'worker_cancelled');
      if (task.modelRequestStartedAt === undefined) this.update(id, record => { record.modelRequestStartedAt ??= this.now(); });
    }
    else if (!terminal(task.state) && event.type === 'diagnostic') this.diagnostic(id, event.code);
    else if (!terminal(task.state) && event.type === 'progress') { try { this.options.progress?.(task, event.live); } catch { /* Live display never affects the task. */ } }
  }
  private diagnostic(id: string, code: string): void { this.update(id, task => { task.failureCode = code; }); }
  private stopTask(id: string, state: 'cancelled' | 'timed_out' | 'failed', code?: string): void {
    const task = this.options.store.get(id);
    if (!task || terminal(task.state)) return;
    this.update(id, record => { record.state = state; record.failureCode = code; record.finishedAt = this.now(); });
    queueMicrotask(() => {
      const committed = this.options.store.get(id); if (!committed || committed.state !== state) return;
      const index = this.queue.indexOf(id); if (index >= 0) this.queue.splice(index, 1);
      this.clearTimer(id); this.live.get(id)?.controller.abort(new OrchestrationError(code ?? 'worker_cancelled'));
      this.drainQueue();
    });
  }
  private arm(id: string, ms: number | undefined): void { this.clearTimer(id); if (ms !== undefined) this.timers.set(id, setTimeout(() => this.stopTask(id, 'timed_out', 'worker_deadline'), ms)); }
  private clearTimer(id: string): void { const timer = this.timers.get(id); if (timer) clearTimeout(timer); this.timers.delete(id); }
  private update(id: string, apply: (task: TaskRecord) => void): void {
    let task!: TaskRecord;
    try { this.options.store.transaction(() => { task = this.options.store.get(id)!; apply(task); task.revision++; this.options.store.put(task); }); }
    catch (error) { this.failClosed(); throw error; }
    this.notify(task);
  }
  private failClosed(): void {
    this.fatalError ??= new OrchestrationError('worker_store_unavailable');
    this.stopped = true;
    for (const id of [...this.timers.keys()]) this.clearTimer(id);
    for (const live of this.live.values()) if (!live.controller.signal.aborted) live.controller.abort(this.fatalError);
    for (const listener of this.listeners) { try { listener(); } catch { /* Wait listeners must not escape a storage failure. */ } }
  }
  private notify(task: TaskRecord): void {
    try { this.options.changed?.(structuredClone(task)); } catch { /* Persisted state remains readable. */ }
    for (const listener of this.listeners) { try { listener(); } catch { /* A listener cannot corrupt committed task state. */ } }
  }
}
