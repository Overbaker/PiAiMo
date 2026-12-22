// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineDoc, type JsonObject } from '@earendil-works/pi-durable';
import type { ScopeEntry, ArtifactRef, WorkerModelRole } from '@aimo/host-api';

export type WorkerRole = WorkerModelRole;
export type WorkPackage = { deadline?: number; id: string; purpose: string; scope: ScopeEntry[]; inputRefs: ArtifactRef[]; dependsOn: string[]; role: WorkerRole };
export type WorkerModel = { role: WorkerRole; provider: string; id: string; configRevision: string; model: { provider: string; modelId: string }; thinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' };
export type Identity = { tenant: string; principalId: string; projectId: string; conversationId: string; workerTaskId?: string };
export type Reservation = { supervisorId: number; packageId: string; taskId: number; run: string; principal: string; provider: string; state: 'queued' | 'running' | 'released' | 'refused'; physical?: 'prepared' | 'inflight' | 'settled' | 'unknown'; createdAt: number; startedAt?: number; reason?: string };
export const Reservations = defineDoc<{ entries: Record<string, Reservation> }>({ checkpointWhen: () => false, kind: 'aimo.worker_reservations', version: 1, scope: 'session', initial: () => ({ entries: {} }) });
export const Delegations = defineDoc<{ calls: Record<string, { supervisorId: number; digest: string }> }>({ checkpointWhen: () => false, kind: 'aimo.worker_delegations', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ calls: {} }) });
export const IdentityDoc = defineDoc<Identity>({ checkpointWhen: () => false, kind: 'aimo.identity', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ tenant: '', principalId: '', projectId: '', conversationId: '' }) });
export const ScopeDoc = defineDoc<{ revision: number; entries: ScopeEntry[] }>({ checkpointWhen: () => false, kind: 'aimo.scope', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ revision: 0, entries: [] }) });
export const StatusDoc = defineDoc<{ state: string; stopRevision: number; revision: number; runningExecutions: number }>({ checkpointWhen: () => false, kind: 'aimo.status', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ state: 'idle', stopRevision: 0, revision: 0, runningExecutions: 0 }) });
export const ModelRolesDoc = defineDoc<JsonObject>({ checkpointWhen: () => false, kind: 'aimo.model_roles', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ roles: {} }) });
export const PromptDoc = defineDoc<JsonObject>({ checkpointWhen: () => false, kind: 'aimo.prompt_context', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({}) });
export const WorkerResults = defineDoc<{ tasks: Record<string, { supervisorId: number; packageId: string; purpose: string; runId: string; state: string; text: string; reason?: string; model: WorkerModel; usage: JsonObject }> }>({ checkpointWhen: () => false, kind: 'aimo.worker_results', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ tasks: {} }) });
export const keyOf = (supervisorId: number, packageId: string) => JSON.stringify([supervisorId, packageId]);
export const submissionId = (supervisorId: number, packageId: string, attempt: number) => `worker:${supervisorId}:${packageId}:${attempt}`;

export const SnapshotDoc = defineDoc<JsonObject>({ checkpointWhen: () => false, kind: 'aimo.snapshot', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ snapshotId: '', contentHash: '', schemaVersion: 1, catalogs: [], completeness: 'partial' }) });

export const WorkerStops = defineDoc<{ decisions: Record<string, { action: string; reason: string; automaticAttempts: number }> }>({ checkpointWhen: () => false, kind: 'aimo.worker_stop', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ decisions: {} }) });
