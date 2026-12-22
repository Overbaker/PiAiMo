// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef, ExecuteInput, ExecutionReceipt } from './schemas.js';
import type { ExecutionIntent, HostContext } from './services.js';
import type { JsonObject } from '@aimo/contracts';

export type WorkflowNode = {
  id: string; dependencies: string[]; target: string; planning: 'deterministic' | 'adaptive'; effects: 'read_only' | 'writes_host'; contract: JsonObject;
}
export type FrozenWorkflow = {
  runId: string; graphHash: string; bindingRevision: number; identity: Pick<HostContext, 'tenant' | 'principalId' | 'projectId' | 'conversationId'>; inputs: JsonObject; nodes: WorkflowNode[]; domain: JsonObject;
}
export type WorkflowNodeResult = {
  usage?: JsonObject; executionIds: string[]; receipt?: ExecutionReceipt; artifacts: ArtifactRef[]; outputs: JsonObject;
}
export type WorkflowNodeState = {
  workerSupervisorId?: number; executionIds?: string[]; taskId: number; dependencies: string[]; state: 'pending' | 'running' | 'reconciling' | 'completed' | 'failed' | 'aborted';
  identityKey?: string; executionId?: string; result?: WorkflowNodeResult; error?: string;
}
export type WorkflowState = {
  abortRequested?: boolean; activeBinding?: JsonObject; rebindings?: { bindingId: string; clientRequestId: string; at: string }[];
  supervisorId: number; frozen: FrozenWorkflow; nodes: Record<string, WorkflowNodeState>; state: 'running' | 'completed' | 'failed' | 'aborted';
}
export interface WorkflowDomainServices {
  ownsExecution?(executionId: string): boolean;
  validate(frozen: FrozenWorkflow, node: WorkflowNode): Promise<void>;
  prepare(frozen: FrozenWorkflow, node: WorkflowNode, predecessor?: WorkflowNodeResult): Promise<{ input: ExecuteInput; cacheParts: JsonObject }>;
  adaptive(frozen: FrozenWorkflow, node: WorkflowNode, predecessor?: WorkflowNodeResult): Promise<{ purpose: string; targetRef: string; inputRefs: ArtifactRef[] }>;
  finish(frozen: FrozenWorkflow, node: WorkflowNode, executionIds: string[], cacheParts: JsonObject, signal?: AbortSignal): Promise<WorkflowNodeResult>;
  bind(runId: string, taskId: string, nodeId?: string): void;
  project(state: WorkflowState): void;
  checkAdaptive(context: HostContext, node: { runId: string; nodeId: string }, intent: ExecutionIntent): Promise<boolean>;
}
