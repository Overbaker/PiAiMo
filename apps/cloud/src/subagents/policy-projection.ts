// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { resolveWorkerModel, OrchestrationError, terminal } from '@aimo/agent-orchestrator';
import type { ModelRef, TaskRecord, WorkerCapacity, WorkerModelPolicy } from '@aimo/agent-orchestrator';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { WorkerModelCatalog } from '@aimo/contracts';
import { digest, fail, Store } from '../store.js';
import { isGenerationTool } from '../workflow-metrics.js';

/**
 * Worker task indexes.
 *
 * `worker_task` is keyed by task id alone, so "the tasks of this run" meant parsing every record this
 * service ever wrote — a cost that grows with service history on paths a parent walks once per tool
 * call. `worker_task_run` (`runId:taskId` -> taskId) and `worker_task_live` (`taskId` -> taskId, for
 * non-terminal records only) answer those two questions in O(run) and O(in-flight) instead.
 *
 * Both are pure derivations of `worker_task` and carry no information of their own, which is what
 * makes them safe in both directions: a binary that does not know them sees two unread buckets and an
 * unchanged `worker_task`, so a rollback still reads the database; and a database written by such a
 * binary is repaired by the unconditional rebuild the bridge runs at construction, so an old store
 * needs no migration script.
 *
 * They live in this module rather than in bridge.ts because bridge.ts imports this one, and the
 * reverse import would be a cycle. `workerPolicyDiagnostics` below is itself one of the readers.
 */
export const WORKER_TASK_RUN = 'worker_task_run';
export const WORKER_TASK_LIVE = 'worker_task_live';
/** Rows whose key starts with `prefix`, the `id>=? AND id<?` range already used for `worker_candidate_call`. */
export function prefixValues<T>(store: Store, bucket: string, prefix: string): T[] {
  const rows = store.db.prepare('SELECT data FROM records WHERE bucket=? AND id>=? AND id<? ORDER BY rowid')
    .all(bucket, prefix, prefix + '￿') as { data: string }[];
  return rows.map(row => JSON.parse(row.data) as T);
}
/** The worker tasks of one run, in the order they were first written, read through the index. */
export function runWorkerTasks(store: Store, runId: string): TaskRecord[] {
  return prefixValues<string>(store, WORKER_TASK_RUN, runId + ':')
    .map(taskId => store.get<TaskRecord>('worker_task', taskId))
    .filter((task): task is TaskRecord => !!task && task.scope.runId === runId);
}
/** Keep both indexes in step with one record. Callers run this inside the same transaction as the record's own write. */
export function indexWorkerTask(store: Store, task: TaskRecord): void {
  store.put(WORKER_TASK_RUN, task.scope.runId + ':' + task.id, task.id);
  if (terminal(task.state)) store.delete(WORKER_TASK_LIVE, task.id);
  else store.put(WORKER_TASK_LIVE, task.id, task.id);
}
/**
 * Rebuild both indexes from the records themselves.
 *
 * Stale rows are dropped rather than merged: a missing live entry would understate the global queue
 * and silently widen a cross-run limit, so neither index may inherit anything it cannot re-derive.
 */
export function rebuildWorkerTaskIndexes(store: Store, tasks: TaskRecord[]): void {
  store.transaction(() => {
    for (const bucket of [WORKER_TASK_RUN, WORKER_TASK_LIVE]) store.db.prepare('DELETE FROM records WHERE bucket=?').run(bucket);
    for (const task of tasks) indexWorkerTask(store, task);
  });
}

