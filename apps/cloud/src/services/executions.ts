// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CloudServices } from './index.js';
import { assertContract } from '@aimo/contracts';
import type { ExecutionResult } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { ExecutionRecord, RunRecord } from '../records.js';
import { now } from '../store.js';
import { syncPackageReceipts } from '../subagents/execution-receipts.js';
import { normalizeTerminalRun } from '../durable/runs.js';

export class ExecutionRecordService {
  constructor(private readonly services: CloudServices) {}
  getExecutionResult(actor: Actor, executionId: string): ExecutionResult {
    const execution = this.services.store.require<ExecutionRecord>('execution', executionId);
    this.services.getRun(actor, execution.submit.runId);
    this.services.auth.authorize(actor, execution.submit.projectId);
    if (execution.result && (execution.result.sourceEvidence !== 'unresolved' || execution.snapshot.outcome === 'unknown')) return assertContract<ExecutionResult>('ExecutionResult', { ...execution.result, snapshot: execution.snapshot });
    const observedTerminal = ['terminal', 'suppressed'].includes(execution.snapshot.dispatchState);
    return assertContract<ExecutionResult>('ExecutionResult', { snapshot: observedTerminal ? { ...execution.snapshot, resultCompleteness: 'incomplete' } : execution.snapshot, report: null, sourceEvidence: !execution.sent || execution.snapshot.dispatchState === 'suppressed' ? 'not_dispatched' : observedTerminal ? 'router_query' : 'unresolved' });
  }

  refreshExecutions(record: RunRecord): void {
    record.run.executionSummaries = this.services.store.all<ExecutionRecord>('execution').filter(e => e.submit.runId === record.run.runId).map(e => ({ ...e.snapshot, ...(e.workingSetRevision !== undefined ? { workingSetRevision: e.workingSetRevision } : {}) }));
    record.run.cancelSummary.executions = record.run.executionSummaries.map(e => ({ executionId: e.executionId, cancelState: e.cancelState, terminalConfirmed: ['terminal', 'suppressed'].includes(e.dispatchState) }));
    this.services.failures.sync(record);
  }

  executionChanged(execution: ExecutionRecord): void {
    const record = this.services.store.require<RunRecord>('run', execution.submit.runId); this.services.refreshExecutions(record);
    // The model may finish before its outbox allocates the product execution. Recheck
    // terminal semantics against the newly persisted effects before publishing the run.
    if (record.durable) record.run = normalizeTerminalRun(record.run);
    // A worker's execution settles on its own schedule; its receipt is recorded now, not when someone next reads the package.
    const admission = this.services.store.get<{ taskId: string; workPackageId: string }>('worker_execution_admission', execution.submit.runId + ':' + execution.toolCallId);
    if (admission) { syncPackageReceipts(this.services.store, execution.submit.runId, admission.workPackageId, [admission.taskId]); if (this.services.workers) record.run.workerTasks = this.services.workers.snapshot(execution.submit.runId); }
    if (execution.result?.snapshot.outcome === 'succeeded' && record.metrics.firstEffectiveToolMs === undefined) record.metrics.firstEffectiveToolMs = Date.now() - Date.parse(record.run.acceptedAt);
    if (record.run.cancelSummary.requested && record.modelState === 'stopped' && !record.run.executionSummaries.some(e => e.outcome === 'unknown') && record.run.phase !== 'terminal') { record.run.phase = 'terminal'; record.run.outcome = 'cancelled'; }
    if (record.modelState === 'stopped' && record.run.phase === 'recovery_required' && record.run.blockers?.length && !record.run.error && !record.run.cancelSummary.requested && !record.run.executionSummaries.some(e => e.outcome === 'unknown' || e.resultCompleteness !== 'complete' && !e.transferClosed)) { record.run.phase = 'terminal'; record.run.outcome = 'blocked'; }
    this.services.store.append(record.run.conversationId, 'execution.updated', { ...execution.snapshot, ...(execution.workingSetRevision !== undefined ? { workingSetRevision: execution.workingSetRevision } : {}) }, record.run.runId, execution.submit.executionId);
    this.services.notices.changed(execution); this.services.notices.actionExecutionChanged(execution);
    this.services.saveRun(record);
  }
}
