// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { modelKey, OrchestrationError, resolveWorkerModel } from '@aimo/agent-orchestrator';
import type { ModelChoice, ModelRef, TaskRecord, WorkerModelPolicy } from '@aimo/agent-orchestrator';
import { Store } from '../store.js';
import { prefixValues } from './policy-projection.js';
import { workerTierPreset } from './config.js';
import type { GateOutcome } from './decision-gates.js';

/**
 * Work package identity.
 *
 * A work package is the unit the parent hands to one worker model: a new independent package gets a fresh id and
 * one routing decision; follow-ups, retries and steps depending on exactly one earlier package continue that
 * package (same id, same model). Every worker task, host execution, candidate and message carries the
 * `workPackageId` and `stepId` it was produced for; evidence is attributed by these identities only.
 *
 * The parent's own work is the package whose id equals the run id.
 */
export type Tier = 'fast' | 'strong';
export const parentPackage = (runId: string): string => runId;
export interface WorkPackage {
  runId: string; workPackageId: string; stepId?: string;
  /** The parent named `stepId` itself (the step is bound to this package); otherwise it is the dispatching parent step. */
  explicitStep?: boolean;
  model: ModelRef; tier: Tier;
  /** How `model` was chosen: an operator lock, a single-model user set, the routing gate (or its fallback), the parent's explicit choice, or lineage. */
  routedBy: 'operator_lock' | 'user_single' | 'gate' | 'gate_fallback' | 'parent' | 'inherited' | 'merge';
  resolution: ModelResolution['source'];
  routing?: GateOutcome<Tier>;
  /** Packages this one depends on (merge) or continues (single dependency). Persisted, never re-derived. */
  lineage: string[];
  taskIds: string[];
  createdAt: string;
  reroutes: { at: string; from: ModelRef; to: ModelRef; reason: string; routing?: GateOutcome<Tier> }[];
  /** Recoveries the `worker_stop` gate started for this package (`resume` or `retry_fresh`); at most one per package. */
  stopRecoveries?: { at: string; stoppedTaskId: string; taskId: string; option: 'resume' | 'retry_fresh' }[];
}
export interface TaskPackageLink { runId: string; taskId: string; workPackageId: string; stepId?: string; }

export const packageKey = (runId: string, workPackageId: string): string => runId + ':' + workPackageId;
export function getPackage(store: Store, runId: string, workPackageId: string): WorkPackage | undefined { return store.get<WorkPackage>('work_package', packageKey(runId, workPackageId)); }
export function runPackages(store: Store, runId: string): WorkPackage[] { return prefixValues<WorkPackage>(store, 'work_package', runId + ':').filter(value => value.runId === runId); }
export function taskPackage(store: Store, taskId: string): TaskPackageLink | undefined { return store.get<TaskPackageLink>('worker_task_package', taskId); }
/** Call inside the transaction that also writes the task. */
export function linkTask(store: Store, pkg: WorkPackage, task: TaskRecord): void {
  if (!pkg.taskIds.includes(task.id)) pkg.taskIds.push(task.id);
  store.put('work_package', packageKey(pkg.runId, pkg.workPackageId), pkg);
  store.put('worker_task_package', task.id, { runId: pkg.runId, taskId: task.id, workPackageId: pkg.workPackageId, ...(pkg.stepId ? { stepId: pkg.stepId } : {}) } satisfies TaskPackageLink);
}

/** Cumulative cached input ÷ total input for observation only; `null` (shown as unavailable) when no input was reported. */
export function cacheHitRatio(tasks: readonly Pick<TaskRecord, 'usage'>[]): number | null {
  let cached = 0, total = 0;
  for (const task of tasks) { cached += task.usage.cacheRead; total += task.usage.input + task.usage.cacheRead + task.usage.cacheWrite; }
  return total > 0 ? Math.round(cached / total * 10000) / 10000 : null;
}

