// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@aimo/contracts';
import type { DesignFileLocation, DesignFileVersion, Run } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { ExecutionRecord } from '../records.js';
import { CloudError, fail } from '../store.js';
import { recordKey } from './inputs.js';
import { instanceExecutions, nodeTaskState, unresolvedExecution } from './node-evidence.js';
import type { NodeOutputRecord } from './node-cache.js';
import type { ProjectResource } from './model.js';
import type { WorkflowExecutionRecord, WorkflowRuns } from './runs.js';

/** Internal read models; canonical DTOs are pending the protocol owner (see report). */
export interface WorkflowRecoveryView {
  workflowRunId: string; runPhase: Run['phase']; runRevision: number;
  binding: { state: 'current' | 'rebind_required'; code?: string; bindingId: string; rebindings: number };
  nodes: Array<{ instancePath: string[]; planning: 'deterministic' | 'adaptive'; state: 'succeeded' | 'pending' | 'reconciliation_required' | 'failed'; executionIds: string[]; outputsRecorded: boolean }>;
  unresolvedExecutionIds: string[];
  nextActions: Array<'reconcile' | 'rebind' | 'resume' | 'rerun'>;
}
export interface AvailabilityState { archived: boolean; viewable: boolean; runnable: boolean; reasons: string[] }
export interface WorkflowAvailabilityView extends AvailabilityState { workflowRunId: string; nodes: Array<AvailabilityState & { instancePath: string[] }> }
export interface WorkflowPortValuesView {
  workflowRunId: string;
  nodes: Array<{ instancePath: string[]; executionId: string; cacheKey: string; contentBaseline: string | null; outputs: NodeOutputRecord['outputs'] }>;
  publicOutputs: Array<{ portId: string; instancePath: string[]; valueHash: string } | { portId: string; instancePath: string[]; missing: true }>;
  invalidations: NonNullable<NonNullable<WorkflowExecutionRecord['rerun']>['invalidations']>;
}

const code = (error: unknown): string | undefined => error instanceof CloudError ? error.error.code : undefined;

/** Recovery facts from the existing ledger; it never resumes, replays or reconciles anything by itself. */
export function readRecovery(runtime: WorkflowRuns, actor: Actor, runId: string): WorkflowRecoveryView {
  const { service } = runtime, run = service.getRun(actor, runId).run;
  const record = service.store.require<WorkflowExecutionRecord>('design_workflow_run', runId), active = runtime.activeBinding(runId);
  let binding: WorkflowRecoveryView['binding'] = { state: 'current', bindingId: active.bindingId, rebindings: record.rebindings?.length ?? 0 };
  try { runtime.bindings.assertCurrent(actor, active); }
  catch (error) {
    const reason = code(error);
    if (!reason || !['working_set_stale', 'workflow_binding_stale', 'workflow_connection_changed'].includes(reason)) throw error;
    binding = { ...binding, state: 'rebind_required', code: reason };
  }
  const all = service.store.all<ExecutionRecord>('execution'), unresolved: string[] = [];
  const nodes = record.instances.map((instance, index) => {
    const executions = instanceExecutions(service.store, runId, index, all);
    const pending = executions.filter(unresolvedExecution).map(value => value.submit.executionId);
    unresolved.push(...pending);
    const task = nodeTaskState(service.store, runId, index);
    const done = task ? task.state === 'completed' : instance.planning === 'adaptive' ? !!service.store.get('design_workflow_node_result', recordKey(runId, index)) : executions.some(value => value.result?.snapshot.outcome === 'succeeded' && value.result.snapshot.resultCompleteness === 'complete');
    const state: WorkflowRecoveryView['nodes'][number]['state'] = pending.length ? 'reconciliation_required' : done ? 'succeeded' : task && ['failed', 'aborted'].includes(task.state) ? 'failed' : executions.some(value => value.result && value.result.snapshot.outcome !== 'succeeded') ? 'failed' : 'pending';
    return { instancePath: structuredClone(instance.instancePath), planning: instance.planning ?? 'deterministic', state, executionIds: executions.map(value => value.submit.executionId), outputsRecorded: !!service.store.get('design_workflow_node_outputs', recordKey(runId, canonicalJson(instance.instancePath))) };
  });
  const nextActions: WorkflowRecoveryView['nextActions'] = [];
  const stopped = ['interrupted', 'recovery_required'].includes(run.phase);
  if (unresolved.length) nextActions.push('reconcile');
  else if (binding.state === 'rebind_required' && run.phase !== 'terminal') nextActions.push('rebind');
  if (run.phase === 'terminal' && nodes.some(node => node.state !== 'succeeded')) nextActions.push('rerun');
  return { workflowRunId: runId, runPhase: run.phase, runRevision: run.revision, binding, nodes, unresolvedExecutionIds: unresolved, nextActions };
}

