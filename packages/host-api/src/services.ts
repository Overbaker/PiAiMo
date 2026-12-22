// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ObservedTarget } from './targets.js';
import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import type { JsonValue, PairDocument, SnapshotDocument, UnresolvedExecution } from './documents.js';
import type {
  ArtifactRef, AskInput, AskResult, CompleteInput, CompleteResult, CheckpointInput, CheckpointResult, CreatedTarget,
  ExecuteInput, ExecuteResult, ExecutionCancelResult, ExecutionProgress, ExecutionReceipt,
  ExecutionReconcileResult, ExecutionStatusResult, ExecutionWaitResult, HostErrorCode,
  QuestionAnswer, ReloadHostInput, ReloadHostResult, ScopeChange, ScopeResult,
} from './schemas.js';

export interface HostContext {
  tenant: string;
  principalId: string;
  projectId: string;
  conversationId: string;
  signal?: AbortSignal;
  questionIdentity?: CallIdentity;
}
export interface CallIdentity {
  taskId: string;
  callId: string;
}
export type HostError = {
  code: Exclude<HostErrorCode, 'target_stale' | 'operation_unknown' | 'scope_stale' | 'execution_unresolved'>;
  message: string;
} | {
  code: 'target_stale'; message: string;
  expected: { incarnation: string; generation?: number };
  actual: { incarnation: string; generation?: number };
  refresh: true;
} | {
  code: 'operation_unknown'; message: string; closeNames: [string?, string?, string?];
} | {
  code: 'scope_stale'; message: string; currentRevision: number;
} | {
  code: 'execution_unresolved'; message: string; executionIds: string[];
};
export type HostResult<T> = { ok: true; value: T } | { ok: false; error: HostError };

export type OperationCatalogBinding = { operationId: string; catalogHash: string; hashSchemaVersion?: number };
export interface ExecutionIntent {
  catalogBinding?: OperationCatalogBinding;
  input: ExecuteInput;
  identity: CallIdentity;
  identityKey: string;
  commandDigest: string;
  normalizedCommand: JsonValue;
}
export interface AdmissionService {
  prepare(context: HostContext, identity: CallIdentity, input: ExecuteInput, catalogBinding?: OperationCatalogBinding): Promise<HostResult<ExecutionIntent>>;
  admit(context: HostContext, intent: ExecutionIntent): Promise<HostResult<ExecuteResult>>;
}
export interface LedgerExecution {
  executionId: string;
  targetRef: string;
  incarnation: string;
  identityKey: string;
  commandDigest: string;
  linkState: 'pending' | 'linked';
  progress: ExecutionProgress;
  settlementRevision?: number;
  receipt?: ExecutionReceipt;
}
export interface ExecutionService {
  status(context: HostContext, executionIds: string[]): Promise<HostResult<ExecutionStatusResult>>;
  wait(context: HostContext, executionIds: string[], mode?: 'any' | 'all'): Promise<HostResult<ExecutionWaitResult>>;
  reconcile(context: HostContext, executionIds: string[]): Promise<HostResult<ExecutionReconcileResult>>;
  cancel(context: HostContext, executionIds: string[]): Promise<HostResult<ExecutionCancelResult>>;
  get(context: HostContext, executionId: string): Promise<HostResult<LedgerExecution>>;
  byIdentity(context: HostContext, identityKey: string): Promise<HostResult<LedgerExecution | undefined>>;
  unresolved(context: HostContext, targetRefs: string[]): Promise<HostResult<UnresolvedExecution[]>>;
  pendingLinks(context: HostContext): Promise<HostResult<LedgerExecution[]>>;
  markLinked(context: HostContext, executionId: string): Promise<HostResult<PairDocument>>;
  acknowledgeReceipt(context: HostContext, executionId: string, settlementRevision: number): Promise<HostResult<void>>;
}

export interface ArtifactReadInput {
  path: string;
  offset?: number;
  limit?: number;
  reader: 'parent' | 'codemode' | 'worker';
  callId: string;
}
export interface ArtifactReadResult {
  artifactRef: ArtifactRef;
  content: (TextContent | ImageContent)[];
}
export interface ArtifactService {
  read(context: HostContext, input: ArtifactReadInput): Promise<HostResult<ArtifactReadResult>>;
  authorize(context: HostContext, artifactRef: ArtifactRef): Promise<HostResult<void>>;
  store(context: HostContext, input: {
    name: string; mimeType: string; bytes: Uint8Array; executionId?: string;
  }): Promise<HostResult<ArtifactRef>>;
}

