// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { TaskRecord } from '@aimo/agent-orchestrator';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { assertContract } from '@aimo/contracts';
import type { ExecutionResult, InputBinding, OperationOrCode } from '@aimo/contracts';
import { CloudError, Store, fail, now } from '../store.js';
import { modelToolSchema } from '../tool-schema.js';
import { parentPackage, taskPackage } from './work-packages.js';
import { admitWorkerExecution, markReceiptsDelivered, syncPackageReceipts } from './execution-receipts.js';

/**
 * Host access for a worker, implemented by the session service.
 *
 * A worker gets the parent's capabilities (read the scene, generate and execute code, capture previews) except
 * that it cannot delegate, change the working set, change plan completion or finish the run — none of those tools
 * exist here. Writes go through the same `execute` path as the parent's, so the working-set role check refuses a
 * write to a document that is not granted `edit`/`output` before anything is dispatched, and the host queue
 * serializes writes per host process.
 */
export interface WorkerHostPort {
  /** Working-set targets with server-issued targetRefs, or one target's catalog when `targetRef` is given. */
  targets(runId: string, targetRef?: string, operationNames?: string[]): Promise<unknown>;
  execute(runId: string, toolCallId: string, call: OperationOrCode, bindings: InputBinding[], targetRef: string, repairsExecutionId?: string, signal?: AbortSignal): Promise<ExecutionResult>;
  /** Record the explicit package/step identity of a call before it starts. */
  attribute(runId: string, key: string, stepId: string | undefined, workPackageId: string, host: boolean): void;
}
/** Execution tool-call ids of worker calls; the prefix is how an execution is traced back to its task. */
export const workerCallId = (taskId: string, callId: string): string => 'w:' + taskId + ':' + callId;
export const isWorkerCall = (toolCallId: string, taskId?: string): boolean => toolCallId.startsWith(taskId ? 'w:' + taskId + ':' : 'w:');

/** Consecutive generation-conflict / busy rejections of one task on one target. Reset by any other outcome. */
interface ConflictCounter { taskId: string; targetRef: string; consecutive: number; codes: string[]; reported?: boolean }
export interface WorkerConflictReport { runId: string; taskId: string; workPackageId: string; stepId?: string; targetRef: string; codes: string[]; reportedAt: string }
export const MAX_CONFLICT_RETRIES = 3;
const conflictCodes = new Set(['TargetGenerationMismatch', 'TargetAiMoGHBusy', 'TargetChanged', 'RouterBusy', 'target_generation_conflict', 'target_stale']);
function conflictOf(outcome: { error?: unknown; result?: ExecutionResult }): string | undefined {
  if (outcome.error instanceof CloudError) return conflictCodes.has(outcome.error.error.code) || outcome.error.error.category === 'busy' ? outcome.error.error.code : undefined;
  const result = outcome.result;
  if (!result || result.snapshot.outcome === 'succeeded') return undefined;
  const code = result.report?.code ?? result.snapshot.error?.code;
  return code && conflictCodes.has(code) || result.snapshot.error?.category === 'busy' ? code ?? 'busy' : undefined;
}
export function workerConflictReports(store: Store, taskId: string): WorkerConflictReport[] {
  return store.get<WorkerConflictReport[]>('worker_conflict_report', taskId) ?? [];
}