/** Archived sources, viewable history and runnable definition are separate answers; history never implies rerun. */
export function readAvailability(runtime: WorkflowRuns, actor: Actor, runId: string): WorkflowAvailabilityView {
  const { service } = runtime;
  const run = service.getRun(actor, runId).run;
  const record = service.store.require<WorkflowExecutionRecord>('design_workflow_run', runId);
  const history = new Map(runtime.readProjection(actor, runId).nodes.map(node => [JSON.stringify(node.instancePath), node.evidenceState === 'verified_history']));
  const runReasons = new Set<string>();
  for (const ref of record.view.inputRefs) {
    try { runtime.modules.verifyArtifact(actor, record.view.projectId, ref); }
    catch (error) { if (!(error instanceof CloudError)) throw error; runReasons.add(error.status === 403 ? 'input_unauthorized' : 'input_unavailable'); }
  }
  const devices = actor.kind === 'user' ? service.devices.list(actor.principalId, record.view.projectId) : [];
  const online = (deviceId: string) => devices.some(device => device.deviceId === deviceId && device.connectionState === 'online');
  // Frozen file cards are sources too: an upload is archived bytes, a device path is a reference that is never a rerun input.
  let referencesOnly = false;
  for (const resourceId of run.frozenInput.relationContext?.inputResourceIds ?? []) {
    const resource = service.store.get<ProjectResource>('design_resource', resourceId);
    if (resource?.projectId !== record.view.projectId || resource.kind !== 'file' || !resource.location) continue;
    let uploaded = false;
    if ('upload' in resource.location) {
      try { runtime.modules.verifyArtifact(actor, record.view.projectId, resource.location.upload); uploaded = true; }
      catch (error) { if (!(error instanceof CloudError)) throw error; }
    }
    const source = fileSourceAvailability(resource.location, resource.observedVersion, 'deviceId' in resource.location && online(resource.location.deviceId), undefined, uploaded);
    if (!source.archived) referencesOnly = true;
    for (const reason of source.reasons) runReasons.add(reason);
  }
  const active = runtime.activeBinding(runId);
  try { runtime.bindings.assertCurrent(actor, active); }
  catch (error) {
    if (!(error instanceof CloudError) || error.status === 403 && code(error) === 'project_forbidden') throw error;
    runReasons.add('binding_not_current');
    // Bound native documents are external references: an offline host keeps history viewable but blocks reruns.
    if (active.bindings.some(binding => !online(binding.target.deviceId))) runReasons.add('source_host_offline');
  }
  const nodes = (record.lineageInstances ?? record.instances).map(instance => {
    const reasons: string[] = [];
    let archived = true;
    if (instance.moduleRef) {
      const module = runtime.modules.availability(actor, instance.moduleRef);
      archived = module.archived;
      // Readiness without a target context is decided at admission against a fresh observation.
      reasons.push(...module.reasons.filter(reason => reason !== 'execution_context_required'));
    }
    const viewable = history.get(JSON.stringify(instance.instancePath)) ?? false;
    if (!viewable) reasons.push('history_unverified');
    return { instancePath: structuredClone(instance.instancePath), archived, viewable, runnable: archived && !reasons.some(reason => reason !== 'history_unverified') && !runReasons.size, reasons: [...new Set([...reasons, ...runReasons])] };
  });
  return {
    workflowRunId: runId, archived: nodes.every(node => node.archived) && !runReasons.has('input_unavailable') && !referencesOnly, viewable: nodes.some(node => node.viewable),
    runnable: nodes.every(node => node.runnable), reasons: [...new Set([...runReasons, ...nodes.flatMap(node => node.reasons)])], nodes,
  };
}

