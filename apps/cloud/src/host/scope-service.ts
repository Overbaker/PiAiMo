// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { canonicalJson, type ConversationWorkingSet, type TargetAddress, type ScopeDecisionSource } from '@aimo/contracts';
import { AimoScopeInputSchema, validateHostInput, type HostContext, type HostResult, type ScopeService, type ScopeResult, type ScopeProposal, type ScopeChange } from '@aimo/host-api';
import type { CloudServices } from '../services/index.js';
import type { Actor } from '../auth.js';
import { CloudError, type Store } from '../store.js';
import { WorkingSets } from '../working-set.js';
import type { HostAuthority } from './authorization.js';
import { ConversationGate, conversationKey, refusal, success } from './conversation-gate.js';
import { captureCommitFence, commitAfterAwait } from './commit-after-await.js';
import { targetIncarnation, targetReference } from './target-refs.js';
import { recordScopeDecision } from './scope-decisions.js';
import type { ScopeReviewer } from './scope-review.js';

interface StoredProposal {
  contextKey: string; principalId: string; expectedRevision: number; changes: ScopeChange[]; proposalId: string;
  state: 'pending' | 'accepted' | 'rejected';
  decisionSource?: ScopeDecisionSource;
}
// The resolver must accept only snapshot targets and targets created by this conversation.
export type ObservedScopeTargetResolver = (context: HostContext, targetRef: string) => Promise<HostResult<TargetAddress>>;
export interface ScopeQuestionBinding { proposalId: string; expectedScopeRevision: number }
export interface QuestionScopePort {
  binding(context: HostContext, input: ScopeQuestionBinding): HostResult<void>;
  prepareQuestionDecision(context: HostContext, input: ScopeQuestionBinding & { decision: 'accepted' | 'rejected' }): Promise<HostResult<() => ScopeResult>>;
  rebaseQuestion(context: HostContext, input: ScopeQuestionBinding): Promise<HostResult<ScopeQuestionBinding>>;
}
const reference = (target: TargetAddress) => targetReference(target.deviceId, targetIncarnation(target));
const view = (set: ConversationWorkingSet): ScopeResult => ({ revision: set.revision, ...(set.decisionSource ? { decisionSource: set.decisionSource } : {}),
  entries: set.entries.flatMap(entry => entry.target ? [{ targetRef: reference(entry.target),
    role: entry.role === 'edit' ? 'editable' as const : entry.role === 'output' ? 'output' as const : 'reference' as const }] : []) });

export class SessionScopeService implements ScopeService, QuestionScopePort {
  constructor(
    private readonly sessions: Pick<CloudServices, 'getWorkingSet' | 'updateWorkingSet' | 'proposeWorkingSet' | 'decideWorkingSet'>,
    private readonly store: Store,
    private readonly authority: HostAuthority,
    private readonly gate: ConversationGate,
    private readonly actor: (context: HostContext) => Actor,
    private readonly resolve: ObservedScopeTargetResolver,
    private readonly mode: (context: HostContext) => 'ask' | 'yolo',
    private readonly created: (context: HostContext, targetRef: string) => boolean,
    private readonly decisionAuthorized: (context: HostContext, input: { proposalId: string; expectedRevision: number; decision: 'accepted' | 'rejected' }) => boolean = () => false,
    private readonly observed: (context: HostContext, targetRef: string) => boolean | Promise<boolean> = async (context, ref) => (await resolve(context, ref)).ok,
    private readonly review?: ScopeReviewer,
  ) {}

  async read(context: HostContext): Promise<HostResult<ScopeResult>> {
    return this.readCurrent(context);
  }

  readCurrent(context: HostContext): HostResult<ScopeResult> {
    const allowed = this.authority.authorize(context);
    return allowed.ok ? success(view(this.sessions.getWorkingSet(this.actor(context), context.conversationId))) : allowed;
  }

