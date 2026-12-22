// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef } from '@aimo/contracts';
import type { Store } from '../store.js';
import { requireAuthorizedReferences } from '../subagents/reference-authorization.js';
import { correctionInstruction } from '../subagents/correction.js';
import type { WorkerExecutionReceipt } from '../subagents/execution-receipts.js';
import { consultGate, onceGate, type DecisionPort } from '../subagents/decision-gates.js';
import type { CompileSidecar } from '../subagents/compile-sidecar.js';

export { CompileSidecar, resolveCompileSidecar } from '../subagents/compile-sidecar.js';
export { mentionedUuids, unauthorizedArtifactIds, requireAuthorizedReferences } from '../subagents/reference-authorization.js';
export { packageState, stateSentence, correctionInstruction } from '../subagents/correction.js';
export class WorkerDomainServices {
  constructor(readonly store: Store, readonly sidecar?: CompileSidecar) {}
  authorize(entries: readonly { purpose: string; inputRefs: ArtifactRef[] }[]) {
    requireAuthorizedReferences(this.store, entries.map(entry => ({ texts: [entry.purpose], refs: entry.inputRefs })));
  }
  compile(source: string, lane?: string) {
    return this.sidecar?.compile(source, lane) ?? Promise.resolve({ validation: 'not_run' as const, diagnostics: [], references: {}, hostVersion: 'unknown' as const, reason: 'sidecar_absent' });
  }
  async stopDecision(runId: string, state: { taskId: string; supervisorId: number; packageId: string; attempt: number; reason: string }, decide?: DecisionPort) {
    if (state.attempt > 1) return 'report_to_parent' as const;
    const outcome = await onceGate(this.store, runId, 'worker_stop', state.taskId, () => consultGate(decide, 'worker_stop', state, ['resume', 'retry_fresh', 'report_to_parent'] as const, 'report_to_parent'));
    return outcome.option;
  }
  correction(input: { receipts: readonly WorkerExecutionReceipt[]; baseline?: ArtifactRef; validation?: string; difference: string }) {
    return correctionInstruction(input);
  }
}