/** Catalog and parent guidance use the same resolver as dispatch, including locks and aliases. */
export function workerModelCatalog(policy?: WorkerModelPolicy): WorkerModelCatalog {
  if (!policy) return { enabled: false, models: [] };
  try { return { enabled: true, models: policy.allowed, defaultModel: resolveWorkerModel(policy).model }; }
  catch (error) {
    // Explicit per-task model choice remains valid when no default was configured.
    if (error instanceof OrchestrationError && error.code === 'fast_model_not_configured') return { enabled: true, models: policy.allowed };
    throw error;
  }
}
export interface WorkerPolicySnapshot {
  observedAt: string;
  enabled: boolean;
  policyRevision?: string;
  policyDigest?: string;
  models: ModelRef[];
  defaultModel?: WorkerModelCatalog['defaultModel'];
  requestedDefault?: WorkerModelPolicy['fastModel'];
  lockedModel?: WorkerModelPolicy['lockedModel'];
  toolExposure: { state: 'observed' | 'unknown'; scope?: 'bridge_returned' | 'pi_registered'; names?: string[] };
  availability: { scope: 'offline_catalog_and_configured_auth' | 'not_checked'; network: 'unknown'; models: { model: ModelRef; catalog: 'present' | 'absent' | 'unknown'; configuredAuth: 'present' | 'absent' | 'unknown' }[] };
}
interface PolicyHistory { snapshots: WorkerPolicySnapshot[]; dropped: number; }
export function recordWorkerPolicySnapshot(store: Store, runId: string, policy?: WorkerModelPolicy, observation: { runtime?: ModelRuntime; toolNames?: string[]; exposureScope?: 'bridge_returned' | 'pi_registered' } = {}): WorkerPolicySnapshot {
  const catalog = workerModelCatalog(policy);
  const snapshot: WorkerPolicySnapshot = {
    observedAt: new Date().toISOString(), ...catalog,
    ...(policy ? { policyRevision: policy.revision, policyDigest: digest(policy) } : {}),
    ...(catalog.defaultModel && policy ? { requestedDefault: resolveWorkerModel(policy).requested } : {}),
    ...(policy?.lockedModel ? { lockedModel: policy.lockedModel } : {}),
    toolExposure: observation.toolNames ? { state: 'observed', scope: observation.exposureScope ?? 'bridge_returned', names: observation.toolNames.filter(name => ['aimo_delegate', 'aimo_subagent_results', 'aimo_subagent_control'].includes(name)).sort() } : { state: 'unknown' },
    availability: {
      scope: observation.runtime ? 'offline_catalog_and_configured_auth' : 'not_checked', network: 'unknown',
      models: catalog.models.map(model => ({ model, catalog: observation.runtime ? observation.runtime.getModel(model.provider, model.id) ? 'present' : 'absent' : 'unknown', configuredAuth: observation.runtime ? observation.runtime.hasConfiguredAuth(model.provider) ? 'present' : 'absent' : 'unknown' })),
    },
  };
  const history = store.get<PolicyHistory>('worker_policy_snapshot', runId) ?? { snapshots: [], dropped: 0 };
  history.snapshots.push(snapshot);
  if (history.snapshots.length > 16) { history.snapshots.shift(); history.dropped++; }
  store.put('worker_policy_snapshot', runId, history);
  return snapshot;
}
export interface ParentOrchestrationDecision { mode: 'direct' | 'fallback' | 'integrate'; reason: string; workerTaskIds?: string[]; }
/**
 * The reason recorded for a generation the parent did itself while a worker was available for it.
 * It is written by this projection, never by the parent, and is the only reason string with this shape —
 * `unexplainedDirectGenerations` counts exactly these.
 */
export const UNEXPLAINED = '(unexplained)';
export interface OrchestrationDecision {
  runId: string; toolCallId: string; toolName: string; observedAt: string;
  mode: ParentOrchestrationDecision['mode'] | 'delegate' | 'unknown'; reason?: string; workerTaskIds?: string[];
  /** Present only on a derived `direct`/`(unexplained)`: what made delegation possible at that moment. */
  capacity?: WorkerCapacity & { modelsAllowed: number };
  /** This receipt records the scheduling choice, not success of the associated tool. */
  stage: 'dispatch';
}
/**
 * Record what the parent chose for one tool call.
 *
 * A generation the parent performed itself with no reason at all used to land as `unknown`, which
 * conflates two very different situations: nobody could have taken the work (no policy, no admission,
 * no budget) versus a worker was sitting there available. Only the second is a finding. When the parent
 * gives no reason for a generation-scale call, this asks `observeCapacity` whether delegation was
 * actually possible at that moment, and records `direct` + `(unexplained)` with the snapshot that says
 * so. With no capacity it stays `unknown` and is not counted against the parent.
 */
