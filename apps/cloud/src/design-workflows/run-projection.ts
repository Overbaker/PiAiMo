// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { assertContract, canonicalJson } from '@aimo/contracts';
import type { DesignWorkflowArtifactEvidence, DesignWorkflowNodeProjection, DesignWorkflowRunProjection } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { ExecutionRecord } from '../records.js';
import { fail } from '../store.js';
import { instanceExecutions, nodeStepId, nodeCompleted, receiptVerified, unresolvedExecution } from './node-evidence.js';
import type { WorkflowExecutionRecord, WorkflowRunInstance, WorkflowRuns } from './runs.js';

export type WorkflowArtifactEvidence = DesignWorkflowArtifactEvidence;
export type WorkflowNodeProjection = DesignWorkflowNodeProjection;
export type WorkflowRunProjection = DesignWorkflowRunProjection;

const key = (path: string[]): string => canonicalJson(path);

/** Comparable definition of one executable instance; empty port plans equal records made before typed data. */
export function instanceSignature(instance: WorkflowRunInstance, all: WorkflowRunInstance[]): string {
  const ports = instance.ports && (instance.ports.inputs.length || instance.ports.outputs.length) ? instance.ports : null;
  return canonicalJson({ moduleRef: instance.moduleRef ?? null, parameters: instance.parameters, target: instance.target, dependencies: instance.dependencies.map(index => key(all[index]!.instancePath)).sort(), ...(ports ? { ports } : {}), ...(instance.planning === 'adaptive' ? { adaptive: instance.title } : {}) });
}

/** Only the frozen executable dependencies participate; canvas relationships never enter this projection. */
export function workflowAffectedNodes(previous: WorkflowRunInstance[], next: WorkflowRunInstance[], selected: string[][] = []): Map<string, WorkflowNodeProjection['reasons']> {
  const requested = new Set(selected.map(key)), old = new Map(previous.map(value => [key(value.instancePath), value]));
  const nextPaths = new Set(next.map(value => key(value.instancePath)));
  for (const path of requested) if (!nextPaths.has(path)) fail(409, 'workflow_rerun_path_missing', 'conflict', 'A selected partial rerun instance is absent from the frozen snapshot.');
  const affected = new Map<string, WorkflowNodeProjection['reasons']>();
  for (const instance of next) {
    const path = key(instance.instancePath), prior = old.get(path), reasons: WorkflowNodeProjection['reasons'] = [];
    if (requested.has(path)) reasons.push('selected');
    if (!prior || instanceSignature(prior, previous) !== instanceSignature(instance, next)) reasons.push('definition_changed');
    if (reasons.length) affected.set(path, reasons);
  }
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const instance of next) if (!affected.has(key(instance.instancePath)) && instance.dependencies.some(index => affected.has(key(next[index]!.instancePath)))) {
      affected.set(key(instance.instancePath), ['upstream_changed']); expanded = true;
    }
  }
  return affected;
}

