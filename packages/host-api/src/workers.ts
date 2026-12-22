// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef, ScopeEntry } from './schemas.js';
import type { HostContext } from './services.js';

export const workerModelRoles = ['workerFast', 'workerStrong', 'workerDeepSeekFlash', 'workerMimoPro', 'workerMimoUltraSpeed'] as const;
export type WorkerModelRole = typeof workerModelRoles[number];

export interface WorkersPort {
  /** Wait only for a capacity-change hint; callers must recheck authorization and quotas. */
  waitForCapacity?(input: { taskIds: readonly number[]; timeoutMs: number; signal: AbortSignal }): Promise<void>;
  supervise?(transaction: unknown, input: { identity: HostContext; run: string; stopRevision: number; models: NonNullable<ReturnType<WorkersPort['resolve']>>[]; packages: { deadline?: number; id: string; purpose: string; scope: ScopeEntry[]; inputRefs: ArtifactRef[]; dependsOn: string[]; role: WorkerModelRole; workflow?: { runId: string; nodeId: string } }[] }, ownerTaskId: number): Promise<number>;
  limits: { concurrent: number; perRun: number; perPrincipal: number; perProvider: number; queued: number; perRunQueued: number; queueTimeoutMs?: number; taskTimeoutMs?: number };
  resolve(role: WorkerModelRole, context?: HostContext): { role: WorkerModelRole; provider: string; id: string; configRevision: string;
    model: { provider: string; modelId: string }; thinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' } | undefined;
  runKey(identity: HostContext): string;
  authorize(identity: HostContext): Promise<boolean>;
  stopDecision?(identity: HostContext, state: { taskId: string; supervisorId: number; packageId: string; attempt: number; reason: string }): Promise<'resume' | 'retry_fresh' | 'report_to_parent'>;
  authorizeReferences?(identity: HostContext, packages: readonly { purpose: string; scope: ScopeEntry[]; inputRefs: ArtifactRef[] }[]): Promise<void>;
}
