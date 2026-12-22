// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { Conversation, ExtensionProfileUpdate, RunIntent, RunReceipt, ExecutionCancellation } from '@aimo/contracts';
import type { HostContext, HostSnapshot, HostApi } from '@aimo/host-api';

export interface DurableAdmission {
  context: HostContext;
  snapshot: HostSnapshot;
  formalSpecs: boolean;
  projectName: string;
  extensions?: readonly string[];
  handoff?: string;
  fork?: { durableId: string; extensions?: readonly string[] };
}

export interface DurableCompositionPort {
  validateProfile(names: readonly string[]): unknown;
  create(input: DurableAdmission): Promise<string>;
  configure(durableId: string, request: ExtensionProfileUpdate): Promise<{ revision: number; extensions: string[] }>;
  profile(durableId: string): Promise<{ revision: number; extensions: string[] }>;
  reset(durableId: string, handoff?: string): Promise<void>;
}

export interface DurableRuntimeStartPort {
  start(context: HostContext, durableId: string, input: RunIntent): Promise<RunReceipt>;
  stop(context: HostContext, durableId: string): Promise<void>;
  read(context: HostContext, durableId: string): Promise<Pick<Conversation, 'messages' | 'currentRun' | 'eventCursor'>>;
  answer?(context: HostContext, durableId: string, input: unknown): Promise<RunReceipt>;
  cancelExecution?(context: HostContext, executionId: string): Promise<ExecutionCancellation>;
}

export type SnapshotRefreshPort = HostApi['snapshot']['refresh'];

export interface DurableHttpPorts {
  workflows?: import('@aimo/durable-host').WorkflowRuntimePort;
  advisory?(context: HostContext, durableId: string, waivers?: { obligationId: string; reason: string }[]): Promise<import('@aimo/contracts').AdvisoryReviews>;
  workers?: { read(context: HostContext): Promise<import('@aimo/durable-host').WorkerTaskView>; stop(context: HostContext, ids: readonly string[], runId?: string): Promise<import('@aimo/durable-host').WorkerTaskView> };
  workerModels?(): import('@aimo/contracts').WorkerModelCatalog;
  modelHealth?(): import('@aimo/durable-host').DurableModels['health'];
  defaultProfile?(): readonly string[];
  cutover?: CutoverPorts;
  tenant?: (projectId: string) => string;
  composition: DurableCompositionPort;
  snapshot: Pick<HostApi['snapshot'], 'build'>;
  snapshotRefresh: SnapshotRefreshPort;
  runtimeStart: DurableRuntimeStartPort;
  close?(): Promise<void>;
}

export interface CutoverPorts {
  abortLegacyRun(runId: string, reason: 'runtime cutover'): Promise<void>;
  closeLegacyQuestions(conversationId: string, status: 'frozen'): Promise<void>;
}
