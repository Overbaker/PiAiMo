// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { WorkflowState, WorkflowNodeState } from '@aimo/host-api';
import type { ExecutionRecord } from '../records.js';
import type { Store } from '../store.js';
import { recordedAttribution } from '../task-progress.js';
import { recordKey } from './inputs.js';
import type { WorkflowExecutionRecord } from './runs.js';
export const instanceToolId = (runId: string, index: number): string => `workflow-${runId}-${index}`;
export function nodeTaskState(store: Store, runId: string, index: number): WorkflowNodeState | undefined {
  const projection = store.get<WorkflowState>('design_workflow_task_projection', runId), instance = store.get<WorkflowExecutionRecord>('design_workflow_run', runId)?.instances[index];
  const node = instance && projection?.frozen.nodes.find(value => JSON.stringify(value.contract.instancePath) === JSON.stringify(instance.instancePath));
  return node && projection?.nodes[node.id];
}
export function nodeStepId(store: Store, runId: string, index: number, plan?: { mapping: Record<string, string> }): string | undefined {
  if (index < 0) return undefined;
  const node = nodeTaskState(store, runId, index);
  return node ? String(node.taskId) : store.get<{ stepId: string }>('design_workflow_node_step', recordKey(runId, index))?.stepId ?? plan?.mapping[String(index + 1)];
}
export function nodeCompleted(store: Store, runId: string, index: number, executionId: string): boolean {
  const node = nodeTaskState(store, runId, index);
  if (node) return node.state === 'completed' && !!node.result?.executionIds.includes(executionId);
  const plan = store.get<{ plan: { steps: Array<{ stepId: string; status: string }> }; mapping: Record<string, string> }>('task_progress', runId);
  const stepId = nodeStepId(store, runId, index, plan);
  return !!stepId && plan?.plan.steps.some(step => step.stepId === stepId && step.status === 'completed') === true;
}
export function recordNodeCall(store: Store, runId: string, index: number, toolCallId: string): void {
  const key = recordKey(runId, index), prior = store.get<{ toolCallIds: string[] }>('design_workflow_node_calls', key);
  if (!prior?.toolCallIds.includes(toolCallId)) store.put('design_workflow_node_calls', key, { toolCallIds: [...(prior?.toolCallIds ?? []), toolCallId] });
}
export function instanceExecutions(store: Store, runId: string, index: number, all: ExecutionRecord[] = store.all<ExecutionRecord>('execution')): ExecutionRecord[] {
  if (index < 0) return [];
  const node = nodeTaskState(store, runId, index);
  if (node) {
    const ids = new Set([...(node.executionIds ?? []), ...(node.result?.executionIds ?? []), ...(node.executionId ? [node.executionId] : [])]);
    return all.filter(value => value.submit.runId === runId && (ids.has(value.submit.executionId) || value.submit.agentId === String(node.taskId)));
  }
  const stepId = nodeStepId(store, runId, index), calls = new Set([instanceToolId(runId, index), ...(store.get<{ toolCallIds: string[] }>('design_workflow_node_calls', recordKey(runId, index))?.toolCallIds ?? [])]);
  return all.filter(value => {
    if (value.submit.runId !== runId) return false;
    const attribution = stepId ? recordedAttribution(store, runId, 'tool:' + value.toolCallId) : undefined;
    return attribution ? attribution.workPackageId === runId && attribution.stepId === stepId : calls.has(value.toolCallId);
  });
}
export const unresolvedExecution = (value: ExecutionRecord): boolean => value.sent && (!value.result || value.snapshot.outcome === 'unknown' || value.snapshot.resultCompleteness !== 'complete' || value.result.snapshot.outcome === 'unknown' || value.result.snapshot.resultCompleteness !== 'complete');
export function receiptVerified(value: ExecutionRecord): boolean {
  const result = value.result;
  if (!value.sent || !result || !['router_response', 'router_query'].includes(result.sourceEvidence) || value.snapshot.transferClosed || result.snapshot.transferClosed) return false;
  if (value.snapshot.executionId !== value.submit.executionId || result.snapshot.executionId !== value.submit.executionId || !value.snapshot.routerRunId || value.snapshot.routerRunId !== result.snapshot.routerRunId) return false;
  return value.snapshot.dispatchState === 'terminal' && result.snapshot.dispatchState === 'terminal' && value.snapshot.outcome === 'succeeded' && result.snapshot.outcome === 'succeeded' && value.snapshot.resultCompleteness === 'complete' && result.snapshot.resultCompleteness === 'complete' && result.report?.success === true && result.report.status === 'succeeded';
}
