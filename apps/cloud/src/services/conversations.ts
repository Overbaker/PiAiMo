// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CloudServices } from './index.js';
import * as contracts from '@aimo/contracts';
import type { InputAnswer } from '@aimo/contracts';
import type { Actor } from '../auth.js';
import type { ConversationRecord, InputAnswerRecord, RunRecord } from '../records.js';
import { fail, now } from '../store.js';
import { WorkingSets } from '../working-set.js';
import { trackRunDocuments } from '../design-workflows/document-lineage.js';

export class ConversationAccessService {
  constructor(private readonly services: CloudServices) {}
  conversationRecord(actor: Actor, conversationId: string): ConversationRecord { const record = this.services.store.require<ConversationRecord>('conversation', conversationId); this.services.auth.authorize(actor, record.summary.projectId); return record; }

  workingSets(actor: Actor, conversationId: string): WorkingSets {
    const record = this.services.conversationRecord(actor, conversationId);
    return new WorkingSets(this.services.store, conversationId, entry => {
      if (entry.target) this.services.validateTarget(actor, record.summary.projectId, entry.target);
      if (entry.outputTarget) {
        this.services.validateTarget(actor, record.summary.projectId, entry.outputTarget);
        const output = entry.outputTarget.kind === 'host_handle' ? entry.outputTarget.metadata : entry.outputTarget.kind === 'host_selector' ? entry.outputTarget : null;
        const source = entry.target?.kind === 'host_handle' ? entry.target.metadata : entry.target?.kind === 'host_selector' ? entry.target : null;
        if (source?.targetKind !== 'Grasshopper' || output?.targetKind !== 'Rhino' || output.scope !== 'RhinoDocument' || entry.target?.deviceId !== entry.outputTarget.deviceId || source.hostInstanceId !== output.hostInstanceId) fail(400, 'rhino_output_invalid', 'validation', 'GH output must identify a Rhino document in the same host process.');
      }
      if (entry.artifactRef && this.services.artifacts.authorize(actor, entry.artifactRef).projectId !== record.summary.projectId) fail(403, 'artifact_forbidden', 'auth', 'Working-set artifact belongs to another project.');
    }, record.selectedTarget);
  }

  getWorkingSet(actor: Actor, conversationId: string): contracts.ConversationWorkingSet { return this.services.workingSets(actor, conversationId).read(); }

  updateWorkingSet(actor: Actor, conversationId: string, change: contracts.WorkingSetUpdate, insertion: 'implicit' | 'explicit' = 'explicit'): contracts.ConversationWorkingSet {
    const { next, resumed } = this.services.store.transaction(() => this.services.updateWorkingSetState(actor, conversationId, change, insertion));
    this.services.wakeInputWaiters(resumed); return next;
  }

  updateWorkingSetState(actor: Actor, conversationId: string, change: contracts.WorkingSetUpdate, insertion: 'implicit' | 'explicit' = 'explicit'): { next: contracts.ConversationWorkingSet; resumed: Array<{ runId: string; answers: InputAnswer[] }> } {
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'Only a user can change the working set.');
    const next = this.services.workingSets(actor, conversationId).update(change, insertion);
    const projectId = this.services.store.require<ConversationRecord>('conversation', conversationId).summary.projectId;
    for (const record of this.services.store.byProject<RunRecord>('run', projectId)) if (record.run.conversationId === conversationId) trackRunDocuments(this.services.store, record);
    return { next, resumed: this.services.supersedeWorkingSetWait(actor, conversationId, next.revision) };
  }

  wakeInputWaiters(resumed: Array<{ runId: string; answers: InputAnswer[] }>): void {
    for (const { runId, answers } of resumed) { const waiter = this.services.inputWaiters.get(runId); this.services.inputWaiters.delete(runId); waiter?.resolve(answers); }
  }

  supersedeWorkingSetWait(actor: Extract<Actor, { kind: 'user' }>, conversationId: string, revision: number): Array<{ runId: string; answers: InputAnswer[] }> {
    const resumed: Array<{ runId: string; answers: InputAnswer[] }> = [];
    for (const record of this.services.store.all<RunRecord>('run').filter(r => r.run.conversationId === conversationId && r.principalId === actor.principalId && r.workingSetProposalId && r.run.phase === 'waiting_input')) {
      const proposal = this.services.store.require<contracts.WorkingSetProposal>('working_set_proposal', record.workingSetProposalId!);
      if (proposal.change.expectedRevision === revision && proposal.status === 'pending') continue;
      const input = record.run.inputRequest!;
      const answers: InputAnswer[] = [{ questionId: 'working_set', kind: 'choice', optionId: proposal.status === 'accepted' ? 'accept' : 'reject' }];
      this.services.store.transaction(() => {
        if (proposal.status === 'pending') proposal.status = 'rejected'; this.services.store.put('working_set_proposal', proposal.proposalId, proposal);
        // The explicit replacement supersedes the old proposal. Persist its tool
        // answer so crash recovery cannot leave an unpaired waiting tool call.
        this.services.store.put('input_answer', record.run.runId + ':' + input.inputRequestId, { runId: record.run.runId, inputRequestId: input.inputRequestId, inputRevision: input.inputRevision, ...(record.inputToolCallId ? { toolCallId: record.inputToolCallId } : {}), answers, clientRequestId: 'scope:' + conversationId + ':' + revision, acceptedAt: now(), principalId: actor.principalId } satisfies InputAnswerRecord);
        input.status = 'answered'; input.inputRevision++; delete record.workingSetProposalId;
        record.run.phase = 'running'; this.services.saveRun(record);
      });
      resumed.push({ runId: record.run.runId, answers });
    }
    return resumed;
  }

  proposeWorkingSet(actor: Actor, conversationId: string, change: contracts.WorkingSetProposalRequest, source: 'user' | 'model' = 'user'): contracts.WorkingSetProposal {
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'Working-set proposals require a user conversation.');
    return this.services.workingSets(actor, conversationId).propose(change, actor.principalId, source);
  }

  decideWorkingSet(actor: Actor, conversationId: string, decision: contracts.WorkingSetDecision, finishWait = true): contracts.ConversationWorkingSet {
    if (actor.kind !== 'user') fail(403, 'user_required', 'auth', 'Only a user can decide a working-set proposal.');
    let resumed: Array<{ runId: string; answers: InputAnswer[] }> = [];
    const result = this.services.store.transaction(() => {
      const next = this.services.workingSets(actor, conversationId).decide(decision, actor.principalId);
      if (finishWait) resumed = this.services.supersedeWorkingSetWait(actor, conversationId, next.revision); return next;
    });
    for (const { runId, answers } of resumed) { const waiter = this.services.inputWaiters.get(runId); this.services.inputWaiters.delete(runId); waiter?.resolve(answers); }
    return result;
  }
}