export function workerHostTools(store: Store, port: WorkerHostPort, task: TaskRecord): ToolDefinition[] {
  const runId = task.scope.runId;
  const identity = () => {
    const link = taskPackage(store, task.id);
    return { workPackageId: link?.workPackageId ?? parentPackage(runId), stepId: link?.stepId ?? task.input.stepId };
  };
  const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], details: {} });
  const targets: ToolDefinition = {
    name: 'aimo_host_targets', label: 'Host targets',
    description: 'List the confirmed working-set targets with their targetRef, role and whether you may write to them; with targetRef, read that target\'s current generation, code lanes and operation catalog (operationNames adds full parameter schemas). Read again after a generation conflict or busy rejection before retrying.',
    parameters: { type: 'object', properties: { targetRef: { type: 'string', minLength: 1, maxLength: 128 }, operationNames: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 128 }, maxItems: 16 } }, additionalProperties: false } as never,
    execute: async (_id, raw) => {
      const args = raw as { targetRef?: string; operationNames?: string[] };
      return text(await port.targets(runId, args.targetRef, args.operationNames));
    },
  };
  const execute: ToolDefinition = {
    name: 'aimo_host_execute', label: 'Execute on host',
    description: 'Execute an operation, code (lane + codeArtifactRef of your saved candidate), sequence or compose call on a working-set targetRef. Writes are allowed only on targets whose role grants editing; anything else is refused before dispatch. Code, unregistered operations and unknown mutability count as writes. Each successful write is its own undo checkpoint and is attributed to your work package and step. On a generation conflict or busy target: re-read with aimo_host_targets and retry, at most ' + MAX_CONFLICT_RETRIES + ' consecutive times; after the third the conflict is reported to the parent and you must stop writing and finish with a result that describes it. Use repairsExecutionId only to correct your own failed execution.',
    parameters: { type: 'object', properties: {
      targetRef: { type: 'string', minLength: 1, maxLength: 128 },
      operationOrCode: modelToolSchema('OperationOrCode'),
      inputBindings: { type: 'array', items: modelToolSchema('InputBinding'), maxItems: 64 },
      repairsExecutionId: modelToolSchema('ProtocolId'),
    }, required: ['targetRef', 'operationOrCode', 'inputBindings'], additionalProperties: false } as never,
    execute: async (callId, raw, signal) => {
      const args = raw as { targetRef: string; operationOrCode: unknown; inputBindings: unknown[]; repairsExecutionId?: string };
      const counterKey = task.id + ':' + args.targetRef;
      const counter = store.get<ConflictCounter>('worker_write_conflict', counterKey) ?? { taskId: task.id, targetRef: args.targetRef, consecutive: 0, codes: [] };
      if (counter.reported) fail(409, 'worker_conflict_reported', 'conflict', 'This target rejected ' + MAX_CONFLICT_RETRIES + ' consecutive writes and the conflict was reported to the parent. Stop writing and finish with a result describing it.');
      const call = assertContract<OperationOrCode>('OperationOrCode', args.operationOrCode);
      const bindings = args.inputBindings.map(value => assertContract<InputBinding>('InputBinding', value));
      const toolCallId = workerCallId(task.id, callId), { workPackageId, stepId } = identity();
      port.attribute(runId, 'tool:' + toolCallId, stepId, workPackageId, true);
      // The execution's task and package are recorded before it is submitted, so its receipt survives this worker.
      admitWorkerExecution(store, { runId, toolCallId, taskId: task.id, workPackageId, ...(stepId ? { stepId } : {}) });
      let result: ExecutionResult | undefined, error: unknown;
      try { result = await port.execute(runId, toolCallId, call, bindings, args.targetRef, args.repairsExecutionId, signal); }
      catch (caught) { error = caught; }
      // The tool result puts this execution's current state in the transcript: a resume later appends only newer facts.
      try { markReceiptsDelivered(store, task.id, syncPackageReceipts(store, runId, workPackageId, [task.id]).filter(receipt => receipt.toolCallId === toolCallId).map(receipt => receipt.receiptId)); }
      catch { /* Receipts are derived again on every read. */ }
      const code = conflictOf({ error, result });
      store.transaction(() => {
        if (!code) { if (counter.consecutive) store.delete('worker_write_conflict', counterKey); return; }
        counter.consecutive++; counter.codes = [...counter.codes, code].slice(-MAX_CONFLICT_RETRIES);
        if (counter.consecutive >= MAX_CONFLICT_RETRIES) {
          counter.reported = true;
          store.put('worker_conflict_report', task.id, [...workerConflictReports(store, task.id), { runId, taskId: task.id, workPackageId, ...(stepId ? { stepId } : {}), targetRef: args.targetRef, codes: counter.codes, reportedAt: now() } satisfies WorkerConflictReport]);
        }
        store.put('worker_write_conflict', counterKey, counter);
      });
      const retry = code ? { conflict: { code, consecutive: counter.consecutive, limit: MAX_CONFLICT_RETRIES, next: counter.reported ? 'reported_to_parent_stop_writing' : 'reread_with_aimo_host_targets_then_retry' } } : {};
      if (error) {
        if (!code) throw error;
        const detail = error instanceof CloudError ? error.error : { code };
        return { ...text({ error: detail, ...retry }), isError: true, details: { aimoErrorCode: detail.code } } as never;
      }
      return text({ ...result, ...retry });
    },
  };
  return [targets, execute];
}
