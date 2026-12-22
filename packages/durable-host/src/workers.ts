// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { BACKGROUND_CONTEXT, withAbortSignal, withCancel } from '@earendil-works/chord/context';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentDoc, defineDoc, type ConversationId, type Harness, type JsonObject, type EntryId, type TaskId } from '@earendil-works/pi-durable';
import type { HostApi, HostContext, HostResult, ScopeEntry, WorkersPort, WorkerModelRole, ExecutionIntent } from '@aimo/host-api';
import { HostExecutionIntentsDoc, HostExecutionLinksDoc } from './runtime/links.js';
import type { DurableModels } from './models.js';

const Workers = defineDoc<{ tasks: Record<string, JsonObject> }>({ checkpointWhen: () => false, kind: 'aimo.worker_results', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ tasks: {} }) });
const BatchResults = defineDoc<{ batches: Record<string, JsonObject> }>({ checkpointWhen: () => false, kind: 'aimo.worker_batch_results', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ batches: {} }) });
const BatchJournal = defineDoc<{ taskId: number; contractHash: string; started: boolean; answer?: JsonObject; receipt?: JsonObject }>({ checkpointWhen: () => false, kind: 'aimo.worker_batch_journal', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ taskId: 0, contractHash: '', started: false }) });
const BatchReservations = defineDoc<{ entries: Record<string, JsonObject> }>({ checkpointWhen: () => false, kind: 'aimo.worker_reservations', version: 1, scope: 'session', initial: () => ({ entries: {} }) });
export interface WorkerBatchProjection {
  taskId: number; runId: string; supervisorId: number; purpose: string; model: WorkerInput['model']; stageIds: string[]; contractHash: string;
  state: string; physical: string; queuedAt: number; usage: JsonObject | null; receipt: { taskId: number; conversationId: number; entryId: number } | null; output: JsonObject | null; reason?: string;
}

