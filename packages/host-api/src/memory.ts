// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Type, type Static } from 'typebox';
import type { ExperienceEntryDetail, ExperienceRecallEvidence, KnowledgeToolRequest } from '@aimo/contracts';
import { ArtifactRefSchema } from './schemas.js';
import type { CallIdentity, HostContext } from './services.js';

export const KnowledgeInputSchema = Type.Union([
  Type.Object({ action: Type.Literal('search'), query: Type.String({ minLength: 1, maxLength: 8192 }), topK: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })) }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('read'), sourceId: Type.String({ minLength: 1, maxLength: 128 }), generation: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })), clauseId: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })) }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('enqueue'), sourceRef: ArtifactRefSchema }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('status'), jobId: Type.String({ minLength: 1, maxLength: 128 }) }, { additionalProperties: false }),
]);
export const ExperienceInputSchema = Type.Union([
  Type.Object({ action: Type.Literal('recall'), query: Type.String({ minLength: 1, maxLength: 8192 }) }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('read'), libraryId: Type.String({ minLength: 1, maxLength: 128 }), entryId: Type.String({ minLength: 1, maxLength: 128 }) }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal('capture'), runId: Type.String({ minLength: 1, maxLength: 128 }), note: Type.Optional(Type.String({ maxLength: 2000 })) }, { additionalProperties: false }),
]);
export type ExperienceInput = Static<typeof ExperienceInputSchema>;
export interface MemoryRecall { text: string; evidence: ExperienceRecallEvidence }
export interface MemoryRun { runId: string; phase: string; intent: string }
export interface ExperienceCaptureReceipt {
  runId: string; state: 'pending' | 'captured' | 'fallback' | 'skipped'; reason: string; entryIds: string[];
  latencyMs: number; model?: string; rejectedSecrets: number; rejectedInvalid: number; at: string;
  trigger: 'run_completed' | 'manual'; inputDigest?: string; attempts?: number;
}
export type ExperienceCaptureAnswer = { text: string; model?: string } | { unavailable: 'gate_unavailable' | 'gate_failed' | 'timeout' | 'invalid_answer' | 'low_confidence' | 'aborted' };
export type ExperienceCapturePort = (prompt: { system: string; user: string }, signal: AbortSignal) => Promise<ExperienceCaptureAnswer | undefined>;
export type MemoryResult<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } };
export interface KnowledgeService {
  request(context: HostContext, identity: CallIdentity, input: KnowledgeToolRequest): Promise<MemoryResult<unknown>>;
}
export interface ExperienceService {
  run(context: HostContext, identity?: CallIdentity, runId?: string): Promise<MemoryResult<MemoryRun>>;
  recall(context: HostContext, runId: string, query: string): Promise<MemoryResult<MemoryRecall | undefined>>;
  read(context: HostContext, libraryId: string, entryId: string): Promise<MemoryResult<ExperienceEntryDetail>>;
  capture(context: HostContext, runId: string, gate: ExperienceCapturePort): Promise<MemoryResult<ExperienceCaptureReceipt>>;
  write(context: HostContext, runId: string, note?: string): Promise<MemoryResult<ExperienceEntryDetail>>;
}
