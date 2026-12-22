// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export interface Scope { tenantId: string; projectId: string; audience: 'project' | 'personal'; subjectId?: string; }
export interface Ref { id: string; revision: number; hash: string; }
export type Environment = Record<string, string>;
export type MemoryKind = 'preference' | 'case' | 'procedure' | 'improvement';
export type EvidenceKind = 'execution' | 'saved' | 'visual' | 'accepted' | 'preference';
export interface Evidence { kind: EvidenceKind; status: 'pass' | 'fail' | 'unknown'; subject?: string; artifact?: Ref; }
/** Trusted SourcePort output, never model-authored verification. */
export interface Source { ref: Ref; text: string; lineage: string; environment: Environment; evidence: Evidence[]; complete?: boolean; requiredEvidence?: EvidenceKind[]; }
export interface LearningEvent {
  version: 1; eventId: string; scope: Scope; streamId: string; sequence: number;
  sourceRevision: number; occurredAt: number; kind: 'checkpoint' | 'completed' | 'verified' | 'feedback';
  sourceRefs: Ref[]; payloadHash: string;
}
export interface Fact { id: string; text: string; sourceRefs: Ref[]; }
export interface Candidate {
  kind: MemoryKind; identity: string; abstract: string; overview: string; body: string;
  facts: Fact[]; sourceRefs: Ref[]; environment: Environment; limitations: string[];
  outcome: 'success' | 'failure' | 'unknown'; visualRequired: boolean; generalized: boolean;
  codeRef?: Ref;
}
export type Lifecycle = 'candidate' | 'published' | 'stale' | 'archived' | 'rejected' | 'revoked' | 'superseded';
export interface Memory extends Omit<Candidate, 'body'> {
  id: string; scope: Scope; revision: number; bodyRef: Ref; contentHash: string;
  state: Lifecycle; pinned: boolean; createdAt: number; updatedAt: number;
  evidence: { source: Ref; lineage: string; observation: Evidence }[];
  policyRevision: number; extractorVersion: string; decision: string;
  conflictsWith?: { id: string; revision: number }[];
}
export interface Model { provider: string; id: string; }
export interface Usage { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number | null; }
export interface Policy {
  revision: number; enabled: boolean; autoPublish: boolean; resumeInterrupted: boolean;
  model: Model; inputTokens: number; outputTokens: number; timeoutMs: number;
  maxAttempts: number; dailyCost: number; attemptCostLimit: number; debounceMs: number;
  staleDays: number; archiveDays: number; maintenanceMs: number;
  batchTokens?: number; maxBatches?: number;
  consolidate?: boolean; curatorModel?: Model; curatorMaxMemories?: number; curatorMaxOperations?: number;
}
export interface Modules { revision: number; mode: 'off' | 'shadow' | 'active'; source: string; review: string; index: string; artifact: string; policy: string; capacity: string; backup?: string; }
export interface Snapshot { events: LearningEvent[]; sources: Source[]; completeness: 'complete' | 'partial'; digest: string; extractorVersion: string; segments?: { ref: Ref; start: number; end: number; total: number; hash: string }[]; }
export interface ReviewRequest { jobId: string; snapshot: Snapshot; model: Model; policy: Policy; purpose?: 'consolidate'; scope?: Scope; ownerId?: string; }
export interface MemoryVersion { id: string; revision: number; }
export interface ConsolidationOperation { action: 'keep' | 'archive' | 'merge' | 'patch'; target: MemoryVersion; sources?: MemoryVersion[]; abstract?: string; overview?: string; body?: string; facts?: Fact[]; }
export interface ReviewResult { candidates: Candidate[]; operations?: ConsolidationOperation[]; observedModel?: Model; usage: Usage; }
export interface Attempt { token: string; epoch: number; startedAt: number; expiresAt: number; model: Model; reserved: number; usage?: Usage; observedModel?: Model; outcome?: string; charged?: number; calls?: { id: string; usage?: Usage; observedModel?: Model }[]; }
export interface Job {
  id: string; scope: Scope; streamId: string; eventIds: string[]; state: 'queued' | 'running' | 'blocked' | 'interrupted' | 'proposed' | 'no_change' | 'failed' | 'cancelled';
  availableAt: number; createdAt: number; attempts: Attempt[]; failure?: string; memoryIds?: string[]; backfillId?: string;
  kind?: 'consolidate'; targets?: MemoryVersion[]; dryRun?: boolean;
}
export interface BackfillRequest { key: string; streamId: string; from: number; through: number; maxCost: number; }
export interface BackfillPage { key: string; expectedCursor: number; through: number; events: LearningEvent[]; }
export interface BackfillRecord {
  id: string; scope: Scope; request: BackfillRequest; cursor: number;
  state: 'open' | 'imported' | 'partial' | 'cancelled'; imported: number; missing: number;
  committedCostCeiling: number; maxAttempts: number; attemptCostLimit: number;
}
export interface Coverage { received: number; processed: number; }
export interface Feedback {
  id: string; retrievalId: string; memoryId: string; revision: number; consumer: string;
  stage: 'retrieved' | 'read' | 'used'; outcome: 'success' | 'failure' | 'corrected' | 'unknown'; evidenceRefs: Ref[];
}
export interface IndexDocument { scope: Scope; memoryId: string; revision: number; hash: string; text: string; profile: string; }
export interface IndexReceipt { key: string; status: 'indexed' | 'pending'; }
export interface IndexHit { memoryId: string; revision: number; score: number; }
export interface IndexWork { key: string; scope: Scope; memoryId: string; revision: number; backend: string; profile: string; action: 'upsert' | 'remove'; state: 'pending' | 'indexed' | 'failed'; error?: string; }
export interface LedgerEntry { id: string; scope: Scope; memoryId: string; before: number; after: number; actor: string; reason: string; at: number; }
export interface KVStore {
  transaction<T>(work: () => T): T;
  get<T>(bucket: string, key: string): T | undefined;
  put(bucket: string, key: string, value: unknown): void;
  insert(bucket: string, key: string, value: unknown): void;
  delete(bucket: string, key: string): void;
  scan<T>(bucket: string, prefix?: string, after?: string, limit?: number): { key: string; value: T }[];
  close(): void;
  compact?(): void;
}
export interface SourcePort { read(scope: Scope, ref: Ref, signal: AbortSignal): Promise<Source | undefined>; }
export interface PolicyPort { get(scope: Scope): Promise<Policy>; authorize(scope: Scope, action: 'learn' | 'read' | 'manage', refs: Ref[]): Promise<boolean>; }
export interface ArtifactPort { put(scope: Scope, body: string): Promise<Ref>; read(scope: Scope, ref: Ref): Promise<string>; remove?(scope: Scope, ref: Ref, notNewerThan: number): Promise<boolean>; }
export interface BackupData { version: 1; scope: Scope; memories: Memory[]; bodies: { ref: Ref; body: string }[]; }
export interface BackupInfo { id: string; createdAt: number; expiresAt: number; }
export interface BackupPort { generation(scope: Scope): Promise<number>; write(scope: Scope, data: BackupData, ttlMs: number, generation: number): Promise<BackupInfo>; read(scope: Scope, id: string): Promise<BackupData>; invalidate(scope: Scope): Promise<void>; prune(scope: Scope): Promise<number>; }
export interface ReviewPort { review(request: ReviewRequest, signal: AbortSignal): Promise<ReviewResult>; }
export interface IndexPort {
  profile: string;
  upsert(document: IndexDocument, key: string): Promise<IndexReceipt>;
  remove(scope: Scope, memoryId: string, revision: number, key: string): Promise<IndexReceipt>;
  search(scope: Scope, query: string, limit: number): Promise<{ hits: IndexHit[]; complete: boolean }>;
}
export interface CapacityPort { acquire(scope: Scope, model: Model, signal: AbortSignal, ownerId?: string): Promise<() => void>; }
export interface AdapterRegistry {
  source: Record<string, SourcePort>; policy: Record<string, PolicyPort>; artifact: Record<string, ArtifactPort>;
  review: Record<string, ReviewPort>; index: Record<string, IndexPort>; capacity: Record<string, CapacityPort>;
  backup?: Record<string, BackupPort>;
}
