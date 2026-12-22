// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineDoc, defineTask, UsageDoc, type ConversationId, type EntryId, type JsonObject, type TaskId, type TaskRuntime, type Tx } from '@earendil-works/pi-durable';
import { IdentityDoc, Reservations, StatusDoc, keyOf, type Identity, type WorkerModel, type Reservation } from './documents.js';
import type { ScopeEntry, ArtifactRef, WorkersPort } from '@aimo/host-api';
import { queuedSlot, runningSlot, type WorkerLimits } from './limits.js';

export type WorkerBatchModel = WorkerModel & { providerRouting?: { sort: 'latency' } };
export interface WorkerBatchSpec { id: string; purpose: string; stageIds: string[]; contractHash: string; payload: JsonObject }
export interface WorkerBatchJobInput { identity: Identity; run: string; requestId: string; stopRevision: number; deadline: number; model: WorkerBatchModel; batches: WorkerBatchSpec[]; dispatch?: 'bounded-overlap' }
export interface WorkerBatchInput extends WorkerBatchSpec {
  identity: Identity; run: string; requestId: string; stopRevision: number; deadline: number; model: WorkerBatchModel; parentId: number; supervisorId: number;
  package: { id: string; purpose: string; scope: ScopeEntry[]; inputRefs: ArtifactRef[] };
}
export type WorkerBatchAnswer = JsonObject & { raw: JsonObject; text: string; usage: JsonObject; physicallySettled: boolean };
export type WorkerBatchReceipt = JsonObject & { taskId: number; conversationId: number; entryId: number };
export interface WorkerBatchCall { taskId: string; commit: (...args: any[]) => Promise<any> }
export interface WorkerBatchPorts {
  limits: WorkerLimits;
  waitForCapacity?: WorkersPort['waitForCapacity'];
  /** Trusted backend hash primitive; no Node or host capabilities are imported by this extension. */
  hashContract(content: string): string;
  /** Backend-only bookkeeping, deliberately independent of a cancelled task invocation. */
  journalCommit<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
  active(input: WorkerBatchInput | WorkerBatchJobInput): Promise<boolean>;
  generate(input: WorkerBatchInput, signal: AbortSignal, effectiveDeadline: number): Promise<WorkerBatchAnswer>;
  completed?(input: WorkerBatchJobInput): Promise<boolean>;
  validate(input: WorkerBatchInput, answer: WorkerBatchAnswer): Promise<JsonObject> | JsonObject;
  publish(input: WorkerBatchInput, validated: JsonObject, receipt: WorkerBatchReceipt, signal: AbortSignal): Promise<JsonObject>;
  complete(input: WorkerBatchJobInput, outputs: JsonObject[], call: WorkerBatchCall, signal: AbortSignal): Promise<void>;
  failed?(input: WorkerBatchJobInput, reason: string): Promise<void>;
}
export const WORKER_BATCH_MODEL_KIND = 'aimo.worker_batch_model';
export const WorkerBatchJournal = defineDoc<{
  taskId: number; contractHash: string; started: boolean; answer?: WorkerBatchAnswer; receipt?: WorkerBatchReceipt;
}>({ checkpointWhen: () => false, kind: 'aimo.worker_batch_journal', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({ taskId: 0, contractHash: '', started: false }) });
export const WorkerBatchResults = defineDoc<{ batches: Record<string, { taskId: number; state: string; receipt?: WorkerBatchReceipt; output?: JsonObject; reason?: string }> }>({ checkpointWhen: () => false,
  kind: 'aimo.worker_batch_results', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ batches: {} }),
});
function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}';
  throw new Error('worker_batch_non_json');
}
/** Only binds a server-authored descriptor; a digest by itself never grants admission. */
export function workerBatchContractContent(spec: Omit<WorkerBatchSpec, 'contractHash'>): string { return canonical(spec); }
function validateSpec(spec: WorkerBatchSpec, hash: (content:string)=>string) {
  if (!spec.id || !spec.purpose || spec.stageIds.length < 1 || spec.stageIds.length > 8 || new Set(spec.stageIds).size !== spec.stageIds.length || spec.stageIds.some(id => !id || id.length > 256)
    || spec.contractHash !== hash(workerBatchContractContent({ id: spec.id, purpose: spec.purpose, stageIds: spec.stageIds, payload: spec.payload })) || Buffer.byteLength(canonical(spec)) > 262144) throw new Error('worker_batch_contract_invalid');
}
type BatchCheckpoint = { [P in 'queue' | 'call' | 'publish']: { phase: P; childId?: number; deadline?: number; poll?: number } }['queue' | 'call' | 'publish'];
// Keep every v1 serial checkpoint readable: accepted jobs never change dispatch mode on recovery.
type SerialJobCheckpoint = { [P in 'next' | 'join' | 'complete']: { phase: P; index: number; childId?: number; outputs: JsonObject[] } }['next' | 'join' | 'complete'];
type OverlapJobCheckpoint = { phase: 'overlap'; wake: number; index: number; children: { index: number; taskId: number }[]; outputsByIndex: Record<string, JsonObject> };
type JobCheckpoint = SerialJobCheckpoint | OverlapJobCheckpoint;
type BatchRuntime = TaskRuntime<WorkerBatchInput, BatchCheckpoint, JsonObject, object>;
const resultKey = (input: WorkerBatchInput) => keyOf(input.supervisorId, input.id);

