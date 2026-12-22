// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionProgress, ExecutionStatusResult, HostContext, HostResult, ProgressService } from '@aimo/host-api';
import { ProjectionEventStore } from '../durable/projector-store.js';
import { captureCommitFence, commitAfterAwait, type CommitFence } from './commit-after-await.js';
import {
  installProgressSchema, mergeProgress, readProgress, saveProgress,
  type PersistedProgress, type ProgressExecution,
} from './progress-state.js';

export type { ProgressExecution } from './progress-state.js';
export interface ProgressExecutionSource {
  read(context: HostContext, executionId: string): Promise<HostResult<ProgressExecution>>;
  running(): Promise<readonly ProgressExecution[]>;
}
interface Subscription {
  context: HostContext;
  ids: Set<string>;
  delivered: Map<string, number>;
  callback: (executionId: string, progress: ExecutionProgress) => void;
  unsubscribe: () => void;
}
export interface ProgressServiceOptions {
  fence?(context: HostContext): CommitFence;
  clock?: () => number;
  intervalMs?: number;
  schedule?: (tick: () => void, intervalMs: number) => () => void;
  onError?: (error: unknown) => void;
}

export class HostProgressService implements ProgressService {
  private readonly fence: (context: HostContext) => CommitFence;
  private readonly clock: () => number;
  private readonly intervalMs: number;
  private readonly onError: (error: unknown) => void;
  private readonly subscriptions = new Set<Subscription>();
  private queuedTick?: Promise<void>;
  private readonly schedule: NonNullable<ProgressServiceOptions['schedule']>;
  private cancelTimer?: () => void;
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private readonly events: ProjectionEventStore, private readonly source: ProgressExecutionSource, options: ProgressServiceOptions = {}) {
    this.fence = options.fence ?? (context => captureCommitFence(context));
    this.clock = options.clock ?? Date.now;
    this.intervalMs = options.intervalMs ?? 10_000;
    this.onError = options.onError ?? (() => {});
    if (!Number.isSafeInteger(this.intervalMs) || this.intervalMs < 1 || this.intervalMs > 10_000) {
      throw new Error('Execution progress interval must be between 1 and 10000 ms.');
    }
    this.schedule = options.schedule ?? ((tick, interval) => {
      const timer = setInterval(tick, interval);
      timer.unref();
      return () => clearInterval(timer);
    });
    installProgressSchema(events.db);
  }

  async start(): Promise<void> {
    if (this.closed) throw new Error('Progress service is closed.');
    if (this.cancelTimer) return;
    this.cancelTimer = this.schedule(() => { void this.tick().catch(this.onError); }, this.intervalMs);
    try { await this.tick(); }
    catch (error) { this.cancelTimer(); this.cancelTimer = undefined; throw error; }
  }

  tick(): Promise<void> {
    if (this.closed) return Promise.resolve();
    // A sweep slower than the interval must not pile up ticks: one runs and at most one waits behind it.
    if (this.queuedTick) return this.queuedTick;
    const next = this.tail.catch(() => {}).then(async () => {
      this.queuedTick = undefined;
      for (const execution of await this.source.running()) await this.observe(execution);
    });
    this.queuedTick = next;
    this.tail = next;
    return next;
  }

  async observe(execution: ProgressExecution, fence = this.fence(execution.context)): Promise<ExecutionProgress> {
    if (this.closed) throw new Error('Progress service is closed.');
    const committed = commitAfterAwait(fence, () => this.record(execution), { allowLocked: true });
    if (!committed.ok) throw new Error(committed.error.message);
    const state = committed.value;
    await Promise.all([...this.subscriptions].filter(subscription => subscription.ids.has(execution.executionId))
      .map(subscription => this.deliver(subscription, state)));
    return { ...state.progress };
  }

  async status(context: HostContext, executionIds: string[]): Promise<HostResult<ExecutionStatusResult>> {
    const fence = this.fence(context);
    const executions = await this.authorized(context, executionIds);
    if (!executions.ok) return executions;
    const value: ExecutionStatusResult = {};
    for (const execution of executions.value) value[execution.executionId] = await this.observe(execution, fence);
    return { ok: true, value };
  }

  async subscribe(context: HostContext, executionIds: string[], onProgress: Subscription['callback']): Promise<HostResult<() => void>> {
    const fence = this.fence(context);
    const executions = await this.authorized(context, executionIds);
    if (!executions.ok) return executions;
    if (context.signal?.aborted || this.closed) return { ok: true, value: () => {} };
    const subscription: Subscription = {
      context, ids: new Set(executionIds), delivered: new Map(), callback: onProgress,
      unsubscribe: () => {
        this.subscriptions.delete(subscription);
        context.signal?.removeEventListener('abort', subscription.unsubscribe);
      },
    };
    const committed = commitAfterAwait(fence, () => this.subscriptions.add(subscription), { allowLocked: true });
    if (!committed.ok) return committed;
    context.signal?.addEventListener('abort', subscription.unsubscribe, { once: true });
    try {
      for (const execution of executions.value) {
        const recorded = commitAfterAwait(fence, () => this.record(execution), { allowLocked: true });
        if (!recorded.ok) { subscription.unsubscribe(); return recorded; }
        await this.deliver(subscription, recorded.value);
      }
    }
    catch (error) { subscription.unsubscribe(); throw error; }
    return { ok: true, value: subscription.unsubscribe };
  }

  async stop(): Promise<void> {
    this.closed = true;
    this.cancelTimer?.(); this.cancelTimer = undefined;
    for (const subscription of this.subscriptions) subscription.unsubscribe();
    await this.tail.catch(() => {});
  }

  private record(execution: ProgressExecution): PersistedProgress {
    if (!Number.isSafeInteger(execution.admittedAt) || execution.admittedAt < 0) throw new Error('Invalid execution admission time.');
    let result!: PersistedProgress;
    this.events.transaction(append => {
      const previous = readProgress(this.events.db, execution.executionId);
      if (previous && (previous.context.tenant !== execution.context.tenant || previous.context.projectId !== execution.context.projectId
        || previous.context.conversationId !== execution.context.conversationId || previous.admittedAt !== execution.admittedAt)) {
        throw new Error('Execution progress identity cannot be rebound.');
      }
      const progress = mergeProgress(previous?.progress, execution.progress, this.clock() - execution.admittedAt, previous?.settlementRevision, execution.settlementRevision);
      const settlementRevision = Math.max(previous?.settlementRevision ?? -1, execution.settlementRevision ?? -1);
      if (previous && settlementRevision === (previous.settlementRevision ?? -1) && JSON.stringify(previous.progress) === JSON.stringify(progress)) { result = previous; return; }
      const sequence = (previous?.sequence ?? 0) + 1;
      result = { ...execution, sequence, progress, ...(settlementRevision < 0 ? {} : { settlementRevision }) };
      append({ eventId: `${execution.executionId}:p:${sequence}`, conversationId: execution.context.conversationId,
        executionId: execution.executionId, occurredAt: new Date(this.clock()).toISOString(), type: 'execution.progress',
        payload: { executionId: execution.executionId, ...progress } });
      saveProgress(this.events.db, result);
    });
    return result;
  }

  private async authorized(context: HostContext, executionIds: string[]): Promise<HostResult<ProgressExecution[]>> {
    if (executionIds.length < 1 || executionIds.length > 16 || executionIds.some(id => !id)) {
      return { ok: false, error: { code: 'schema_invalid', message: 'Expected 1 to 16 execution identifiers.' } };
    }
    const executions: ProgressExecution[] = [];
    for (const executionId of new Set(executionIds)) {
      const result = await this.source.read(context, executionId);
      if (!result.ok) return result;
      const execution = result.value;
      if (execution.executionId !== executionId || execution.context.tenant !== context.tenant
        || execution.context.projectId !== context.projectId || execution.context.conversationId !== context.conversationId) {
        return { ok: false, error: { code: 'unauthorized', message: 'Execution access is not granted.' } };
      }
      executions.push(execution);
    }
    return { ok: true, value: executions };
  }

  private async deliver(subscription: Subscription, state: PersistedProgress): Promise<void> {
    const fence = this.fence(subscription.context);
    try {
      const access = await this.authorized(subscription.context, [state.executionId]);
      if (!access.ok) { subscription.unsubscribe(); return; }
      if (!this.subscriptions.has(subscription)) return;
      const latest = readProgress(this.events.db, state.executionId) ?? state;
      if ((subscription.delivered.get(state.executionId) ?? 0) >= latest.sequence) return;
      const committed = commitAfterAwait(fence, () => {
        subscription.delivered.set(state.executionId, latest.sequence);
        subscription.callback(state.executionId, { ...latest.progress });
      }, { allowLocked: true });
      if (!committed.ok) subscription.unsubscribe();
    } catch (error) { subscription.unsubscribe(); this.onError(error); }
  }
}
