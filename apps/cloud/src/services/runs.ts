// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { OrchestrationDecision } from '../subagents/policy-projection.js';
import { isGenerationTool } from '../workflow-metrics.js';
import type { CloudServices } from './index.js';
import { assertContract, canonicalJson } from '@aimo/contracts';
import * as contracts from '@aimo/contracts';
import type { Run, RunReceipt } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { RunRecord } from '../records.js';
import { fail, id, now } from '../store.js';
import { trackRunDocuments } from '../design-workflows/document-lineage.js';
import { contextEconomy, cooperationEconomy } from '../workflow-metrics.js';
import { UNEXPLAINED } from '../subagents/policy-projection.js';
import { readTodoPlan } from '../durable/todo-plan.js';

export class RunViewService {
  constructor(private readonly services: CloudServices) {}
  getRun(actor: Actor, runId: string): RunRecord {
    const record = this.services.store.require<RunRecord>('run', runId);
    this.services.auth.authorize(actor, record.projectId);
    // Older stopped tasks can retain a blocker from before the final Connector result.
    // Re-project for the reader without rewriting execution facts or emitting task events.
    if (record.run.workflowBlockers?.length) this.services.failures.sync(record, false);
    return record;
  }

  runView(actor: Actor, runId: string): contracts.Run {
    const record = this.services.getRun(actor, runId);
    this.services.progress.refresh(record);
    // A Durable conversation's checklist is the model's /scratch/todo.md, shown on the conversation's current run.
    const taskPlan = this.services.progress.planView(runId) ?? (record.durable && this.services.options.dataDirectory
      && this.services.store.get<string>('durable_active_run', record.run.conversationId) === runId
      ? readTodoPlan(this.services.options.dataDirectory, record.run.conversationId, runId) : undefined);
    const taskActions = this.services.taskActions(record);
    const acceptance = this.services.store.get<contracts.WorkerRunAcceptance>('worker_run_acceptance', runId);
    const executionNotices = this.services.notices.forRun(runId);
    return assertContract<contracts.Run>('Run', { ...this.services.visibleRun(actor, record.run), ...(record.completionFailure ? { completionRefusalCode: record.completionFailure } : {}), ...(taskPlan ? { taskPlan } : {}), ...(taskActions.length ? { taskActions } : {}), ...(executionNotices.length ? { executionNotices } : {}), ...(acceptance ? { workerAcceptance: { narrowingOverridden: acceptance.narrowingOverridden, models: acceptance.models } } : {}), ...(record.experienceRecall ? { experienceRecall: record.experienceRecall } : {}) });
  }

  visibleRun(actor: Actor, run: contracts.Run): contracts.Run {
    const recovery = run.targetRecovery;
    if (!recovery || actor.kind === 'user' && actor.principalId === this.services.store.require<RunRecord>('run', run.runId).principalId) return run;
    const { candidates: _candidates, previous, observedAt: _observedAt, ...rest } = recovery;
    return { ...run, targetRecovery: { ...rest, previous: { hostKind: previous.hostKind, labelSource: 'address' }, candidates: [], candidatesTruncated: false } };
  }

  taskActions(record: RunRecord): contracts.TaskAction[] {
    const deferred = this.services.outstandingDeferredInputs(record);
    const inputs = [...deferred, ...(record.run.inputRequest && record.run.inputRequest.blocking !== false ? [record.run.inputRequest] : [])];
    return inputs.map(input => {
      const proposal = input.blocking !== false && record.workingSetProposalId ? this.services.store.get<contracts.WorkingSetProposal>('working_set_proposal', record.workingSetProposalId) : undefined;
      const currentSet = proposal ? this.services.store.get<contracts.ConversationWorkingSet>('working_set', record.run.conversationId) : undefined;
      const affectedEntries = proposal ? [...(currentSet?.entries ?? []), ...proposal.change.entries] : [];
      const artifactRefs = affectedEntries.flatMap(entry => entry.artifactRef ? [entry.artifactRef] : []);
      const targets = proposal ? affectedEntries.flatMap(entry => [...(entry.target ? [entry.target] : []), ...(entry.outputTarget ? [entry.outputTarget] : [])])
        : input.questions.flatMap(question => question.kind === 'target' ? question.targets : []);
      const status = input.status === 'answered' ? 'resolved' : input.status === 'expired' || input.status === 'open' && input.expiresAt && Date.parse(input.expiresAt) <= Date.now() ? 'expired' : input.status;
      const reason = proposal?.change.reason ?? input.questions.map(question => question.prompt).join('\n');
      return assertContract<contracts.TaskAction>('TaskAction', { actionId: input.inputRequestId, runId: record.run.runId, revision: input.inputRevision, kind: proposal ? 'working_set' : 'input', status, title: proposal ? '确认任务文件范围' : input.questions.some(question => question.kind === 'target') ? '选择执行文件' : input.blocking === false ? '设计问题（已按暂定答案继续）' : '补充任务信息', reason, ...(input.blocking === false ? { blocking: false } : {}), questions: input.questions, artifactRefs: [...new Map(artifactRefs.map(ref => [canonicalJson(ref), ref])).values()], targets: [...new Map(targets.map(target => [canonicalJson(target), target])).values()], ...(proposal ? { workingSetProposal: proposal } : {}) });
    });
  }