  propose(context: HostContext, input: { expectedRevision: number; changes: ScopeChange[] }): Promise<HostResult<ScopeProposal>> {
    return this.gate.run(context, () => this.proposeInGate(context, input));
  }

  private async proposeInGate(context: HostContext, input: { expectedRevision: number; changes: ScopeChange[] }, forceQuestion = false): Promise<HostResult<ScopeProposal>> {
    const fence = captureCommitFence(context, this.authority, this.gate, () => this.readCurrent(context));
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    try { validateHostInput(AimoScopeInputSchema, { action: 'propose', ...input }); }
    catch { return refusal('schema_invalid', 'Invalid scope proposal.'); }
    if (new Set(input.changes.map(change => change.targetRef)).size !== input.changes.length) return refusal('schema_invalid', 'Change each target only once per proposal.');
    const actor = this.actor(context);
    let before = this.sessions.getWorkingSet(actor, context.conversationId);
    if (before.revision !== input.expectedRevision) return this.stale(before.revision);
    let entries = structuredClone(before.entries);
    let reduced = structuredClone(before.entries);
    let reduction = true;
    const automatic = this.mode(context) === 'yolo';
    const expansions: { targetRef: string; target: TargetAddress }[] = [];
    for (const change of input.changes) {
      const prior = entries.find(entry => entry.target && reference(entry.target) === change.targetRef);
      if (change.op === 'remove') {
        entries = entries.filter(entry => entry !== prior);
        reduced = reduced.filter(entry => !entry.target || reference(entry.target) !== change.targetRef);
        continue;
      }
      const role = change.role === 'editable' ? 'edit' as const : change.role;
      const isReduction = !!prior && (role === 'reference' || role === prior.role);
      if (!isReduction && !await this.observed(context, change.targetRef) && !this.created(context, change.targetRef)) {
        return { ok: false, error: { code: 'target_unknown', message: 'Scope expansion requires a snapshot target or a target created by this conversation.' } };
      }
      const target = isReduction ? success(prior!.target!) : await this.resolve(context, change.targetRef);
      if (!target.ok) return target;
      if (!isReduction) {
        const access = this.authority.device(context, target.value.deviceId);
        if (!access.ok) return access;
        expansions.push({ targetRef: change.targetRef, target: target.value });
      }
      reduction &&= isReduction;
      if (prior) prior.role = role;
      else entries.push({ entryId: randomUUID(), target: target.value, role, label: change.targetRef, provenance: 'explicit' });
      if (isReduction) {
        const entry = reduced.find(entry => entry.target && reference(entry.target) === change.targetRef);
        if (entry) entry.role = role;
      }
    }
    let decisionSource: ScopeDecisionSource | undefined = reduction || automatic ? { source: 'yolo' } : undefined;
    if (!forceQuestion && !decisionSource && this.review) {
      try { decisionSource = await this.review(context, { changes: structuredClone(input.changes), current: structuredClone(before) }); }
      catch { /* An unavailable review leaves the proposal for the person. */ }
    }
    for (const expansion of expansions) {
      if (!await this.observed(context, expansion.targetRef) && !this.created(context, expansion.targetRef)) return { ok: false, error: { code: 'target_unknown', message: 'The proposed target is no longer observed.' } };
      const target = await this.resolve(context, expansion.targetRef);
      if (!target.ok) return target;
      if (targetIncarnation(target.value) !== targetIncarnation(expansion.target)) return { ok: false, error: { code: 'target_unknown', message: 'The proposed target changed before acceptance.' } };
      const access = this.authority.device(context, target.value.deviceId);
      if (!access.ok) return access;
    }
    const current = this.authority.authorize(context);
    if (!current.ok) return current;
    if (context.signal?.aborted) return refusal('aborted', 'Scope proposal was aborted.');
    const update = (rows: typeof entries) => ({ expectedRevision: before.revision, entries: rows, routingMode: before.routingMode, ...(before.deliveryMode === undefined ? {} : { deliveryMode: before.deliveryMode }) });
    const committed = commitAfterAwait(fence, () => this.store.transaction(() => {
      if (reduction && !forceQuestion) {
        const proposalId = randomUUID();
        const next = recordScopeDecision(this.store, context, proposalId, input.changes, before, this.reduce(context, before, entries), decisionSource!);
        return success({ proposalId, expectedRevision: before.revision, changes: structuredClone(input.changes), result: { ...view(next), decision: 'accepted' as const } });
      }
      if (JSON.stringify(reduced) !== JSON.stringify(before.entries)) {
        before = this.reduce(context, before, reduced);
        entries = entries.map(entry => {
          const current = before.entries.find(value => value.entryId === entry.entryId);
          if (!current) return entry;
          const { provenance: _old, ...left } = entry;
          const { provenance: _new, ...right } = current;
          return canonicalJson(left) === canonicalJson(right) ? current : entry;
        });
      }
      if (decisionSource && !forceQuestion) {
        const proposalId = randomUUID();
        const next = recordScopeDecision(this.store, context, proposalId, input.changes, before,
          this.sessions.updateWorkingSet(actor, context.conversationId, update(entries)), decisionSource);
        return success({ proposalId, expectedRevision: before.revision, changes: structuredClone(input.changes), result: { ...view(next), decision: 'accepted' as const } });
      }
      const proposal = this.sessions.proposeWorkingSet(actor, context.conversationId, { ...update(entries), reason: 'Requested host scope change' }, 'model');
      this.store.put('host_scope_proposal', proposal.proposalId, { contextKey: conversationKey(context), principalId: context.principalId,
        expectedRevision: before.revision, changes: structuredClone(input.changes), proposalId: proposal.proposalId, state: 'pending' } satisfies StoredProposal);
      const { decisionSource: _previousDecision, ...pendingScope } = view(before);
      return success({ proposalId: proposal.proposalId, expectedRevision: before.revision, changes: structuredClone(input.changes), result: { ...pendingScope, decision: 'pending_user' as const } });
    }), { scopeRevision: input.expectedRevision });
    return committed.ok ? committed.value : committed;
  }

