// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { selectedWorkerRole } from './worker-models.js';
import type { RunRecord } from '../records.js';
import { guardWorkerHost, WorkerTaskProjection, type DurableModels, type Harness } from '@aimo/durable-host';
import type { HostApi, HostContext } from '@aimo/host-api';
import type { CloudServices } from '../services/index.js';
import { serviceActor } from './snapshot-adapter.js';
import { WorkerDomainServices, requireAuthorizedReferences } from '../services/workers.js';

export function cloudWorkerHost<T extends HostApi>(host: T, harness: Harness, sessions: CloudServices, models: DurableModels,
  configuration?: { limits?: Partial<NonNullable<HostApi['workers']>['limits']>; handoffIntegrityAccepted?: boolean }) {
  const domain = new WorkerDomainServices(sessions.store);
  return guardWorkerHost(host, { harness, models, ...configuration,
    resolveRole(role, context) {
      const runId = sessions.store.get<string>('durable_active_run', context.conversationId);
      const run = runId ? sessions.store.get<RunRecord>('run', runId) : undefined;
      if (!run || !run.durable || run.run.phase === 'terminal' || run.principalId !== context.principalId || run.projectId !== context.projectId || run.run.conversationId !== context.conversationId) return undefined;
      return selectedWorkerRole(models, role, run.run.frozenInput.workerConfig);
    },
    runKey: context => sessions.store.get<string>('durable_active_run', context.conversationId) ?? context.conversationId,
    authorize(context) {
      try { sessions.project(serviceActor(context), context.projectId); return true; } catch { return false; }
    },
    stopDecision: (identity, state) => domain.stopDecision(sessions.store.get<string>('durable_active_run', identity.conversationId) ?? identity.conversationId, state),
    async authorizeReferences(context, packages) {
      sessions.project(serviceActor(context), context.projectId);
      requireAuthorizedReferences(sessions.store, packages.map(pack => ({ texts: [pack.purpose], refs: pack.inputRefs })));
    },
  });
}
export function cloudWorkerProjection(harness: Harness, resolve: (id: string) => import('@aimo/durable-host').ConversationId): { read(context: HostContext): Promise<import('@aimo/durable-host').WorkerTaskView>; stop(context: HostContext, ids: readonly string[], runId?: string): Promise<import('@aimo/durable-host').WorkerTaskView> } {
  const projection = new WorkerTaskProjection(harness);
  return {
    read: (context: HostContext) => projection.read(resolve(context.conversationId)),
    stop: (context: HostContext, ids: readonly string[], runId?: string) => projection.stop(resolve(context.conversationId), ids, runId),
  };
}

export function workerTaskList(view: import('@aimo/durable-host').WorkerTaskView, runId: string): import('@aimo/contracts').WorkerTaskList {
  const completed = view.batches.filter(batch => batch.runId === runId);
  const completedIds = new Set(completed.map(batch => batch.taskId));
  const tasks: import('@aimo/contracts').WorkerTaskSummary[] = view.tasks.filter(task => ['aimo.worker','aimo.worker_batch'].includes(task.kind) && task.runId === runId && task.model && !completedIds.has(Number(task.id))).map(task => ({
    taskId: String(task.id), batchId: String(task.owner), purpose: (task.purpose ?? 'Worker').slice(0, 512),
    requestedModel: { provider: task.model!.provider, id: task.model!.id }, resolvedModel: { provider: task.model!.provider, id: task.model!.id },
    modelVerification: 'unverified' as const, state: task.abortRequested ? 'cancelled' as const : ('phase' in task.state && ['dependencies', 'queue'].includes(task.state.phase)) ? 'queued' as const : 'running' as const,
    dependency: 'required' as const, acceptance: 'pending' as const, revision: 0, queuedAt: task.queuedAt,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: null },
  }));
  for (const batch of completed) {
    const unknown = batch.physical === 'unknown' || batch.physical === 'inflight';
    const unresolved = unknown || !batch.receipt;
    const succeeded = batch.state === 'completed' && !unresolved;
    const numeric = (key: string) => typeof batch.usage?.[key] === 'number' && Number.isSafeInteger(batch.usage[key]) && Number(batch.usage[key]) >= 0 ? Number(batch.usage[key]) : 0;
    const cost = batch.usage?.cost && typeof batch.usage.cost === 'object' && !Array.isArray(batch.usage.cost) ? batch.usage.cost.total : undefined;
    const refs = batch.output?.artifactRefs;
    tasks.push({ taskId: String(batch.taskId), batchId: String(batch.supervisorId), purpose: batch.purpose.slice(0, 512), requestedModel: { provider: batch.model.provider, id: batch.model.id }, resolvedModel: { provider: batch.model.provider, id: batch.model.id },
      modelVerification: 'unverified', state: unresolved ? 'interrupted' : succeeded ? 'succeeded' : batch.reason === 'worker_batch_aborted' ? 'cancelled' : 'failed', dependency: 'required', acceptance: succeeded || unresolved ? 'pending' : 'rejected', revision: 0, queuedAt: batch.queuedAt,
      usage: { input: numeric('input'), output: numeric('output'), cacheRead: numeric('cacheRead'), cacheWrite: numeric('cacheWrite'), cost: typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null },
      ...(!succeeded ? { failureCode: batch.reason ?? (!batch.receipt ? 'worker_batch_receipt_unlinked' : 'worker_batch_outcome_unknown') } : {}),
      result: { text: !batch.receipt ? 'Actual response receipt linkage is unavailable; no new execution is authorized by this projection.' : unknown ? 'Physical outcome/usage unresolved; no replay is authorized and capacity is retained.' : succeeded ? `${batch.stageIds.length} unverified draft proposals share one actual model-response receipt and await human confirmation; they are not independent model executions.` : 'Batch draft validation or publication failed; recorded usage is retained.',
        ...(Array.isArray(refs) ? { artifactRefs: refs as unknown as import('@aimo/contracts').ArtifactRef[] } : {}),
        structured: { executionMode: 'response-only-batch', stageIds: batch.stageIds, contractHash: batch.contractHash, physicalState: batch.physical, sharedUsageRef: batch.receipt,
          usageRecorded: batch.usage !== null, recordedModelResponses: batch.receipt ? 1 : 0 }, partial: !succeeded },
    });
  }
  return { nextCursor: 0, pending: view.tasks.filter(task => task.runId === runId).map(task => String(task.id)), tasks };
}