/** Read-through evidence projection, never an admission, cache decision or completion authority. */
export function projectWorkflowRun(runtime: WorkflowRuns, actor: Actor, runId: string, comparison?: { snapshotId: string; instances: WorkflowRunInstance[]; selected: string[][] }): WorkflowRunProjection {
  const { service } = runtime;
  service.getRun(actor, runId);
  const record = service.store.require<WorkflowExecutionRecord>('design_workflow_run', runId);
  service.project(actor, record.view.projectId);
  const lineage = record.lineageInstances ?? record.instances, nodes = comparison?.instances ?? lineage;
  const affected = comparison ? workflowAffectedNodes(lineage, nodes, comparison.selected) : new Map((record.rerun?.invalidatedInstancePaths ?? []).map(path => [key(path), ['accepted_rerun'] as WorkflowNodeProjection['reasons']]));
  const executions = service.store.all<ExecutionRecord>('execution');
  const inherited = new Map((record.rerun?.reusedInstances ?? []).map(value => [key(value.instancePath), value]));
  const projections = nodes.map(instance => {
    const path = key(instance.instancePath), index = record.instances.findIndex(value => key(value.instancePath) === path);
    const inheritedIds = inherited.get(path)?.sourceExecutionIds;
    const evidence = inheritedIds ? executions.filter(value => inheritedIds.includes(value.submit.executionId)) : instanceExecutions(service.store, runId, index, executions);
    const result: WorkflowNodeProjection = { instancePath: structuredClone(instance.instancePath), affected: affected.has(path), stale: affected.has(path), reasons: affected.get(path) ?? [], evidenceState: 'unverified', sourceExecutionIds: [], artifacts: [], reuse: 'blocked' };
    if (comparison && affected.has(path)) result.reuse = 'not_applicable';
    if (evidence.some(unresolvedExecution)) {
      result.evidenceState = 'reconciliation_required'; return result;
    }
    if (!evidence.length || (inheritedIds && new Set(evidence.map(value => value.submit.executionId)).size !== new Set(inheritedIds).size)) return result;
    const successful = evidence.filter(value => {
      if (!receiptVerified(value)) return false;
      const source = service.store.get<WorkflowExecutionRecord>('design_workflow_run', value.submit.runId);
      const sourceIndex = source?.instances.findIndex(candidate => key(candidate.instancePath) === path) ?? -1;
      if (!source || source.view.projectId !== record.view.projectId || source.view.snapshot.workflowId !== record.view.snapshot.workflowId || sourceIndex < 0 || !instanceExecutions(service.store, value.submit.runId, sourceIndex, [value]).length) return false;
      const plan = service.progress.record(value.submit.runId), stepId = nodeStepId(service.store, value.submit.runId, sourceIndex, plan);
      return nodeCompleted(service.store, value.submit.runId, sourceIndex, value.submit.executionId);
    });
    if (!successful.length || (inheritedIds && successful.length !== evidence.length)) return result;
    try {
      // Verify the actual historical module, not the proposed replacement module.
      for (const execution of successful) {
        service.getRun(actor, execution.submit.runId);
        const source = service.store.require<WorkflowExecutionRecord>('design_workflow_run', execution.submit.runId);
        const sourceInstance = source.instances.find(candidate => key(candidate.instancePath) === path)!;
        if (sourceInstance.moduleRef) runtime.modules.verifySources(actor, sourceInstance.moduleRef);
        const refs = [...new Map([...execution.snapshot.artifactRefs, ...execution.result!.snapshot.artifactRefs, ...(execution.result!.report?.dataArtifactRef ? [execution.result!.report.dataArtifactRef] : [])].map(ref => [canonicalJson(ref), ref])).values()];
        for (const ref of refs) {
          const artifact = runtime.modules.verifyArtifact(actor, record.view.projectId, ref);
          if (artifact.sourceRunId !== execution.submit.runId || artifact.sourceExecutionId !== execution.submit.executionId) throw Error('Artifact provenance does not identify its execution.');
          result.artifacts.push({ artifactRef: structuredClone(ref), contentHash: artifact.contentHash, sourceRunId: execution.submit.runId, sourceExecutionId: execution.submit.executionId });
        }
      }
      result.evidenceState = 'verified_history'; result.sourceExecutionIds = successful.map(value => value.submit.executionId);
      if (result.reuse !== 'not_applicable') result.reuse = 'history_only';
    } catch {
      result.evidenceState = 'unavailable'; result.artifacts = []; result.sourceExecutionIds = [];
    }
    // Accepted invalidation is historical metadata. Successful new execution is not stale.
    if (!comparison && affected.has(path)) result.stale = result.evidenceState !== 'verified_history';
    return result;
  });
  return assertContract<WorkflowRunProjection>('DesignWorkflowRunProjection', { workflowRunId: runId, snapshotId: record.view.snapshot.snapshotId, ...(comparison ? { comparedSnapshotId: comparison.snapshotId } : {}), ...(record.rerun ? { sourceWorkflowRunId: record.rerun.sourceWorkflowRunId } : {}), mode: comparison ? 'preview' : 'accepted', affectedInstancePaths: nodes.filter(value => affected.has(key(value.instancePath))).map(value => structuredClone(value.instancePath)), nodes: projections });
}