  binding(context: HostContext, input: ScopeQuestionBinding): HostResult<void> {
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    const proposal = this.store.get<StoredProposal>('host_scope_proposal', input.proposalId);
    if (!proposal || proposal.contextKey !== conversationKey(context) || proposal.principalId !== context.principalId || proposal.state !== 'pending') {
      return refusal('unauthorized', 'Scope proposal access is not granted.');
    }
    const current = this.sessions.getWorkingSet(this.actor(context), context.conversationId);
    return input.expectedScopeRevision === proposal.expectedRevision && current.revision === input.expectedScopeRevision
      ? success(undefined) : this.stale(current.revision);
  }

  // Called by QuestionService inside the shared gate; invoke the returned change in its answer transaction.
  async prepareQuestionDecision(context: HostContext, input: ScopeQuestionBinding & { decision: 'accepted' | 'rejected' }): Promise<HostResult<() => ScopeResult>> {
    const fence = captureCommitFence(context, this.authority, this.gate, () => this.readCurrent(context));
    const bound = this.binding(context, input);
    if (!bound.ok) return bound;
    const proposal = this.store.get<StoredProposal>('host_scope_proposal', input.proposalId)!;
    if (input.decision === 'accepted') for (const change of proposal.changes.filter(change => change.op === 'add')) {
      if (!await this.observed(context, change.targetRef) && !this.created(context, change.targetRef)) return { ok: false, error: { code: 'target_unknown', message: 'The proposed target is no longer observed.' } };
      const target = await this.resolve(context, change.targetRef);
      if (!target.ok) return target;
      const access = this.authority.device(context, target.value.deviceId);
      if (!access.ok) return access;
    }
    const current = this.binding(context, input);
    if (!current.ok) return current;
    return success(() => {
      const ready = commitAfterAwait(fence, () => undefined, { scopeRevision: input.expectedScopeRevision });
      if (!ready.ok) throw new Error(ready.error.message);
      const check = this.binding(context, input);
      if (!check.ok) throw new Error(check.error.message);
      const before = this.sessions.getWorkingSet(this.actor(context), context.conversationId);
      let next = this.sessions.decideWorkingSet(this.actor(context), context.conversationId,
        { proposalId: input.proposalId, expectedRevision: input.expectedScopeRevision, accept: input.decision === 'accepted' }, false);
      if (input.decision === 'accepted') next = recordScopeDecision(this.store, context, proposal.proposalId, proposal.changes, before, next, { source: 'person' });
      else this.store.put('host_scope_proposal', proposal.proposalId, { ...proposal, state: input.decision });
      const { decisionSource, ...scope } = view(next);
      return { ...scope, decision: input.decision, ...(input.decision === 'accepted' && decisionSource ? { decisionSource } : {}) };
    });
  }