export interface SnapshotPage {
  path: string;
  content: string;
}
export interface SnapshotOperation {
  profileKey: string;
  name: string;
  version: string;
  scope: string;
  lane: string;
  mutability: string;
  schemaRef: string;
  description?: string;
}
export interface HostSnapshot {
  document: SnapshotDocument;
  targets: ObservedTarget[];
  operationIndex: SnapshotOperation[];
  pages: SnapshotPage[];
  offlineDeviceIds: string[];
  observedScopeRevision: number;
}
export interface SnapshotService {
  build(context: HostContext): Promise<HostResult<HostSnapshot>>;
  read(context: HostContext): Promise<HostResult<HostSnapshot>>;
  refresh(context: HostContext, input: ReloadHostInput): Promise<HostResult<ReloadHostResult>>;
  pages(context: HostContext, snapshotId: string): Promise<HostResult<SnapshotPage[]>>;
}
export interface ScopeProposal {
  proposalId: string;
  expectedRevision: number;
  changes: ScopeChange[];
  result: ScopeResult;
}
export interface ScopeService {
  read(context: HostContext): Promise<HostResult<ScopeResult>>;
  propose(context: HostContext, input: {
    expectedRevision: number; changes: ScopeChange[];
  }): Promise<HostResult<ScopeProposal>>;
  apply(context: HostContext, input: {
    proposalId: string; expectedRevision: number; decision: 'accepted' | 'rejected';
  }): Promise<HostResult<ScopeResult>>;
}
export interface QuestionService {
  ask(context: HostContext, input: AskInput, scopeBindings?: Record<string, {
    proposalId: string; expectedScopeRevision: number;
  }>): Promise<HostResult<AskResult>>;
  answer(context: HostContext, input: {
    requestId: string; expectedRevision: number; answers: QuestionAnswer[];
  }): Promise<HostResult<void>>;
}
export interface DeliveryService {
  checkpoint?(context: HostContext, input: CheckpointInput, commit: (delivery: CheckpointResult, commitContext?: unknown) => Promise<void>): Promise<HostResult<CheckpointResult>>;
  complete(
    context: HostContext,
    input: CompleteInput,
    commit: (delivery: CompleteResult, commitContext?: unknown) => Promise<void>,
  ): Promise<HostResult<CompleteResult>>;
}

export interface HostEnvironment {
  readonly id: string;
  cwd: string;
}
// The Durable host specializes this with Pi's ExecutionEnv without coupling this package to its lifecycle API.
export interface EnvironmentFactory<TEnvironment extends HostEnvironment = HostEnvironment> {
  (context: HostContext): Promise<HostResult<TEnvironment>>;
}
export interface ProgressService {
  subscribe(
    context: HostContext,
    executionIds: string[],
    onProgress: (executionId: string, progress: ExecutionProgress) => void,
  ): Promise<HostResult<() => void>>;
}
export interface LocalAgentHostService {
  action(context:HostContext, identity:CallIdentity, input:{action:string;jobId?:string;operation?:{kind:string;arguments:Record<string,unknown>;serverId?:string};text?:string}):Promise<HostResult<unknown>>;
  mcp(context:HostContext, identity:CallIdentity, input:{action:string;serverId?:string;toolName?:string;arguments?:Record<string,unknown>}):Promise<HostResult<unknown>>;
}
export interface HostApi<TEnvironment extends HostEnvironment = HostEnvironment> {
  knowledge?: import('./memory.js').KnowledgeService;
  experience?: import('./memory.js').ExperienceService;
  workers?: import('./workers.js').WorkersPort;
  designWorkflows?: import('./design-workflows.js').WorkflowDomainServices;
  localAgents?: LocalAgentHostService;
  admission: AdmissionService;
  executions: ExecutionService;
  artifacts: ArtifactService;
  snapshot: SnapshotService;
  scope: ScopeService;
  questions: QuestionService;
  delivery: DeliveryService;
  environment: EnvironmentFactory<TEnvironment>;
  progress: ProgressService;
}