/** Real tasks with one response-only SDK request per batch; no model-facing purity switch. */
export function createWorkerBatchTasks(ports: WorkerBatchPorts) {
  const active = async (input: WorkerBatchInput | WorkerBatchJobInput, runtime: BatchRuntime | TaskRuntime<WorkerBatchJobInput, JobCheckpoint, JsonObject, object>, context: Parameters<BatchRuntime['commit']>[1]) => {
    const parent = 'parentId' in input ? input.parentId as ConversationId : runtime.conversationId;
    const status = await runtime.snapshot(StatusDoc, parent, context);
    return Date.now() < input.deadline && status?.stopRevision === input.stopRevision && !['stopping', 'stopped', 'delivered'].includes(status.state) && await ports.active(input);
  };
  const settle = async (input: WorkerBatchInput, taskId: number, reason: string, childId?: number) => ports.journalCommit(async tx => {
    const entries = (await tx.doc(Reservations)).entries, entry = entries[resultKey(input)];
    const journal = childId ? await tx.doc(WorkerBatchJournal, childId as ConversationId) : undefined;
    if (entry?.taskId === taskId) {
      // A local abort/error or terminal Durable task is not physical provider settlement.
      if (journal?.started && !journal.answer?.physicallySettled) { entry.physical = 'unknown'; entry.state = 'running'; }
      else entry.state = 'released';
    }
    (await tx.doc(WorkerBatchResults, input.parentId as ConversationId)).batches[resultKey(input)] = {
      taskId, state: 'failed', reason, ...(journal?.receipt ? { receipt: journal.receipt } : {}),
    };
  });
  const fail = async (input: WorkerBatchInput, runtime: BatchRuntime, checkpoint: BatchCheckpoint, reason: string, context: Parameters<BatchRuntime['commit']>[1]) => {
    await settle(input, Number(runtime.taskId), reason, checkpoint.childId);
    await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'failed', error: { message: reason } } }), context);
  };
  const batch = defineTask<WorkerBatchInput, BatchCheckpoint, JsonObject>({ name: 'aimo.worker_batch', version: 1, initial: () => ({ phase: 'queue' }), phases: {
    async queue(task, runtime, context) {
      validateSpec(task.input, ports.hashContract);
      if (!await active(task.input, runtime, context)) return fail(task.input, runtime, task.state.checkpoint, 'worker_batch_not_active', context);
      let acquired = false, refused = false;
      let runningTasks: number[] = [];
      await runtime.commit(async tx => {
        const entries = (await tx.doc(Reservations)).entries, key = resultKey(task.input);
        let entry = entries[key];
        if (entry && entry.taskId !== Number(runtime.taskId)) throw new Error('worker_batch_reservation_identity');
        if (!entry) {
          const next: Reservation = { supervisorId: task.input.supervisorId, packageId: task.input.id, taskId: Number(runtime.taskId), run: task.input.run,
            principal: task.input.identity.principalId, provider: task.input.model.provider, state: 'queued', physical: 'prepared', createdAt: runtime.now() };
          if (!queuedSlot(Object.values(entries), next, ports.limits) && !runningSlot(Object.values(entries), next, ports.limits)) { refused = true; return; }
          entries[key] = next; entry = entries[key]!;
        }
        if (entry.physical === 'unknown' || entry.state === 'released' || entry.state === 'refused') { refused = true; return; }
        if (ports.limits.queueTimeoutMs && runtime.now() - entry.createdAt >= ports.limits.queueTimeoutMs) { refused = true; entry.state = 'refused'; return; }
        if (entry.state === 'running' || runningSlot(Object.values(entries), entry, ports.limits)) {
          entry.state = 'running'; entry.startedAt ??= runtime.now(); acquired = true;
          let childId = task.state.checkpoint.childId;
          if (!childId) {
            const child = await tx.createConversation({ ownership: { kind: 'task', taskId: runtime.taskId } });
            childId = Number(child.id);
            // A receipt conversation, never a generic agent: no configure(), submit(), tools or inherited prompt.
            Object.assign(await tx.doc(IdentityDoc, child.id), task.input.identity, { workerTaskId: String(runtime.taskId) });
            Object.assign(await tx.doc(WorkerBatchJournal, child.id), { taskId: Number(runtime.taskId), contractHash: task.input.contractHash, started: false });
          }
          return { status: 'running', checkpoint: { phase: 'call', childId,
            deadline: Math.min(task.input.deadline, ports.limits.taskTimeoutMs ? entry.startedAt + ports.limits.taskTimeoutMs : task.input.deadline) } };
        }
        runningTasks = Object.values(entries).filter(value => value.state === 'running' && value.physical !== 'unknown').map(value => value.taskId);
      }, context);
      if (refused) return fail(task.input, runtime, task.state.checkpoint, 'worker_batch_capacity_refused', context);
      if (!acquired) {
        if (ports.waitForCapacity) await ports.waitForCapacity({ taskIds: runningTasks, timeoutMs: 100, signal: runtime.signal });
        else return runtime.sleepUntil(runtime.now() + 100, { ...task.state.checkpoint, poll: (task.state.checkpoint.poll ?? 0) + 1 }, context);
        await runtime.commit(() => ({ status: 'running', checkpoint: { ...task.state.checkpoint, poll: (task.state.checkpoint.poll ?? 0) + 1 } }), context);
      }
    },
    async call(task, runtime, context) {
      const childId = task.state.checkpoint.childId as ConversationId;
      if (!childId) throw new Error('worker_batch_child_missing');
      const saved = await runtime.snapshot(WorkerBatchJournal, childId, context);
      if (saved?.receipt && saved.answer) return runtime.commit(() => ({ status: 'running', checkpoint: { ...task.state.checkpoint, phase: 'publish' } }), context);
      if (saved?.started) return fail(task.input, runtime, task.state.checkpoint, 'worker_batch_outcome_unknown', context);
      if (!await active(task.input, runtime, context) || Date.now() >= (task.state.checkpoint.deadline ?? 0)) return fail(task.input, runtime, task.state.checkpoint, 'worker_batch_not_active', context);
      await ports.journalCommit(async tx => {
        const record = await tx.task(runtime.taskId), child = await tx.conversation(childId), journal = await tx.doc(WorkerBatchJournal, childId);
        if (record?.kind !== 'aimo.worker_batch' || record.abortRequested || record.state.status === 'terminal' || child?.owner?.taskId !== runtime.taskId || journal.taskId !== Number(runtime.taskId) || journal.contractHash !== task.input.contractHash || journal.started) throw new Error('worker_batch_call_identity');
        journal.started = true;
        const entry = (await tx.doc(Reservations)).entries[resultKey(task.input)];
        if (!entry || entry.taskId !== Number(runtime.taskId) || entry.state !== 'running') throw new Error('worker_batch_reservation_missing');
        entry.physical = 'inflight';
      });
      try {
        const effectiveDeadline = task.state.checkpoint.deadline!;
        const signal = AbortSignal.any([runtime.signal, AbortSignal.timeout(Math.max(1, effectiveDeadline - Date.now()))]);
        const answer = await ports.generate(task.input, signal, effectiveDeadline);
        // Retain real answers and usage even if cancellation/revocation ended the task invocation meanwhile.
        await ports.journalCommit(async tx => {
          const child = await tx.conversation(childId), journal = await tx.doc(WorkerBatchJournal, childId);
          if (child?.owner?.taskId !== runtime.taskId || journal.taskId !== Number(runtime.taskId) || journal.contractHash !== task.input.contractHash || !journal.started) throw new Error('worker_batch_receipt_identity');
          if (journal.receipt) { if (canonical(journal.answer) !== canonical(answer)) throw new Error('worker_batch_response_conflict'); return; }
          const entry = await tx.appendEntry(childId, { kind: WORKER_BATCH_MODEL_KIND, data: { runId: task.input.run, requestId: task.input.requestId,
            taskId: String(runtime.taskId), contractHash: task.input.contractHash, model: [answer.raw] } });
          journal.answer = answer; journal.receipt = { taskId: Number(runtime.taskId), conversationId: Number(childId), entryId: Number(entry.id) };
          // One actual physical response, recorded once; logical outputs never copy this usage.
          (await tx.doc(UsageDoc, childId)).models[JSON.stringify([task.input.model.provider, task.input.model.id])] = answer.usage as never;
          const reservation = (await tx.doc(Reservations)).entries[resultKey(task.input)];
          if (reservation?.taskId === Number(runtime.taskId)) { reservation.physical = answer.physicallySettled ? 'settled' : 'unknown'; reservation.state = answer.physicallySettled ? 'released' : 'running'; }
        });
        if (!answer.physicallySettled) return fail(task.input, runtime, task.state.checkpoint, 'worker_batch_outcome_unknown', context);
        await runtime.commit(() => ({ status: 'running', checkpoint: { ...task.state.checkpoint, phase: 'publish' } }), context);
      } catch (error) {
        await settle(task.input, Number(runtime.taskId), 'worker_batch_outcome_unknown', Number(childId));
        if (runtime.signal.aborted) throw error;
        return fail(task.input, runtime, task.state.checkpoint, 'worker_batch_outcome_unknown', context);
      }
    },
    async publish(task, runtime, context) {
      const journal = await runtime.snapshot(WorkerBatchJournal, task.state.checkpoint.childId as ConversationId, context);
      if (!journal?.answer || !journal.receipt || journal.taskId !== Number(runtime.taskId) || journal.contractHash !== task.input.contractHash) return fail(task.input, runtime, task.state.checkpoint, 'worker_batch_receipt_missing', context);
      if (!journal.answer.physicallySettled || !await active(task.input, runtime, context)) return fail(task.input, runtime, task.state.checkpoint, 'worker_batch_not_active', context);
      let output: JsonObject;
      try { const checked = await ports.validate(task.input, journal.answer); output = await ports.publish(task.input, checked, journal.receipt, runtime.signal); }
      catch { return fail(task.input, runtime, task.state.checkpoint, 'worker_batch_validation_or_publication_failed', context); }
      await runtime.commit(async tx => {
        (await tx.doc(WorkerBatchResults, task.input.parentId as ConversationId)).batches[resultKey(task.input)] = { taskId: Number(runtime.taskId), state: 'completed', receipt: journal.receipt!, output };
        return { status: 'terminal', outcome: { status: 'completed', result: output } };
      }, context);
    },
  }, async abort(task, runtime, context) {
    await settle(task.input, Number(runtime.taskId), 'worker_batch_aborted', task.state.checkpoint.childId);
    await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted', reason: 'worker_batch_aborted' } }), context);
  } });
  const job = defineTask<WorkerBatchJobInput, JobCheckpoint, JsonObject>({ name: 'aimo.worker_batch_job', version: 1,
    initial: input => { if (!input.batches.length || input.batches.length > 128 || input.batches.reduce((n,b)=>n+b.stageIds.length,0)>128) throw new Error('worker_batch_job_bounds'); input.batches.forEach(spec => validateSpec(spec, ports.hashContract)); if (new Set(input.batches.map(b => b.id)).size !== input.batches.length || new Set(input.batches.flatMap(b => b.stageIds)).size !== input.batches.reduce((n,b)=>n+b.stageIds.length,0)) throw new Error('worker_batch_job_identity'); return input.dispatch === 'bounded-overlap' ? { phase: 'overlap', wake: 0, index: 0, children: [], outputsByIndex: {} } : { phase: 'next', index: 0, outputs: [] }; },
    phases: {
      async overlap(task, runtime, context) {
        const checkpoint = task.state.checkpoint;
        if (task.input.dispatch !== 'bounded-overlap') throw new Error('worker_batch_dispatch_invalid');
        if (!await active(task.input, runtime, context)) {
          await ports.failed?.(task.input, 'worker_batch_not_active');
          return runtime.commit(() => ({ status: 'terminal', outcome: { status: 'failed', error: { message: 'worker_batch_not_active' } } }), context);
        }
        let failure: string | undefined, waiting: number[] = [], runningTasks: number[] = [], pending = false, done = false;
        await runtime.commit(async tx => {
          const outputsByIndex = { ...checkpoint.outputsByIndex }, children: OverlapJobCheckpoint['children'] = [];
          // Reconcile every persisted child before admitting anything else. A failed child
          // stops admission; the SDK's failed-owner cascade cancels remaining owned tasks.
          for (const child of checkpoint.children) {
            const record = await tx.task(child.taskId as TaskId<JsonObject>);
            if (!record || record.kind !== 'aimo.worker_batch' || record.owner !== runtime.taskId || record.conversationId !== runtime.conversationId) throw new Error('worker_batch_child_identity');
            if (record.state.status === 'terminal' || record.state.status === 'completing') {
              const outcome = record.state.outcome;
              if (outcome.status !== 'completed') { failure = outcome.status === 'failed' ? outcome.error.message : 'worker_batch_aborted'; return; }
              if (record.state.status === 'terminal') {
                const result = outcome.result;
                if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('worker_batch_result_invalid');
                outputsByIndex[String(child.index)] = result; continue;
              }
            }
            children.push(child);
          }
          const entries = (await tx.doc(Reservations)).entries;
          // This is an in-flight bound, not a new quota. Admission and reservation are
          // atomic with task creation, using the same four limits as ordinary workers.
          const width = Math.min(ports.limits.concurrent, ports.limits.perRun, ports.limits.perPrincipal, ports.limits.perProvider);
          let index = checkpoint.index;
          while (index < task.input.batches.length && children.length < width) {
            const spec = task.input.batches[index]!;
            const key = keyOf(Number(runtime.taskId), spec.id);
            if (entries[key]) throw new Error('worker_batch_pending_identity');
            const next: Reservation = { supervisorId: Number(runtime.taskId), packageId: spec.id, taskId: 0, run: task.input.run,
              principal: task.input.identity.principalId, provider: task.input.model.provider, state: 'queued', physical: 'prepared', createdAt: runtime.now() };
            if (runningSlot(Object.values(entries), next, ports.limits)) { next.state = 'running'; next.startedAt = runtime.now(); }
            else if (!queuedSlot(Object.values(entries), next, ports.limits)) break;
            const id = await tx.createTask(batch, { ...spec, identity: task.input.identity, run: task.input.run, requestId: task.input.requestId, stopRevision: task.input.stopRevision,
              deadline: task.input.deadline, model: task.input.model, parentId: Number(runtime.conversationId), supervisorId: Number(runtime.taskId), package: { id: spec.id, purpose: spec.purpose, scope: [], inputRefs: [] } }, { ownership: { kind: 'task', taskId: runtime.taskId } });
            entries[key] = { ...next, taskId: Number(id) };
            children.push({ index, taskId: Number(id) }); index++;
          }
          waiting = children.map(child => child.taskId);
          pending = index < task.input.batches.length && children.length < width;
          runningTasks = Object.values(entries).filter(entry => entry.state === 'running' && entry.physical !== 'unknown').map(entry => entry.taskId);
          done = index === task.input.batches.length && !children.length;
          if (done) return { status: 'running', checkpoint: { phase: 'complete', index, outputs: task.input.batches.map((_, i) => outputsByIndex[String(i)]!) } };
          const next = { phase: 'overlap' as const, wake: (checkpoint.wake ?? 0) + 1, index, children, outputsByIndex };
          return ports.waitForCapacity ? { status: 'running', checkpoint: next } : { status: 'sleeping', until: runtime.now() + 100, checkpoint: next };
        }, context);
        if (failure) {
          await ports.failed?.(task.input, failure);
          return runtime.commit(() => ({ status: 'terminal', outcome: { status: 'failed', error: { message: failure! } } }), context);
        }
        if (done) return;
        // The checkpoint above is the durable authority. These waits only provide a
        // wake-up hint; recovery always rescans its children and reservations first.
        if (ports.waitForCapacity) {
          // The existing host hint scopes and cancels every losing task wait. With
          // a full window, wait for a child rather than repeatedly polling storage.
          await ports.waitForCapacity({ taskIds: pending ? runningTasks : waiting,
            timeoutMs: pending || !waiting.length ? 100 : Math.max(1, task.input.deadline - Date.now()), signal: runtime.signal });
        }
        // Without a host hint, the transaction above commits its latest checkpoint
        // and durable timer together so recovery never replays an older window.
      },
      async next(task, runtime, context) {
        if (await ports.completed?.(task.input)) return runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: { batches: task.state.checkpoint.outputs, recoveredDelivery: true } } }), context);
        if (!await active(task.input, runtime, context)) {
          await ports.failed?.(task.input, 'worker_batch_not_active');
          return runtime.commit(() => ({ status: 'terminal', outcome: { status: 'failed', error: { message: 'worker_batch_not_active' } } }), context);
        }
        const spec = task.input.batches[task.state.checkpoint.index];
        if (!spec) return runtime.commit(() => ({ status: 'running', checkpoint: { ...task.state.checkpoint, phase: 'complete' } }), context);
        await runtime.commit(async tx => {
          const id = await tx.createTask(batch, { ...spec, identity: task.input.identity, run: task.input.run, requestId: task.input.requestId, stopRevision: task.input.stopRevision,
            deadline: task.input.deadline, model: task.input.model, parentId: Number(runtime.conversationId), supervisorId: Number(runtime.taskId), package: { id: spec.id, purpose: spec.purpose, scope: [], inputRefs: [] } }, { ownership: { kind: 'task', taskId: runtime.taskId } });
          return { status: 'waiting', checkpoint: { ...task.state.checkpoint, phase: 'join', childId: Number(id) }, on: [id], policy: 'allSettled' };
        }, context);
      },
      async join(task, runtime, context) {
        const [outcome] = await runtime.outcomes([task.state.checkpoint.childId as TaskId<JsonObject>], context);
        if (outcome?.status !== 'completed') {
          const reason = outcome?.status === 'failed' ? outcome.error.message : 'worker_batch_aborted'; await ports.failed?.(task.input, reason);
          return runtime.commit(() => ({ status: 'terminal', outcome: { status: 'failed', error: { message: reason } } }), context);
        }
        await runtime.commit(() => ({ status: 'running', checkpoint: { phase: 'next', index: task.state.checkpoint.index + 1, outputs: [...task.state.checkpoint.outputs, outcome.result] } }), context);
      },
      async complete(task, runtime, context) {
        if (await ports.completed?.(task.input)) return runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: { batches: task.state.checkpoint.outputs, recoveredDelivery: true } } }), context);
        if (!await active(task.input, runtime, context)) { await ports.failed?.(task.input, 'worker_batch_not_active'); return runtime.commit(() => ({ status: 'terminal', outcome: { status: 'failed', error: { message: 'worker_batch_not_active' } } }), context); }
        await ports.complete(task.input, task.state.checkpoint.outputs, { taskId: String(runtime.taskId), commit: runtime.commit.bind(runtime) }, runtime.signal);
        await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: { batches: task.state.checkpoint.outputs } } }), context);
      },
    }, async abort(task, runtime, context) { await ports.failed?.(task.input, 'worker_batch_aborted'); await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted', reason: 'worker_batch_aborted' } }), context); },
  });
  return { batch, job };
}