  outstandingDeferredInputs(record: RunRecord): contracts.InputRequest[] {
    if (record.run.phase === 'terminal' || record.run.cancelSummary.requested || this.services.noticeFinishing.has(record.run.runId)) return [];
    // Store.all uses insertion rowid order, retained on updates, including publications within the same millisecond.
    const inputs = this.services.store.all<contracts.InputRequest>('deferred_input_request').filter(input => input.runId === record.run.runId);
    const legacy = record.run.inputRequest;
    if (legacy?.blocking === false && !inputs.some(input => input.inputRequestId === legacy.inputRequestId)) inputs.unshift(legacy);
    return inputs.filter(input => input.status === 'open' && (!input.expiresAt || Date.parse(input.expiresAt) > Date.now()));
  }

  saveRun(record: RunRecord, accepted = false): void {
    this.services.store.transaction(() => {
      record.run.revision++; record.run.eventCursor = this.services.store.cursor(record.run.conversationId) + 1;
      // Observation only: token accounting never feeds the prompt, a tool result or a continuation.
      record.run.contextEconomy = contextEconomy(record.metrics);
      record.run.cooperationEconomy = cooperationEconomy(record.metrics, { directGenerationsWithoutReason: this.services.unexplainedDirectGenerations(record.run.runId) });
      assertContract('Run', record.run);
      const rebound = canonicalJson(this.services.store.get<RunRecord>('run', record.run.runId)?.run.selectedTarget ?? null) !== canonicalJson(record.run.selectedTarget ?? null);
      this.services.store.put('run', record.run.runId, record);
      // Document tracking follows target binding changes, not every progress save.
      if (rebound) trackRunDocuments(this.services.store, record);
      const finish = record.run.phase === 'terminal' && !this.services.store.get('run_terminal_event', record.run.runId);
      this.services.store.append(record.run.conversationId, finish ? 'run.finished' : accepted ? 'run.accepted' : 'run.stateChanged', this.services.receipt(record.run), record.run.runId);
      if (finish) this.services.store.put('run_terminal_event', record.run.runId, { outcome: record.run.outcome });
      this.services.progress.refresh(record);
      if (this.services.learning && record.run.phase === 'terminal') {
        this.services.store.db.exec('SAVEPOINT learning_capture');
        try { this.services.learning.capture(record); this.services.store.db.exec('RELEASE learning_capture'); delete record.learningCapturePending; }
        catch { this.services.store.db.exec('ROLLBACK TO learning_capture; RELEASE learning_capture'); record.learningCapturePending = true; }
        this.services.store.put('run', record.run.runId, record);
      }
    });
    // Automatic experience capture runs after the terminal state is committed, off this call: it can never delay,
    // fail or change the run (its own receipt records fallbacks). Idempotent per run inside the libraries.
    if (this.services.experience && !record.durable && record.run.phase === 'terminal') {
      const experience = this.services.experience, runId = record.run.runId;
      setImmediate(() => { try { void experience.capture(this.services.store.get<RunRecord>('run', runId) ?? record); } catch { /* the store is closing */ } });
    }
  }

  unexplainedDirectGenerations(runId: string): number {
    try {
      // Range-scan this run's own keys (`runId:toolCallId`) on the (bucket,id) primary key. A whole-bucket
      // scan would parse every decision ever recorded, on every save, and a run saves ~13 times (p90 97).
      const prefix = runId + ':';
      const rows = this.services.store.db.prepare('SELECT data FROM records WHERE bucket=? AND id>=? AND id<?')
        .all('worker_orchestration_decision', prefix, prefix + '\uffff') as { data: string }[];
      return rows.reduce((count, row) => {
        const decision = JSON.parse(row.data) as OrchestrationDecision;
        return count + (decision.mode === 'direct' && decision.reason === UNEXPLAINED && isGenerationTool(decision.toolName) ? 1 : 0);
      }, 0);
    } catch { return 0; /* Observations cannot mask an authoritative save. */ }
  }

  receipt(run: Run): RunReceipt { return { runId: run.runId, conversationId: run.conversationId, phase: run.phase, outcome: run.outcome, acceptedAt: run.acceptedAt, revision: run.revision, eventCursor: run.eventCursor , ...(run.lineage ? { lineage: structuredClone(run.lineage) } : {}) }; }
}