  // The caller owns the shared gate, so rebase never reacquires it.
  async rebaseQuestion(context: HostContext, input: ScopeQuestionBinding): Promise<HostResult<ScopeQuestionBinding>> {
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    const proposal = this.store.get<StoredProposal>('host_scope_proposal', input.proposalId);
    if (!proposal || proposal.contextKey !== conversationKey(context) || proposal.principalId !== context.principalId || proposal.state !== 'pending') return refusal('unauthorized', 'Scope proposal access is not granted.');
    const current = this.sessions.getWorkingSet(this.actor(context), context.conversationId);
    const result = await this.proposeInGate(context, { expectedRevision: current.revision, changes: proposal.changes }, true);
    return result.ok ? success({ proposalId: result.value.proposalId, expectedScopeRevision: result.value.expectedRevision }) : result;
  }

  apply(context: HostContext, input: { proposalId: string; expectedRevision: number; decision: 'accepted' | 'rejected' }): Promise<HostResult<ScopeResult>> {
    return this.gate.run(context, async () => {
      const allowed = this.authority.authorize(context);
      if (!allowed.ok) return allowed;
      if (!this.decisionAuthorized(context, input)) return refusal('unauthorized', 'A recorded user decision is required to apply this scope proposal.');
      const prepared = await this.prepareQuestionDecision(context, { proposalId: input.proposalId, expectedScopeRevision: input.expectedRevision, decision: input.decision });
      return prepared.ok ? this.store.transaction(() => success(prepared.value())) : prepared;
    });
  }

  private reduce(context: HostContext, before: ConversationWorkingSet, entries: ConversationWorkingSet['entries']): ConversationWorkingSet {
    const update = { expectedRevision: before.revision, entries, routingMode: before.routingMode,
      ...(before.deliveryMode === undefined ? {} : { deliveryMode: before.deliveryMode }) };
    try { return this.sessions.updateWorkingSet(this.actor(context), context.conversationId, update); }
    catch (error) {
      if (!(error instanceof CloudError) || !['target_not_observed', 'device_forbidden', 'device_revoked'].includes(error.error.code)) throw error;
      const allowed = this.authority.authorize(context);
      if (!allowed.ok) throw error;
    }
    const working = new WorkingSets(this.store, context.conversationId, entry => {
      const previous = before.entries.find(value => value.entryId === entry.entryId);
      if (!previous || entry.role !== 'reference' || canonicalJson({ ...previous, role: entry.role }) !== canonicalJson(entry)) {
        throw new Error('A scope reduction cannot add or change a resource.');
      }
    });
    return working.update(update);
  }

  private stale<T>(currentRevision: number): HostResult<T> {
    return { ok: false, error: { code: 'scope_stale', message: 'Scope changed before the proposal decision.', currentRevision } };
  }
}