/** Exact typed values recorded per instance, plus which public outputs have a verified value. */
export function readPortValues(runtime: WorkflowRuns, actor: Actor, runId: string): WorkflowPortValuesView {
  const { service } = runtime;
  service.getRun(actor, runId);
  const record = service.store.require<WorkflowExecutionRecord>('design_workflow_run', runId);
  const compiled = service.store.get<{ compiled: { publicPorts: Array<{ portId: string; direction: string; endpoint: { instancePath: string[]; port: { portId: string } } }> } }>('design_workflow_compiled', record.view.snapshot.snapshotId)?.compiled;
  const lineage = record.lineageInstances ?? record.instances;
  const recorded = new Map(lineage.flatMap(instance => {
    const value = runtime.nodeOutputs(actor, runId, instance.instancePath);
    return value ? [[JSON.stringify(instance.instancePath), value] as const] : [];
  }));
  const publicOutputs = (compiled?.publicPorts ?? []).filter(port => port.direction === 'output').map(port => {
    const value = recorded.get(JSON.stringify(port.endpoint.instancePath))?.outputs.find(output => output.portId === port.endpoint.port.portId);
    return value ? { portId: port.portId, instancePath: structuredClone(port.endpoint.instancePath), valueHash: value.valueHash } : { portId: port.portId, instancePath: structuredClone(port.endpoint.instancePath), missing: true as const };
  });
  return {
    workflowRunId: runId,
    nodes: [...recorded.values()].map(value => ({ instancePath: value.instancePath, executionId: value.executionId, cacheKey: value.cacheKey, contentBaseline: value.cacheParts.contentBaseline, outputs: value.outputs })),
    publicOutputs, invalidations: structuredClone(record.rerun?.invalidations ?? []),
  };
}

/**
 * Archive capacity for one native source (a GH snapshot or definition entry); equals the snapshot proof,
 * module source budget and GH archive reader limits so an archived source can always be re-verified.
 */
export const LARGE_NATIVE_BYTES = 64 * 1024 * 1024;

/**
 * Native documents are external references by default (host document identity + content observation via a live
 * binding); bytes are archived only by an explicit user capture (snapshot/create/publish) within capacity. A run
 * never uploads a whole native model per step. Larger sources stay external references.
 */
export function nativeSourcePolicy(size: number, explicitArchive: boolean): 'archive' | 'external_reference' {
  if (!Number.isSafeInteger(size) || size < 0) fail(400, 'native_source_size_invalid', 'validation', 'A native source size is required.');
  return explicitArchive && size <= LARGE_NATIVE_BYTES ? 'archive' : 'external_reference';
}

/**
 * Availability of one file source. An upload is archived bytes. A device path is an external reference: never
 * archived, viewable through its recorded observation, and not runnable: opening it from its path records the hash
 * the Connector read at dispatch (tasks 8.6), but workflow nodes still cannot take a device file as a rerun input
 * (`source_read_deferred`); offline, unverified and changed sources are still reported so the reason stays truthful.
 */
export function fileSourceAvailability(location: DesignFileLocation, observed: DesignFileVersion | undefined, deviceOnline: boolean, lastRead?: DesignFileVersion, uploadAvailable = false): AvailabilityState {
  if ('upload' in location) return { archived: uploadAvailable, viewable: uploadAvailable, runnable: uploadAvailable, reasons: uploadAvailable ? [] : ['source_unavailable'] };
  const reasons: string[] = [];
  if (!deviceOnline) reasons.push('source_device_offline');
  if (!observed) reasons.push('source_unverified');
  else if (lastRead && lastRead.sha256 !== observed.sha256) reasons.push('source_changed');
  reasons.push('source_read_deferred');
  return { archived: false, viewable: !!observed, runnable: false, reasons };
}