export interface ModelResolution { model: ModelRef; source: 'operator_lock' | 'user_single' | 'tier' | 'tier_default' | 'tier_first' }
function resolveChoice(service: WorkerModelPolicy, choice: ModelChoice | undefined): ModelRef | undefined {
  if (choice === undefined) return undefined;
  try { return resolveWorkerModel({ ...service, lockedModel: undefined }, choice).model; }
  catch (error) { if (error instanceof OrchestrationError) return undefined; throw error; }
}
/** Whether routing can matter at all: an operator lock or a one-model effective set decides without the gate. */
export function fixedModel(service: WorkerModelPolicy, effective: WorkerModelPolicy): ModelResolution | undefined {
  const lock = resolveChoice(service, service.lockedModel);
  if (service.lockedModel !== undefined) {
    if (!lock) throw new OrchestrationError('worker_model_unavailable');
    return { model: lock, source: 'operator_lock' };
  }
  // A legacy per-run lock narrows the set to one model exactly like a one-model allowed set.
  const userLock = resolveChoice(service, effective.lockedModel);
  if (userLock) return { model: userLock, source: 'user_single' };
  if (effective.allowed.length === 1) return { model: { ...effective.allowed[0]! }, source: 'user_single' };
  return undefined;
}
/**
 * Precedence: operator lock > user set narrowed to one model > service tier mapping.
 *
 * The tier mapping reads the service presets `fast` and `strong` (configuration already allows named presets);
 * without them the fast tier is the service fast model and the strong tier the service default. A mapped model
 * outside the effective set is replaced by the service default within the set, else by the set's first model.
 */
export function resolveTierModel(service: WorkerModelPolicy, effective: WorkerModelPolicy, tier: Tier): ModelResolution {
  const fixed = fixedModel(service, effective); if (fixed) return fixed;
  const serviceDefault = resolveChoice(service, service.fastModel ?? service.serviceFastModel);
  const mapped = resolveChoice(service, workerTierPreset(service, tier)?.model) ?? serviceDefault;
  const within = (model: ModelRef | undefined) => !!model && effective.allowed.some(allowed => modelKey(allowed) === modelKey(model));
  if (within(mapped)) return { model: mapped!, source: 'tier' };
  if (within(serviceDefault)) return { model: serviceDefault!, source: 'tier_default' };
  const first = effective.allowed[0];
  if (!first) throw new OrchestrationError('worker_model_selection_empty');
  return { model: { ...first }, source: 'tier_first' };
}
/**
 * The model of an explicit parent preset. The user's selection only narrows the set, so a configured preset whose
 * model lies outside the effective set falls back exactly like a tier mapping (service default within the set, else
 * the set's first model) instead of failing the whole delegate call. `undefined` for a name that is no configured
 * preset (the orchestrator keeps its previous default resolution for it).
 */
export function resolvePresetModel(service: WorkerModelPolicy, effective: WorkerModelPolicy, name: string): ModelResolution | undefined {
  if (!Object.hasOwn(service.presets ?? {}, name)) return undefined;
  const within = (model: ModelRef | undefined) => !!model && effective.allowed.some(allowed => modelKey(allowed) === modelKey(model));
  const mapped = resolveChoice(service, service.presets![name]!.model);
  if (within(mapped)) return { model: mapped!, source: 'tier' };
  const serviceDefault = resolveChoice(service, service.fastModel ?? service.serviceFastModel);
  if (within(serviceDefault)) return { model: serviceDefault!, source: 'tier_default' };
  const first = effective.allowed[0];
  if (!first) throw new OrchestrationError('worker_model_selection_empty');
  return { model: { ...first }, source: 'tier_first' };
}
/** The configured presets whose model the effective (user-narrowed) set allows; the delegate hint lists only these. */
export function allowedPresets(service: WorkerModelPolicy, effective: WorkerModelPolicy): NonNullable<WorkerModelPolicy['presets']> {
  return Object.fromEntries(Object.entries(service.presets ?? {}).filter(([, preset]) => {
    const model = resolveChoice(service, preset.model);
    return !!model && effective.allowed.some(allowed => modelKey(allowed) === modelKey(model));
  }));
}
/** A merge step is strong when any dependency ran strong, fast otherwise. */
export function mergedTier(dependencies: readonly WorkPackage[]): Tier { return dependencies.some(pkg => pkg.tier === 'strong') ? 'strong' : 'fast'; }
