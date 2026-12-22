// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type {
  ExecutionService, HostContext, HostResult, LedgerExecution, ExecutionReceipt,
  ExecutionStatusResult, ExecutionWaitResult, ExecutionReconcileResult, ExecutionCancelResult,
  PairDocument, UnresolvedExecution, ProgressService, ExecutionProgress,
} from '@aimo/host-api';
import type { Actor } from '../auth.js';
import type { CloudServices } from '../services/index.js';
import type { DeviceGateway } from '../gateway.js';
import type { Store } from '../store.js';
import type { ExecutionRecord } from '../records.js';
import type { Artifact } from '@aimo/contracts';
import type { HostAuthority } from './authorization.js';
import { captureCommitFence, commitAfterAwait } from './commit-after-await.js';
import { ExecutionIdentityLedger } from './execution-identity.js';
import { executionReceipt } from './execution-receipt.js';
import type { SettlementWait } from './execution-notifications.js';
import { refusal, success } from './conversation-gate.js';
import { EXECUTION_WAIT_MS, UNSENT_GRACE_MS, UNSENT_POLL_MS, executionResolved, executionUnresolved, withResolutionGuidance } from './execution-resolution.js';

export class HostExecutionService implements ExecutionService, ProgressService {
  constructor(
    private readonly store: Pick<Store, 'get' | 'put' | 'transaction' | 'events'>,
    private readonly ledger: ExecutionIdentityLedger,
    private readonly authority: HostAuthority,
    private readonly sessions: Pick<CloudServices, 'getExecutionResult'>,
    private readonly gateway: Pick<DeviceGateway, 'wait' | 'reconcile' | 'control'>,
    private readonly actor: (context: HostContext) => Actor,
    private readonly clock: () => number = Date.now,
    private readonly receiptCommitted: (receiptId: string) => Promise<boolean> = async () => false,
    private readonly waitForSettlement?: SettlementWait,
    private readonly orphanVisible?: (context: HostContext, targetRef: string) => Promise<boolean>,
  ) {}

  async get(context: HostContext, executionId: string): Promise<HostResult<LedgerExecution>> {
    const authorized = this.authority.authorize(context);
    if (!authorized.ok) return authorized;
    const link = this.ledger.byExecutionId(executionId);
    if (!link || link.identity.tenant !== context.tenant || link.identity.projectId !== context.projectId
      || link.identity.conversationId !== context.conversationId) return refusal('unauthorized', 'Execution access is not granted.');
    const record = this.store.get<ExecutionRecord>('execution', executionId);
    if (!record) return { ok: false, error: { code: 'execution_unknown', message: 'Execution is missing from the ledger.' } };
    const allowed = this.authority.execution(context, record);
    if (!allowed.ok) return allowed;
    const result = this.sessions.getExecutionResult(this.actor(context), executionId);
    const targetRef = this.store.get<{ targetRef: string; incarnation: string }>('host_execution_target', executionId);
    if (!targetRef) return { ok: false, error: { code: 'execution_unknown', message: 'Execution target binding is missing.' } };
    const settled = executionResolved(result.snapshot);
    const unresolved = executionUnresolved(result.snapshot, record.submit.deadlineUtc, this.clock());
    const outcome = result.snapshot.outcome === 'input_required' ? 'unknown' : result.snapshot.outcome;
    const progress: ExecutionProgress = {
      stage: settled ? outcome : unresolved ? 'unknown' : result.snapshot.dispatchState === 'observed_running' ? 'running' : record.sent ? 'dispatched' : 'admitted',
      ...(settled || unresolved ? { outcome: unresolved ? 'unknown' as const : outcome } : {}),
      elapsedMs: Math.max(0, (record.finishedAt ? Date.parse(record.finishedAt) : this.clock()) - link.createdAt),
      lastObservedAt: result.snapshot.targetObservation.observedAt ?? new Date(link.createdAt).toISOString(),
      uiThread: result.snapshot.targetObservation.state === 'busy' ? 'busy' : result.snapshot.targetObservation.state === 'available' ? 'idle' : 'unknown',
    };
    const receipt = executionReceipt(executionId, targetRef.incarnation, result,
      this.store.get<Pick<ExecutionReceipt, 'generation' | 'createdTargets'>>('host_execution_receipt_metadata', executionId),
      ref => this.store.get<Artifact>('artifact', `${ref.artifactId}:${ref.version}`)?.name,
      { deadlineUtc: record.submit.deadlineUtc, now: this.clock() });
    return success({ executionId, ...targetRef, identityKey: link.identityKey, commandDigest: link.commandDigest,
      linkState: link.linkState === 'pending' ? 'pending' : 'linked', progress,
      ...(receipt ? { receipt, ...(settled ? { settlementRevision: result.snapshot.revision } : {}) } : {}) });
  }

  async byIdentity(context: HostContext, identityKey: string): Promise<HostResult<LedgerExecution | undefined>> {
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    const link = this.ledger.get(identityKey);
    return link ? this.get(context, link.executionId) : success(undefined);
  }