type WorkerContext = HostContext & { workerTaskId?: string; durableConversationId?: string };
type WorkerInput = { identity: HostContext; parentId: number; supervisorId: number; run: string; package: { id: string; purpose: string; scope: ScopeEntry[]; workflow?: { runId: string; nodeId: string }; inputRefs: { artifactId: string; version: number }[] }; model: { provider: string; id: string; role: string } };
const deny = (message = 'Worker authority is limited to its delegated package.') => ({ ok: false as const, error: { code: 'unauthorized' as const, message } });
const workerId = (context: HostContext) => (context as WorkerContext).workerTaskId;
export interface WorkerHostOptions {
  harness: Harness;
  models: DurableModels;
  limits?: Partial<WorkersPort['limits']>;
  resolveRole?(role: WorkerModelRole, context: HostContext): WorkerModelRole | undefined;
  handoffIntegrityAccepted?: boolean;
  runKey(context: HostContext): string;
  authorize(context: HostContext): boolean;
  stopDecision?: WorkersPort['stopDecision'];
  authorizeReferences?: WorkersPort['authorizeReferences'];
}
export function workerServices(options: WorkerHostOptions): WorkersPort {
  return { limits: { concurrent: 16, perRun: options.handoffIntegrityAccepted ? 6 : 4, perPrincipal: 8, perProvider: 8, queued: 256, perRunQueued: 32, ...options.limits },
    async waitForCapacity({ taskIds, timeoutMs, signal }) {
      const waiting = withCancel(withAbortSignal(signal, BACKGROUND_CONTEXT));
      try {
        await Promise.any([
          delay(timeoutMs, undefined, { signal: waiting.context.abortSignal }),
          ...taskIds.map(id => options.harness.waitForTask(id as TaskId, waiting.context)),
        ]);
      } finally { waiting.cancel(); }
    },
    resolve(role, context) {
      const selected = options.resolveRole ? context && options.resolveRole(role, context) : role;
      if (!selected) return undefined;
      const resolved = options.models.roles[selected];
      // Keep the requested package alias; the provider, model id and scoped model reference identify the actual selection.
      return resolved && options.models.health[selected].available ? { ...resolved, role } : undefined;
    },
    runKey: options.runKey, async authorize(context) { return options.authorize(context); }, stopDecision: options.stopDecision, authorizeReferences: options.authorizeReferences };
}
export function guardWorkerHost<T extends HostApi>(host: T, options: WorkerHostOptions): T {
  const input = async (context: HostContext): Promise<(WorkerInput & { workerTaskId: string }) | undefined> => {
    const binding = (context as WorkerContext).durableConversationId;
    const conversation = binding && /^[1-9][0-9]*$/.test(binding) ? await options.harness.commit(tx => tx.conversation(Number(binding) as ConversationId), BACKGROUND_CONTEXT) : undefined;
    const id = conversation?.owner ? String(conversation.owner.taskId) : workerId(context);
    if (!id || !/^[1-9][0-9]*$/.test(id) || workerId(context) && workerId(context) !== id) return;
    const record = await options.harness.getTask(Number(id) as TaskId, BACKGROUND_CONTEXT);
    if (record?.kind !== 'aimo.worker' || record.abortRequested || ['terminal', 'completing'].includes(record.state.status)) return;
    if ('checkpoint' in record.state && (record.state.checkpoint as { deadline?: number }).deadline !== undefined && Date.now() >= (record.state.checkpoint as { deadline: number }).deadline) return;
    const value = record.input as unknown as WorkerInput;
    if (['tenant', 'principalId', 'projectId', 'conversationId'].some(key => context[key as keyof HostContext] !== value.identity[key as keyof HostContext]) || !options.authorize(value.identity)) return;
    const children = await options.harness.commit(tx => tx.scanConversations({ ownerTaskId: record.id }, 2), BACKGROUND_CONTEXT);
    if (!children.items.length || children.items.length > 2 || binding && !children.items.some(child => String(child.id) === binding)) return;
    return { ...value, workerTaskId: id };
  };
  const ownsExecution = async (value: WorkerInput & { workerTaskId: string }, execution: import('@aimo/host-api').LedgerExecution) => {
    const intents = await options.harness.snapshot(HostExecutionIntentsDoc, value.parentId as ConversationId, BACKGROUND_CONTEXT);
    const intent = intents?.intents[execution.identityKey];
    if (!intent || intent.commandDigest !== execution.commandDigest || !/^[1-9][0-9]*$/.test(intent.taskId)) return false;
    const task = await options.harness.getTask(Number(intent.taskId) as TaskId, BACKGROUND_CONTEXT);
    if (!task?.conversationId) return false;
    const conversation = await options.harness.commit(tx => tx.conversation(task.conversationId!), BACKGROUND_CONTEXT);
    return String(conversation?.owner?.taskId) === value.workerTaskId;
  };
  const permitsTarget = async (context: HostContext, value: WorkerInput, targetRef: string, write = false) => {
    const scope = await host.scope.read(context);
    return scope.ok && value.package.scope.some(entry => entry.targetRef === targetRef && (!write || entry.role !== 'reference'))
      && scope.value.entries.some(entry => entry.targetRef === targetRef && (!write || entry.role !== 'reference'));
  };
  const ownsArtifact = async (context: HostContext, value: WorkerInput & { workerTaskId: string }, ref: { artifactId: string; version: number }) => {
    const links = await options.harness.snapshot(HostExecutionLinksDoc, value.parentId as ConversationId, BACKGROUND_CONTEXT);
    for (const link of Object.values(links?.links ?? {})) {
      const execution = await host.executions.get(context, link.executionId);
      if (execution.ok && await ownsExecution(value, execution.value) && await permitsTarget(context, value, execution.value.targetRef)
        && execution.value.receipt?.artifacts.some(artifact => artifact.artifactId === ref.artifactId && artifact.version === ref.version)) return true;
    }
    return false;
  };
  const permitIntent = async (context: HostContext, intent: ExecutionIntent): Promise<HostResult<void>> => {
    const value = await input(context);
    if (!value) return deny();
    const current = await host.scope.read(value.identity);
    if (!current.ok) return current;
    const effects = (intent.normalizedCommand as unknown as { affectedTargets?: { targetRef: string; write: boolean }[] }).affectedTargets;
    if (!effects?.length || !effects.every(effect => value.package.scope.some(entry => entry.targetRef === effect.targetRef && (!effect.write || entry.role !== 'reference'))
      && current.value.entries.some(entry => entry.targetRef === effect.targetRef && (!effect.write || entry.role !== 'reference')))) return deny();
    if (value.package.workflow && !await host.designWorkflows?.checkAdaptive(context, value.package.workflow, intent)) return deny('Workflow node contract refused this effect.');
    return { ok: true, value: undefined };
  };
  const isWorker = async (context: HostContext) => {
    if (workerId(context)) return true;
    const id = (context as WorkerContext).durableConversationId;
    if (!id || !/^[1-9][0-9]*$/.test(id)) return false;
    return !!(await options.harness.commit(tx => tx.conversation(Number(id) as ConversationId), BACKGROUND_CONTEXT))?.owner;
  };
  return new Proxy(host, { get(target, service: keyof HostApi) {
    if (service === 'workers') return workerServices(options);
    if (service === 'environment') return async (context: HostContext) => {
      if (await isWorker(context) && !await input(context)) return deny();
      const binding = (context as WorkerContext).durableConversationId;
      const record = binding ? await options.harness.commit(tx => tx.conversation(Number(binding) as ConversationId), BACKGROUND_CONTEXT) : undefined;
      return host.environment(record?.owner ? { ...context, workerTaskId: String(record.owner.taskId) } as HostContext : context);
    };
    const original = target[service];
    if (!original || typeof original !== 'object') return original;
    return new Proxy(original, { get(port, method: string) {
      const fn = (port as unknown as Record<string, (...args: unknown[]) => unknown>)[method];
      if (typeof fn !== 'function') return fn;
      return async (context: HostContext, ...args: unknown[]) => {
        if (!await isWorker(context)) return fn.call(port, context, ...args);
        const value = await input(context);
        if (!value) return deny();
        if (service === 'questions' || service === 'delivery' || service === 'scope' && method !== 'read' || service === 'snapshot' && method === 'refresh') return deny();
        if (service === 'snapshot' && ['build', 'read'].includes(method)) {
          const snapshot = await host.snapshot.read(value.identity);
          return snapshot.ok ? { ok: true, value: { ...snapshot.value, targets: snapshot.value.targets.filter(target => value.package.scope.some(entry => entry.targetRef === target.targetRef)), pages: [] } } : snapshot;
        }
        if (service === 'snapshot' && method === 'pages') return { ok: true, value: [] };
        if (service === 'scope' && method === 'read') {
          const scope = await host.scope.read(value.identity);
          if (!scope.ok) return scope;
          return { ok: true, value: { ...scope.value, entries: value.package.scope.filter(entry => scope.value.entries.some(parent => parent.targetRef === entry.targetRef && (entry.role === 'reference' || entry.role === parent.role))) } };
        }
        if (service === 'artifacts' && method === 'authorize') {
          const ref = args[0] as { artifactId: string; version: number };
          if (!value.package.inputRefs.some(entry => entry.artifactId === ref.artifactId && entry.version === ref.version) && !await ownsArtifact(context, value, ref)) return deny();
        }
        if (service === 'artifacts' && method === 'read') {
          const path = (args[0] as { path: string }).path;
          const match = /^\/aimo\/artifacts\/([^/]+)\/([1-9][0-9]*)(?:\/|$)/.exec(path);
          const ref = match && { artifactId: match[1]!, version: Number(match[2]) };
          if (!ref || !Number.isSafeInteger(ref.version) || !value.package.inputRefs.some(entry => entry.artifactId === ref.artifactId && entry.version === ref.version) && !await ownsArtifact(context, value, ref)) return deny('Artifact was not delegated to or produced by this task.');
          const allowed = await host.artifacts.authorize(context, ref);
          if (!allowed.ok) return allowed;
        }
        if (service === 'admission' && ['prepare', 'admit'].includes(method)) {
          const task = await options.harness.getTask(Number(workerId(context) ?? (await options.harness.commit(tx => tx.conversation(Number((context as WorkerContext).durableConversationId) as ConversationId), BACKGROUND_CONTEXT))?.owner?.taskId) as TaskId, BACKGROUND_CONTEXT);
          if (task && ['pending', 'running', 'waiting', 'sleeping'].includes(task.state.status) && (task.state as { checkpoint: { recovery?: boolean } }).checkpoint.recovery) return deny('Automatic recovery may reconcile existing executions but cannot create a host execution.');
        }
        if (service === 'admission' && method === 'prepare') {
          if (!value.package.scope.some(entry => entry.targetRef === (args[1] as { targetRef: string }).targetRef)) return deny();
          if (value.package.workflow) {
            const command = structuredClone(args[1] as import('@aimo/host-api').ExecuteInput);
            delete command.call.expectedGeneration;
            delete command.call.afterReceipt;
            args[1] = command;
          }
          const prepared = await host.admission.prepare(context, args[0] as Parameters<HostApi['admission']['prepare']>[1], args[1] as Parameters<HostApi['admission']['prepare']>[2], args[2] as Parameters<HostApi['admission']['prepare']>[3]);
          if (!prepared.ok) return prepared;
          const permitted = await permitIntent(context, prepared.value);
          return permitted.ok ? prepared : permitted;
        }
        if (service === 'admission' && method === 'admit') {
          const permitted = await permitIntent(context, args[0] as ExecutionIntent);
          if (!permitted.ok) return permitted;
        }
        if (service === 'executions') {
          const ids = Array.isArray(args[0]) ? args[0] as string[] : method === 'get' ? [args[0] as string] : [];
          for (const id of ids) { const execution = await host.executions.get(context, id); if (!execution.ok) return execution; if (!await permitsTarget(context, value, execution.value.targetRef, method === 'cancel') || method === 'cancel' && !await ownsExecution(value, execution.value)) return deny(); }
        }
        return fn.call(port, context, ...args);
      };
    } });
  } }) as T;
}
export class WorkerTaskProjection {
  constructor(readonly harness: Harness) {}
  async read(conversationId: ConversationId) {
    const watch = await this.harness.watchTaskGraph(BACKGROUND_CONTEXT);
    try {
      const tasks = await Promise.all(Object.values(watch.value.tasks).filter(task => task.conversationId === conversationId && ['aimo.worker', 'aimo.worker_supervisor', 'aimo.worker_batch', 'aimo.worker_batch_job'].includes(task.kind)).map(async task => {
        const record = await this.harness.getTask(task.id, BACKGROUND_CONTEXT);
        const input = record?.input as unknown as WorkerInput | undefined;
        return { ...task, runId: input?.run, purpose: input?.package?.purpose, model: input?.model, queuedAt: record?.startedAt ?? 0 };
      }));
      const batchResults = await this.harness.snapshot(BatchResults, conversationId, BACKGROUND_CONTEXT);
      const reservations = (await this.harness.snapshot(BatchReservations, BACKGROUND_CONTEXT))?.entries ?? {};
      const batches: WorkerBatchProjection[] = [];
      for (const value of Object.values(batchResults?.batches ?? {}).slice(-128)) {
        const taskId = Number(value.taskId), record = Number.isSafeInteger(taskId) && taskId > 0 ? await this.harness.getTask(taskId as TaskId, BACKGROUND_CONTEXT) : undefined;
        if (record?.kind !== 'aimo.worker_batch' || record.conversationId !== conversationId) continue;
        const input = record.input as unknown as WorkerInput & { stageIds: string[]; contractHash: string; id: string };
        const receiptValue = value.receipt as Record<string, unknown> | undefined;
        let receipt: WorkerBatchProjection['receipt'] = null, usage: JsonObject | null = null;
        if (receiptValue && Number(receiptValue.taskId) === taskId && Number.isSafeInteger(receiptValue.conversationId) && Number.isSafeInteger(receiptValue.entryId)) {
          const childId = Number(receiptValue.conversationId) as ConversationId;
          const child = await this.harness.commit(tx => tx.conversation(childId), BACKGROUND_CONTEXT);
          const journal = await this.harness.snapshot(BatchJournal, childId, BACKGROUND_CONTEXT);
          const entry = await this.harness.commit(tx => tx.entry(Number(receiptValue.entryId) as EntryId), BACKGROUND_CONTEXT);
          const dataValue = entry?.data;
          const data = dataValue && typeof dataValue === 'object' && !Array.isArray(dataValue) ? dataValue : undefined;
          if (child?.owner?.taskId === record.id && journal?.taskId === taskId && journal.contractHash === input.contractHash && journal.receipt?.entryId === receiptValue.entryId
            && entry?.kind === 'aimo.worker_batch_model' && entry.conversationId === childId && data?.taskId === String(taskId) && data?.runId === input.run && data?.contractHash === input.contractHash) {
            receipt = { taskId, conversationId: Number(childId), entryId: Number(receiptValue.entryId) };
            const observedUsage = journal.answer?.usage;
            if (observedUsage && typeof observedUsage === 'object' && !Array.isArray(observedUsage)) usage = observedUsage;
          }
        }
        const reservation = reservations[JSON.stringify([input.supervisorId, input.id])];
        const outputValue = value.output;
        batches.push({ taskId, runId: input.run, supervisorId: input.supervisorId, purpose: input.package.purpose, model: input.model, stageIds: [...input.stageIds], contractHash: input.contractHash,
          state: String(value.state), physical: String(reservation?.physical ?? 'unknown'), queuedAt: Number(reservation?.createdAt ?? record.startedAt ?? 0), receipt, usage,
          output: outputValue && typeof outputValue === 'object' && !Array.isArray(outputValue) ? outputValue : null, ...(typeof value.reason === 'string' ? { reason: value.reason } : {}) });
      }
      return { tasks, batches,
        results: (await this.harness.snapshot(Workers, conversationId, BACKGROUND_CONTEXT))?.tasks ?? {} };
    } finally { await watch.stop(); }
  }
  async stop(conversationId: ConversationId, ids: readonly string[], runId?: string) {
    const records = await Promise.all(ids.map(id => /^[1-9][0-9]*$/.test(id) ? this.harness.getTask(Number(id) as TaskId, BACKGROUND_CONTEXT) : undefined));
    if (records.some(record => !record || record.conversationId !== conversationId || !['aimo.worker', 'aimo.worker_supervisor', 'aimo.worker_batch', 'aimo.worker_batch_job'].includes(record.kind) || runId !== undefined && (record.input as unknown as WorkerInput).run !== runId)) throw new Error('worker_task_not_owned');
    for (const record of records) await this.harness.abortTask(record!.id, BACKGROUND_CONTEXT);
    return this.read(conversationId);
  }
}

export type WorkerTaskView = Awaited<ReturnType<WorkerTaskProjection['read']>>;

export function gateWorkerSupervisor(supervise: NonNullable<WorkersPort['supervise']>, resolve: (logicalId: string) => ConversationId): NonNullable<WorkersPort['supervise']> {
  return async (transaction, input, ownerTaskId) => {
    const agent = await (transaction as import('@earendil-works/pi-durable').Tx).doc(AgentDoc, resolve(input.identity.conversationId));
    if (!Array.isArray(agent.extensions) || !agent.extensions.includes('workers')) throw new Error('workflow_workers_not_selected');
    return supervise(transaction, input, ownerTaskId);
  };
}
