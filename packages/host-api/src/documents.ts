// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type {
  CreatedTarget, ExecutionOutcome, ExecutionReceipt, QuestionAnswer, ScopeEntry, ScopeResult,
} from './schemas.js';
import type { ConversationState } from './status.js';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface StatusDocument {
  state: ConversationState;
  runningExecutions: number;
  stopRevision: number;
  revision: number;
  error?: string;
}

export type ReceiptState = 'pending' | 'written' | 'submitting' | 'queued' | 'placed' | 'withdrawn';
export interface ReceiptRecord {
  executionId: string;
  settlementRevision: number;
  receipt: ExecutionReceipt;
  state: ReceiptState;
  submissionId?: string;
  entryId?: string;
}
export interface ReceiptsDocument {
  receipts: Record<string, ReceiptRecord>;
}

export interface ExecutionLink {
  executionId: string;
  targetRef: string;
  identityKey: string;
  commandDigest: string;
  trackerTaskId: string;
  pairId: string;
  linkSeq: number;
  state: 'linked' | 'orphaned';
}
export interface ExecutionLinksDocument {
  links: Record<string, ExecutionLink>;
}

export interface PairDocument {
  pairId: string;
  linkSeq: number;
}

export interface SnapshotDocument {
  snapshotId: string;
  contentHash: string;
  schemaVersion: number;
  catalogs: { profileKey: string; catalogHash: string; hashSchemaVersion?: number }[];
  completeness: 'complete' | 'partial';
}
export interface CreatedTargetsDocument {
  targets: (CreatedTarget & { executionId: string; receiptId: string })[];
}
export interface UnresolvedExecution {
  executionId: string;
  targetRef: string;
  conversationId: string;
  outcome?: ExecutionOutcome;
}
export interface UnresolvedDocument {
  executions: UnresolvedExecution[];
}

export type CodemodeAttemptState = 'queued' | 'running' | 'ok' | 'error' | 'cancelled' | 'rejected';
export type CodemodeInnerTool = 'read' | 'write' | 'edit' | 'bash' | 'aimo_execute' | 'aimo_execution' | 'aimo_operations_search' | 'aimo_complete';
export interface CodemodeAttempt {
  ordinal: number;
  callId: string;
  tool: CodemodeInnerTool;
  argumentDigest: string;
  state: CodemodeAttemptState;
  identityKey?: string;
  executionId?: string;
  details?: JsonValue;
  diagnostics?: JsonValue;
  error?: string;
}
export interface CodemodeCallRecord {
  callId: string;
  scriptDigest: string;
  state: 'started' | 'ok' | 'error' | 'interrupted';
  attempts: CodemodeAttempt[];
  journalPath: string;
  outputPath?: string;
}
export interface CodemodeCallsDocument {
  calls: Record<string, CodemodeCallRecord>;
}
export interface CodemodeStoreDocument {
  values: Record<string, JsonValue>;
  revision: number;
}

export interface ScopeDocument {
  revision: number;
  entries: ScopeEntry[];
  decisionSource?: ScopeResult['decisionSource'];
}
export interface QuestionRecord {
  requestId: string;
  revision: number;
  state: 'open' | 'answered' | 'superseded';
  answers?: QuestionAnswer[];
  proposalId?: string;
  expectedScopeRevision?: number;
}

export interface AimoDocuments {
  'aimo.pair': PairDocument;
  'aimo.status': StatusDocument;
  'aimo.receipts': ReceiptsDocument;
  'aimo.execution_links': ExecutionLinksDocument;
  'aimo.snapshot': SnapshotDocument;
  'aimo.created_targets': CreatedTargetsDocument;
  'aimo.unresolved': UnresolvedDocument;
  'aimo.codemode_calls': CodemodeCallsDocument;
  'aimo.codemode_store': CodemodeStoreDocument;
}