  private async records(context: HostContext, executionIds: string[]): Promise<HostResult<LedgerExecution[]>> {
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    if (executionIds.length < 1 || executionIds.length > 16 || executionIds.some(id => !id)) return refusal('schema_invalid', 'Expected 1 to 16 execution identifiers.');
    const records: LedgerExecution[] = [];
    for (const id of [...new Set(executionIds)]) {
      const record = await this.get(context, id);
      if (!record.ok) return record;
      records.push(record.value);
    }
    return success(records);
  }

  async status(context: HostContext, executionIds: string[]): Promise<HostResult<ExecutionStatusResult>> {
    const records = await this.records(context, executionIds);
    return records.ok ? success(Object.fromEntries(records.value.map(record => [record.executionId, record.progress]))) : records;
  }

  async wait(context: HostContext, executionIds: string[], mode: 'any' | 'all' = 'all'): Promise<HostResult<ExecutionWaitResult>> {
    const records = await this.records(context, executionIds);
    if (!records.ok) return records;
    if (mode !== 'all' && mode !== 'any') return refusal('schema_invalid', 'Unknown wait mode.');
    const waiting = records.value.filter(record => !record.receipt);
    if (waiting.length && (mode === 'all' || waiting.length === records.value.length)) {
      const controller = new AbortController();
      const signal = context.signal ? AbortSignal.any([context.signal, controller.signal]) : controller.signal;
      let timer: ReturnType<typeof setTimeout> | undefined, stallTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        const pending = waiting.map(record => (this.waitForSettlement ?? this.gateway.wait.bind(this.gateway))(record.executionId, signal));
        const bounded = new Promise<void>(resolve => { timer = setTimeout(resolve, EXECUTION_WAIT_MS); });
        // Waiting cannot help an execution that never left the cloud: once every unsettled one is still unsent after a
        // short grace, return its `admitted` status so the model can cancel or continue instead of using the full bound.
        const stalled = new Promise<void>(resolve => {
          const check = () => {
            const unsettled = waiting.map(record => this.store.get<ExecutionRecord>('execution', record.executionId)).filter(record => record && !record.result);
            if (unsettled.length && unsettled.every(record => !record!.sent)) resolve();
            else if (!signal.aborted) { stallTimer = setTimeout(check, UNSENT_POLL_MS); stallTimer.unref?.(); }
          };
          stallTimer = setTimeout(check, UNSENT_GRACE_MS); stallTimer.unref?.();
        });
        const aborted = new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          if (signal.aborted) reject(signal.reason);
        });
        await Promise.race([mode === 'any' ? Promise.race(pending) : Promise.all(pending), bounded, stalled, aborted]);
      } finally { clearTimeout(timer); clearTimeout(stallTimer); controller.abort(); }
    }
    const current = await this.records(context, executionIds);
    if (!current.ok) return current;
    return success({ receipts: Object.fromEntries(current.value.filter(record => record.receipt).map(record => [record.executionId, withResolutionGuidance(record.receipt!)])),
      statuses: Object.fromEntries(current.value.map(record => [record.executionId, record.progress])),
      pendingExecutionIds: current.value.filter(record => !record.receipt).map(record => record.executionId) });
  }

  async reconcile(context: HostContext, executionIds: string[]): Promise<HostResult<ExecutionReconcileResult>> {
    const fence = captureCommitFence(context, this.authority);
    const records = await this.records(context, executionIds);
    if (!records.ok) return records;
    const dispatched = commitAfterAwait(fence, () => Promise.all(records.value.map(record => this.gateway.reconcile(record.executionId, context.signal))));
    if (!dispatched.ok) return dispatched;
    await dispatched.value;
    const current = await this.records(context, executionIds);
    if (!current.ok) return current;
    if (current.value.some(record => !record.receipt)) return { ok: false, error: { code: 'execution_unresolved', message: 'Executions still await settlement.',
      executionIds: current.value.filter(record => !record.receipt).map(record => record.executionId) } };
    return success(Object.fromEntries(current.value.map(record => [record.executionId, withResolutionGuidance(record.receipt!)])));
  }

  async cancel(context: HostContext, executionIds: string[]): Promise<HostResult<ExecutionCancelResult>> {
    const fence = captureCommitFence(context, this.authority);
    const records = await this.records(context, executionIds);
    if (!records.ok) return records;
    const result: ExecutionCancelResult = {};
    for (const execution of records.value) {
      if (execution.settlementRevision !== undefined) { result[execution.executionId] = { cancelState: 'already_settled' }; continue; }
      const record = this.store.get<ExecutionRecord>('execution', execution.executionId)!;
      const allowed = this.authority.execution(context, record);
      if (!allowed.ok) return allowed;
      if (record.result && ['terminal', 'suppressed'].includes(record.snapshot.dispatchState)) {
        result[execution.executionId] = { cancelState: 'already_settled' }; continue;
      }
      const committed = commitAfterAwait(fence, () => this.store.transaction(() => {
        record.cancelRequested = true;
        record.snapshot.cancelState = 'requested';
        this.store.put('execution', execution.executionId, record);
      }));
      if (!committed.ok) return committed;
      this.gateway.control(record, true);
      result[execution.executionId] = { cancelState: 'requested' };
    }
    return success(result);
  }

  async unresolved(context: HostContext, targetRefs: string[]): Promise<HostResult<UnresolvedExecution[]>> {
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    const executions: UnresolvedExecution[] = [];
    for (const link of this.ledger.links().filter(link => link.identity.tenant === context.tenant && link.identity.projectId === context.projectId)) {
      const binding = this.store.get<{ targetRef: string }>('host_execution_target', link.executionId)
        ?? (link.targetRef ? { targetRef: link.targetRef } : undefined);
      const record = this.store.get<ExecutionRecord>('execution', link.executionId);
      if (!binding || !targetRefs.includes(binding.targetRef)) continue;
      if (!record) {
        if (link.linkState === 'orphaned' && await this.orphanVisible?.(context, binding.targetRef)) {
          executions.push({ executionId: link.executionId, targetRef: binding.targetRef, conversationId: link.identity.conversationId, outcome: 'unknown' });
        }
        continue;
      }
      if (!this.authority.device(context, record.submit.target.deviceId).ok) continue;
      if (link.linkState === 'orphaned' || record.snapshot.outcome === 'unknown' || !['terminal', 'suppressed'].includes(record.snapshot.dispatchState)) {
        executions.push({ executionId: link.executionId, targetRef: binding.targetRef, conversationId: link.identity.conversationId,
          ...(link.linkState === 'orphaned' || record.snapshot.outcome === 'unknown' ? { outcome: 'unknown' } : {}) });
      }
    }
    return success(executions);
  }

  async pendingLinks(context: HostContext): Promise<HostResult<LedgerExecution[]>> {
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    const result: LedgerExecution[] = [];
    for (const link of this.ledger.links().filter(link => link.linkState === 'pending' && link.identity.tenant === context.tenant
      && link.identity.projectId === context.projectId && link.identity.conversationId === context.conversationId)) {
      const record = await this.get(context, link.executionId);
      if (!record.ok) return record;
      result.push(record.value);
    }
    return success(result);
  }

  async markLinked(context: HostContext, executionId: string): Promise<HostResult<PairDocument>> {
    const fence = captureCommitFence(context, this.authority);
    const record = await this.get(context, executionId);
    return record.ok ? commitAfterAwait(fence, () => this.ledger.markLinked(executionId)) : record;
  }

  async acknowledgeReceipt(context: HostContext, executionId: string, settlementRevision: number): Promise<HostResult<void>> {
    const fence = captureCommitFence(context, this.authority);
    const execution = await this.get(context, executionId);
    if (!execution.ok) return execution;
    const id = `receipt:${executionId}:${settlementRevision}`;
    if (!await this.receiptCommitted(id)) return { ok: false, error: { code: 'execution_unresolved',
      message: 'The Durable receipt has not been committed.', executionIds: [executionId] } };
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    const item = this.store.get<import('./execution-identity.js').OutboxItem>('notification_outbox', id);
    if (!item) return { ok: false, error: { code: 'execution_unknown', message: 'Receipt notification is missing.' } };
    return commitAfterAwait(fence, () => this.store.transaction(() => this.store.put('notification_outbox', id, { ...item, state: 'acked', ackedAt: this.clock() })));
  }

  async subscribe(context: HostContext, executionIds: string[], onProgress: (executionId: string, progress: ExecutionProgress) => void): Promise<HostResult<() => void>> {
    const fence = captureCommitFence(context, this.authority);
    const records = await this.records(context, executionIds);
    if (!records.ok) return records;
    const ready = commitAfterAwait(fence, () => undefined);
    if (!ready.ok) return ready;
    let closed = false;
    let reading = false;
    let pending = false;
    const emit = async () => {
      if (closed) return;
      if (reading) { pending = true; return; }
      reading = true;
      const emitFence = captureCommitFence(context, this.authority);
      try {
        const current = await this.records(context, executionIds);
        if (!current.ok) { close(); return; }
        const delivered = commitAfterAwait(emitFence, () => {
          for (const record of current.value) if (!closed) onProgress(record.executionId, record.progress);
        });
        if (!delivered.ok) close();
      } finally {
        reading = false;
        if (pending && !closed) { pending = false; void emit().catch(close); }
      }
    };
    const changed = () => { void emit().catch(close); };
    const timer = setInterval(changed, 10_000);
    timer.unref();
    const close = () => { closed = true; clearInterval(timer); this.store.events.off(context.conversationId, changed); context.signal?.removeEventListener('abort', close); };
    this.store.events.on(context.conversationId, changed);
    context.signal?.addEventListener('abort', close, { once: true });
    if (context.signal?.aborted) close();
    else await emit();
    return success(close);
  }
}