export function recordOrchestrationDecision(store: Store, runId: string, toolCallId: string, toolName: string, decision?: ParentOrchestrationDecision | { mode: 'delegate'; reason: string; workerTaskIds: string[] }, observeCapacity?: () => (WorkerCapacity & { modelsAllowed: number }) | undefined): void {
  const taskIds = decision?.workerTaskIds;
  if (decision && (!decision.reason.trim() || decision.reason.length > 1000 || (taskIds?.length ?? 0) > 16)) fail(400, 'orchestration_decision_invalid', 'validation', 'Use a concise reason and at most 16 worker task references.');
  const key = runId + ':' + toolCallId;
  const prior = store.get<OrchestrationDecision>('worker_orchestration_decision', key);
  if (prior) {
    // A replay must not look at capacity again: the second look would legitimately differ from the first
    // and turn a faithful replay into a conflict. Compare only what the caller itself asserted, and let a
    // replay that asserts nothing pass — it cannot contradict anything.
    if (!decision) return;
    const { observedAt: _observedAt, capacity: _capacity, ...priorValue } = prior;
    const asserted = { runId, toolCallId, toolName, mode: decision.mode, reason: decision.reason, ...(taskIds ? { workerTaskIds: taskIds } : {}), stage: 'dispatch' as const };
    if (digest(priorValue) !== digest(asserted)) fail(409, 'orchestration_decision_replay_conflict', 'conflict', 'This tool call already recorded a different orchestration decision.');
    return;
  }
  // Only ask about capacity for the case it can explain; every other call pays nothing.
  const capacity = !decision && isGenerationTool(toolName) ? observeCapacity?.() : undefined;
  const available = capacity?.admits === true && capacity.modelsAllowed > 0;
  const value: Omit<OrchestrationDecision, 'observedAt'> = {
    runId, toolCallId, toolName,
    mode: decision?.mode ?? (available ? 'direct' : 'unknown'),
    ...(decision ? { reason: decision.reason, ...(taskIds ? { workerTaskIds: taskIds } : {}) } : available ? { reason: UNEXPLAINED, capacity } : {}),
    stage: 'dispatch' as const,
  };
  for (const taskId of taskIds ?? []) {
    const task = store.get<TaskRecord>('worker_task', taskId);
    if (!task || task.scope.runId !== runId) fail(403, 'worker_scope_invalid', 'auth', 'Worker task is outside this run.');
    if (decision?.mode === 'fallback' && !terminal(task.state)) fail(409, 'worker_still_active', 'conflict', 'Do not repeat work assigned to an active worker; wait for its result or cancel it before fallback.');
    if (decision?.mode === 'integrate' && (task.state !== 'succeeded' || task.acceptance !== 'accepted')) fail(409, 'worker_candidate_not_accepted', 'conflict', 'Review and accept the candidate before integrating it.');
  }
  store.put('worker_orchestration_decision', key, { ...value, observedAt: new Date().toISOString() } satisfies OrchestrationDecision);
}
export function workerPolicyDiagnostics(store: Store, runId: string) {
  const history = store.get<PolicyHistory>('worker_policy_snapshot', runId);
  // Both reads are keyed by this run: decisions by their `runId:toolCallId` key, tasks through the index.
  const decisions = prefixValues<OrchestrationDecision>(store, 'worker_orchestration_decision', runId + ':').filter(value => value.runId === runId);
  const tasks = runWorkerTasks(store, runId);
  return {
    policy: history ? { state: 'observed' as const, ...history } : { state: 'unknown' as const, reason: 'historical_snapshot_missing' },
    decisions: decisions.slice(-256), decisionsDropped: Math.max(0, decisions.length - 256),
    requestEvidenceDropped: Math.max(0, tasks.length - 256),
    requestEvidence: tasks.slice(-256).map(task => ({ taskId: task.id, scope: 'worker_request' as const, requestedModel: task.requestedModel, resolvedModel: task.resolvedModel, observedModel: task.observedModel ?? null, modelVerification: task.modelVerification, modelRequestStartedAt: task.modelRequestStartedAt ?? null, finishedAt: task.finishedAt ?? null, state: task.state, failureCode: task.failureCode ?? null })),
  };
}
