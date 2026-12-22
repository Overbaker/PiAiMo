// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef, CanvasTaskArea, Run, TargetAddress } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { ExecutionRecord, RunRecord } from '../records.js';
import { fail } from '../store.js';
import { targetIdentity } from '../working-set.js';
import type { WorkflowState } from '@aimo/host-api';
import { instanceExecutions, nodeStepId, nodeTaskState } from './node-evidence.js';
import { projectWorkflowRun } from './run-projection.js';
import type { WorkflowExecutionRecord, WorkflowRuns } from './runs.js';

type WorkerUsageView = import('@aimo/contracts').DesignWorkflowRunControls['workerUsage'];

export interface WorkflowRunControlsView {
  workflowRunId: string; runPhase: Run['phase']; runOutcome: Run['outcome'];
  scheduling: {
    order: 'durable_dag'; workPackageId: string; activeInstancePath: string[] | null;
    delegation: 'none' | 'workers'; workerExecutionIds: string[];
    writers: Array<{ target: TargetAddress; instancePaths: string[][]; otherActiveRuns: Array<{ workflowRunId: string; instancePaths: string[][] }> }>;
  };
  cancel: {
    state: 'none' | 'requested' | 'reconciliation_required' | 'confirmed'; requested: boolean; modelStopped: boolean;
    executions: Array<{ executionId: string; instancePath: string[] | null; cancelState: Run['cancelSummary']['executions'][number]['cancelState']; terminalConfirmed: boolean }>;
  };
  workerUsage: WorkerUsageView | null;
  nodes: Array<{ instancePath: string[]; effects: 'read_only' | 'writes_host'; stepStatus: string | null; executionIds: string[] }>;
  adoption: Array<{ areaId: string; artifactRef: ArtifactRef; instancePath: string[] | null }>;
}

const ACTIVE_STEP = new Set(['running', 'reconciling', 'verifying', 'waiting_input']);

export function readControls(runtime: WorkflowRuns, actor: Actor, runId: string): WorkflowRunControlsView {
  const { service } = runtime, { store } = service;
  const record = service.getRun(actor, runId), run = record.run;
  const workflow = store.require<WorkflowExecutionRecord>('design_workflow_run', runId);
  const projection = store.get<WorkflowState>('design_workflow_task_projection', runId);
  const plan = service.progress.record(runId), all = store.all<ExecutionRecord>('execution');
  const nodes = workflow.instances.map((instance, index) => {
    const stepId = nodeStepId(store, runId, index, plan);
    return { instancePath: structuredClone(instance.instancePath), effects: instance.effects ?? 'writes_host', stepStatus: nodeTaskState(store, runId, index)?.state ?? plan?.plan.steps.find(step => step.stepId === stepId)?.status ?? null, executionIds: instanceExecutions(store, runId, index, all).map(value => value.submit.executionId) };
  });
  const pathOf = (executionId: string) => nodes.find(node => node.executionIds.includes(executionId))?.instancePath ?? null;

  // Same-document writers: this run's order, plus other unfinished workflow runs of the project on that document.
  const writers = new Map<string, WorkflowRunControlsView['scheduling']['writers'][number]>();
  for (const instance of workflow.instances) {
    if ((instance.effects ?? 'writes_host') !== 'writes_host') continue;
    const key = targetIdentity(instance.target), entry = writers.get(key) ?? { target: structuredClone(instance.target), instancePaths: [], otherActiveRuns: [] };
    entry.instancePaths.push(structuredClone(instance.instancePath)); writers.set(key, entry);
  }
  for (const other of store.all<WorkflowExecutionRecord>('design_workflow_run')) {
    if (other.view.runId === runId || other.view.projectId !== workflow.view.projectId || store.get<RunRecord>('run', other.view.runId)?.run.phase === 'terminal') continue;
    for (const [key, entry] of writers) {
      const paths = other.instances.filter(instance => (instance.effects ?? 'writes_host') === 'writes_host' && targetIdentity(instance.target) === key).map(instance => structuredClone(instance.instancePath));
      if (paths.length) entry.otherActiveRuns.push({ workflowRunId: other.view.runId, instancePaths: paths });
    }
  }

  const summary = run.cancelSummary;
  const cancelState: WorkflowRunControlsView['cancel']['state'] = !summary.requested ? 'none'
    : run.phase === 'terminal' && run.outcome === 'cancelled' ? 'confirmed'
    : summary.modelStopped && run.phase === 'cancelling' ? 'reconciliation_required' : 'requested';

  const workerUsage: WorkerUsageView = null;

  const outputs = new Set(nodes.flatMap(node => node.executionIds));
  const adoption = store.all<CanvasTaskArea>('canvas_task_area').filter(area => area.projectId === workflow.view.projectId).flatMap(area => area.adoptedRefs.flatMap(ref => {
    let artifact;
    try { artifact = service.artifacts.get(ref); } catch { return []; }
    if (artifact.sourceRunId !== runId) return [];
    return [{ areaId: area.areaId, artifactRef: structuredClone(ref), instancePath: artifact.sourceExecutionId && outputs.has(artifact.sourceExecutionId) ? pathOf(artifact.sourceExecutionId) : null }];
  }));

  return {
    workflowRunId: runId, runPhase: run.phase, runOutcome: run.outcome,
    scheduling: {
      order: 'durable_dag', workPackageId: String(projection?.supervisorId ?? runId),
      activeInstancePath: run.phase === 'terminal' ? null : nodes.find(node => node.stepStatus && ACTIVE_STEP.has(node.stepStatus))?.instancePath ?? null,
      delegation: workflow.instances.some(instance => instance.planning === 'adaptive') ? 'workers' : 'none', workerExecutionIds: workflow.instances.flatMap((instance, index) => instance.planning === 'adaptive' ? instanceExecutions(store, runId, index, all).map(value => value.submit.executionId) : []),
      writers: [...writers.values()],
    },
    cancel: { state: cancelState, requested: summary.requested, modelStopped: summary.modelStopped, executions: summary.executions.map(value => ({ executionId: value.executionId, instancePath: pathOf(value.executionId), cancelState: value.cancelState, terminalConfirmed: value.terminalConfirmed })) },
    workerUsage,
    nodes, adoption,
  };
}

export function workflowAdoptionSource(runtime: WorkflowRuns, actor: Actor, ref: ArtifactRef): { workflowRunId: string; instancePath: string[]; sourceExecutionId: string; contentHash: string } | undefined {
  const artifact = runtime.service.artifacts.get(ref);
  if (!artifact.sourceRunId || !runtime.service.store.get('design_workflow_run', artifact.sourceRunId)) return undefined;
  const projection = projectWorkflowRun(runtime, actor, artifact.sourceRunId);
  for (const node of projection.nodes) {
    if (node.evidenceState !== 'verified_history') continue;
    const evidence = node.artifacts.find(value => value.artifactRef.artifactId === ref.artifactId && value.artifactRef.version === ref.version);
    if (evidence) return { workflowRunId: artifact.sourceRunId, instancePath: node.instancePath, sourceExecutionId: evidence.sourceExecutionId, contentHash: evidence.contentHash };
  }
  fail(409, 'workflow_adoption_unverified', 'execution', 'Only an output with verified workflow evidence can be adopted; reconcile or rerun this step first.');
}
