// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineDoc, type JsonObject, type TaskId, type AgentChange, type ModelRef } from '@earendil-works/pi-durable';
import type { ArtifactRef } from '@aimo/host-api';

export type AdvisoryRole = 'classifier' | 'visualReview';
export type RoleResolution = { role: AdvisoryRole; provider: string; id: string; configRevision: string; type?: 'chat' | 'classifier'; thinkingLevel?: NonNullable<AgentChange['thinkingLevel']>; modelId?: string; contextWindow?: number };
export interface AdvisoryOptions { modelRoles?: Partial<Record<AdvisoryRole, { role: string; provider: string; id: string; configRevision: string; type?: 'chat' | 'classifier'; model?: ModelRef; thinkingLevel?: NonNullable<AgentChange['thinkingLevel']>; contextWindow?: number }>> }
export type ReviewBasis = { evidenceIds: string[]; planRevision: number; targetRef: string; targetIncarnation: string; producingExecution: string };
export type FallbackReason = 'gate_unavailable' | 'gate_failed' | 'timeout' | 'malformed' | 'invalid_option' | 'low_confidence';
export type DecisionTrace = { gate: string; inputDigest: string; option: string; confidence: number | null; latencyMs: number; fallback: boolean; reason?: FallbackReason; at: string };
export type AdvisoryItem = {
  requestId: string; gate: string; role: AdvisoryRole; model: RoleResolution | null; basis: ReviewBasis;
  state: JsonObject; options: string[]; fallback: string; threshold: number; timeoutMs: number;
  evidence: ArtifactRef[]; criteria: string[]; required: boolean; obligationId: string | null;
  status: 'pending' | 'done' | 'unknown'; taskId: TaskId | null; trace: DecisionTrace | null;
};
export type ReviewVerdict = { basis: ReviewBasis; requestId: string; option: string; confidence: number; at: string };
export type ReviewWaiver = { reason: string; actor: string; at: string; basis: ReviewBasis };
export type ReviewObligation = {
  obligationId: string; required: boolean; basis: ReviewBasis; evidence: ArtifactRef[]; criteria: string[];
  requestId: string; status: 'pending' | 'done' | 'unknown'; verdict: ReviewVerdict | null; waiver: ReviewWaiver | null;
};
export const ReviewPlanDoc = defineDoc<{ revision: number }>({ checkpointWhen: () => false, kind: 'aimo.advisory.plan', version: 1,
  scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ revision: 0 }) });
export const AdvisoryDoc = defineDoc<{ items: Record<string, AdvisoryItem> } & JsonObject>({ checkpointWhen: () => false, kind: 'aimo.advisory.items', version: 1,
  scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ items: {} }) });
export const ReviewObligationsDoc = defineDoc<{ obligations: Record<string, ReviewObligation> } & JsonObject>({ checkpointWhen: () => false, kind: 'aimo.advisory.obligations', version: 1,
  scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ obligations: {} }) });
export const AdvisoryRolesDoc = defineDoc<{ roles: Record<string, { role: string; provider: string; id: string; configRevision: string }> }>({ checkpointWhen: () => false, kind: 'aimo.model_roles', version: 1,
  scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ roles: {} }) });
export const AdvisoryIdentityDoc = defineDoc<{ tenant: string; principalId: string; projectId: string; conversationId: string }>({ checkpointWhen: () => false, kind: 'aimo.identity', version: 1,
  scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ tenant: '', principalId: '', projectId: '', conversationId: '' }) });
export const evidenceId = (ref: ArtifactRef): string => `${ref.artifactId}@${ref.version}`;
