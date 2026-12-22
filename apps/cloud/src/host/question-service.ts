// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { canonicalJson } from '@aimo/contracts';
import {
  AimoAskInputSchema, Type, validateHostInput, type AskInput, type AskResult, type HostContext, type HostResult,
  type QuestionAnswer, type QuestionService, type ConversationState, type StatusEvent,
} from '@aimo/host-api';
import type { Store } from '../store.js';
import type { HostAuthority } from './authorization.js';
import { ConversationGate, conversationKey, refusal, success } from './conversation-gate.js';
import type { QuestionScopePort, ScopeQuestionBinding } from './scope-service.js';
import { captureCommitFence, commitAfterAwait, type CommitFence } from './commit-after-await.js';

export interface HostQuestionRecord {
  designReviewScope?: import('../design-verification/host-human-review.js').HostDesignReviewScope;
  answeredAt?: string;
  requestId: string;
  revision: number;
  contextKey: string;
  principalId: string;
  questions: AskInput['questions'];
  bindings: Record<string, ScopeQuestionBinding>;
  blocking: boolean;
  state: 'open' | 'answered' | 'superseded';
  supersededBy?: string;
  answers?: QuestionAnswer[];
  delivery: 'pending' | 'delivered';
}
export interface QuestionConversationPort {
  // Both callbacks run inside the conversation gate and must not acquire it again.
  opened(context: HostContext, question: HostQuestionRecord): Promise<void>;
  // Deduplicate by `question-answer:<requestId>:<revision>` across process restarts.
  // resumeTool=true resumes a live blocking ask; otherwise inject a user input (blocking),
  // or steer/follow-up/passive entry according to status (assumable).
  deliver(context: HostContext, question: HostQuestionRecord, resumeTool: boolean): Promise<void>;
}
export interface QuestionAnswerDelivery {
  requestId: string;
  content: string;
  question: HostQuestionRecord;
  event?: StatusEvent;
}
export interface QuestionDurableBridge {
  status(context: HostContext): Promise<ConversationState>;
  publish(context: HostContext, question: HostQuestionRecord, event?: StatusEvent): Promise<void>;
  // resume/submit/write share one durable requestId marker, committed together with their effect.
  resume(context: HostContext, delivery: QuestionAnswerDelivery): Promise<void>;
  submit(context: HostContext, delivery: QuestionAnswerDelivery & { whenBusy: 'steer' }): Promise<void>;
  write(context: HostContext, delivery: QuestionAnswerDelivery): Promise<void>;
}

export function createQuestionConversationPort(bridge: QuestionDurableBridge, fenceFor: (context: HostContext) => CommitFence = context => captureCommitFence(context)): QuestionConversationPort {
  return {
    opened: (context, question) => bridge.publish(context, question, question.blocking ? 'blocking_ask_started' : undefined),
    async deliver(context, question, resumeTool) {
      const fence = fenceFor(context);
      const state = await bridge.status(context);
      const delivery: QuestionAnswerDelivery = { requestId: `question-answer:${question.requestId}:${question.revision}`,
        content: JSON.stringify({ requestId: question.requestId, revision: question.revision, answers: question.answers }), question };
      const committed = commitAfterAwait(fence, () => {
        if (question.blocking) {
          if (resumeTool && !['stopping', 'stopped', 'delivered'].includes(state)) {
            return bridge.resume(context, { ...delivery, event: 'blocking_question_answered' });
          } else return bridge.submit(context, { ...delivery, whenBusy: 'steer', event: 'user_input' });
        } else if (['stopping', 'stopped', 'delivered'].includes(state)) return bridge.write(context, delivery);
        else return bridge.submit(context, { ...delivery, whenBusy: 'steer', ...(state === 'idle' ? { event: 'user_input' as const } : {}) });
      }, { allowLocked: true });
      if (!committed.ok) throw new Error(committed.error.message);
      await committed.value;
    },
  };
}

interface QuestionIndex { revision: number; latest: Record<string, string> }
interface QuestionInvocation { requestId: string; digest: string }
const answerSchema = Type.Object({
  requestId: Type.String({ minLength: 1 }), expectedRevision: Type.Integer({ minimum: 1 }),
  answers: Type.Array(Type.Object({ id: Type.String({ minLength: 1 }), answer: Type.String() }, { additionalProperties: false }), { minItems: 1, maxItems: 4 }),
}, { additionalProperties: false });
const isBlocking = (input: AskInput) => input.questions.some(question => ['authorization', 'scope', 'target'].includes(question.kind));

export class SessionQuestionService implements QuestionService {
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly active = new Map<string, AbortSignal | undefined>();
  constructor(
    private readonly store: Pick<Store, 'get' | 'put' | 'all' | 'transaction'>,
    private readonly authority: HostAuthority,
    private readonly gate: ConversationGate,
    private readonly conversation: QuestionConversationPort,
    private readonly scope: QuestionScopePort,
    private readonly designReview?: (context:HostContext,input:AskInput)=>{input:AskInput;scope?:import('../design-verification/host-human-review.js').HostDesignReviewScope},
  ) {}

  async ask(context: HostContext, raw: AskInput, scopeBindings: Record<string, ScopeQuestionBinding> = {}): Promise<HostResult<AskResult>> {
    const fence = captureCommitFence(context, this.authority, this.gate);
    const started = await this.gate.run(context, async (): Promise<HostResult<HostQuestionRecord>> => {
      const allowed = this.authority.authorize(context);
      if (!allowed.ok) return allowed;
      let input: AskInput;
      try { input = validateHostInput<AskInput>(AimoAskInputSchema, raw); }
      catch { return refusal('schema_invalid', 'Invalid question request.'); }
      if (context.signal?.aborted) return refusal('aborted', 'Question request was aborted.');
      if (new Set(input.questions.map(question => question.id)).size !== input.questions.length) return refusal('schema_invalid', 'Question identifiers must be unique.');
      const invocationKey = context.questionIdentity ? canonicalJson([conversationKey(context), context.questionIdentity.taskId, context.questionIdentity.callId]) : undefined;
      const digest = canonicalJson({ input, scopeBindings });
      const invocation = invocationKey && this.store.get<QuestionInvocation>('host_question_call', invocationKey);
      if (invocation) {
        if (invocation.digest !== digest) return refusal('schema_invalid', 'Question invocation identity was reused with different questions.');
        let existing = this.read(context, invocation.requestId);
        while (existing.ok && existing.value.state === 'superseded' && existing.value.supersededBy) existing = this.read(context, existing.value.supersededBy);
        if (!existing.ok) return existing;
        if (existing.value.state === 'superseded') return refusal('schema_invalid', 'The question invocation was superseded.');
        if (existing.value.blocking) this.active.set(existing.value.requestId, context.signal);
        try {
          if (existing.value.state === 'open') await this.conversation.opened(context, existing.value);
          else if (existing.value.delivery === 'pending') await this.deliverInGate(context, existing.value);
        } catch (error) { this.active.delete(existing.value.requestId); throw error; }
        return existing;
      }
      let reviewScope: import('../design-verification/host-human-review.js').HostDesignReviewScope | undefined;
      if(input.questions.some(question=>question.designReview)){
        if(!this.designReview)return refusal('schema_invalid','Design review binding is unavailable.');
        try{const bound=this.designReview(context,input);input=bound.input;reviewScope=bound.scope;}catch{return refusal('schema_invalid','Design review must bind an accepted criterion and immutable sources.');}
      }
      const bindings: Record<string, ScopeQuestionBinding> = {};
      for (const question of input.questions) {
        if (question.kind === 'scope') {
          if ((question.proposalId === undefined) !== (question.expectedScopeRevision === undefined)) return refusal('schema_invalid', 'Scope binding fields must be supplied together.');
          const supplied = scopeBindings[question.id];
          if (supplied && question.proposalId !== undefined && (supplied.proposalId !== question.proposalId || supplied.expectedScopeRevision !== question.expectedScopeRevision)) return refusal('schema_invalid', 'Scope question bindings disagree.');
          const binding = supplied ?? (question.proposalId !== undefined && question.expectedScopeRevision !== undefined
            ? { proposalId: question.proposalId, expectedScopeRevision: question.expectedScopeRevision } : undefined);
          if (!binding) return refusal('schema_invalid', 'Scope questions require a proposal and expected scope revision.');
          const valid = this.scope.binding(context, binding);
          if (!valid.ok) return valid;
          bindings[question.id] = structuredClone(binding);
          question.options ??= ['accept', 'reject'];
          if (!question.options.includes('accept') || !question.options.includes('reject')) return refusal('schema_invalid', 'Scope questions must offer accept and reject.');
        } else if (scopeBindings[question.id]) return refusal('schema_invalid', 'Only scope questions may bind a scope proposal.');
        if (question.default !== undefined && question.options && !question.options.includes(question.default)) return refusal('schema_invalid', 'Question default must be an offered option.');
      }
      if (Object.keys(scopeBindings).some(id => !input.questions.some(question => question.id === id && question.kind === 'scope'))) return refusal('schema_invalid', 'Unknown scope question binding.');
      const key = conversationKey(context);
      const index = this.store.get<QuestionIndex>('host_question_index', key) ?? { revision: 0, latest: {} };
      const record: HostQuestionRecord = { requestId: randomUUID(), revision: index.revision + 1, contextKey: key, principalId: context.principalId,
        questions: input.questions, bindings, ...(reviewScope?{designReviewScope:reviewScope}:{}), blocking: isBlocking(input), state: 'open', delivery: 'pending' };
      const superseded: string[] = [];
      const committed = commitAfterAwait(fence, () => this.store.transaction(() => {
        for (const question of input.questions) {
          const oldId = index.latest[question.id];
          const old = oldId && this.store.get<HostQuestionRecord>('host_question', oldId);
          if (old && old.state === 'open') {
            old.state = 'superseded'; this.store.put('host_question', old.requestId, old); superseded.push(old.requestId);
          }
          index.latest[question.id] = record.requestId;
        }
        index.revision = record.revision;
        this.store.put('host_question_index', key, index);
        this.store.put('host_question', record.requestId, record);
        if (invocationKey) this.store.put('host_question_call', invocationKey, { requestId: record.requestId, digest } satisfies QuestionInvocation);
      }));
      if (!committed.ok) return committed;
      for (const id of superseded) this.notify(id);
      if (record.blocking) this.active.set(record.requestId, context.signal);
      try { await this.conversation.opened(context, record); }
      catch (error) { this.active.delete(record.requestId); throw error; }
      return success(record);
    });
    if (!started.ok) return started;
    if (!started.value.blocking) return success({ requestId: started.value.requestId, status: 'assumed',
      assumptions: started.value.questions.map(question => ({ id: question.id, answer: question.default ?? 'No information supplied; continue without assuming authorization or target binding.' })) });
    return this.wait(context, started.value.requestId);
  }

  answer(context: HostContext, input: { requestId: string; expectedRevision: number; answers: QuestionAnswer[] }): Promise<HostResult<void>> {
    return this.gate.run(context, () => this.answerInGate(context, input));
  }

  // Adapter for createHostServices, which already owns the same gate.
  async answerInGate(context: HostContext, raw: { requestId: string; expectedRevision: number; answers: QuestionAnswer[] }): Promise<HostResult<void>> {
    const fence = captureCommitFence(context, this.authority, this.gate);
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    let input: typeof raw;
    try { input = validateHostInput(answerSchema, raw); }
    catch { return refusal('schema_invalid', 'Invalid question answer.'); }
    const record = this.store.get<HostQuestionRecord>('host_question', input.requestId);
    if (!record || record.contextKey !== conversationKey(context) || record.principalId !== context.principalId) return refusal('unauthorized', 'Question access is not granted.');
    if (record.state !== 'open' || record.revision !== input.expectedRevision) return refusal('schema_invalid', 'Question revision is no longer open.');
    if (context.signal?.aborted) return refusal('aborted', 'Answer was aborted.');
    if (input.answers.length !== record.questions.length || new Set(input.answers.map(answer => answer.id)).size !== input.answers.length
      || input.answers.some(answer => !record.questions.some(question => question.id === answer.id && (!question.options || question.options.includes(answer.answer))))) {
      return refusal('schema_invalid', 'Answer every question once using an offered option where present.');
    }
    const decisions = new Map<string, { id: string; binding: ScopeQuestionBinding; answer: string }>();
    for (const [id, binding] of Object.entries(record.bindings)) {
      const answer = input.answers.find(answer => answer.id === id)!.answer;
      const previous = decisions.get(binding.proposalId);
      if (previous && (previous.answer !== answer || previous.binding.expectedScopeRevision !== binding.expectedScopeRevision)) return refusal('schema_invalid', 'Answers to the same scope proposal disagree.');
      decisions.set(binding.proposalId, { id, binding, answer });
    }
    if ([...decisions.values()].filter(decision => decision.answer === 'accept').length > 1) return refusal('schema_invalid', 'Competing scope proposals cannot be accepted together; combine their changes in one proposal.');
    const changes: (() => unknown)[] = [];
    for (const { id, binding } of [...decisions.values()].sort((left, right) => Number(left.answer === 'accept') - Number(right.answer === 'accept'))) {
      const answer = input.answers.find(answer => answer.id === id)!.answer;
      if (answer !== 'accept' && answer !== 'reject') return refusal('schema_invalid', 'Scope answers must accept or reject the bound proposal.');
      const prepared = await this.scope.prepareQuestionDecision(context, { ...binding, decision: answer === 'accept' ? 'accepted' : 'rejected' });
      if (!prepared.ok) {
        if (prepared.error.code !== 'scope_stale') return prepared;
        const rebased = await this.scope.rebaseQuestion(context, binding);
        if (!rebased.ok) return rebased;
        const next: HostQuestionRecord = { ...record, requestId: randomUUID(), revision: record.revision + 1,
          bindings: Object.fromEntries(Object.entries(record.bindings).map(([questionId, current]) => [questionId, current.proposalId === binding.proposalId ? rebased.value : current])), questions: record.questions.map(question => question.kind === 'scope' && record.bindings[question.id]?.proposalId === binding.proposalId
            ? { ...question, ...rebased.value } : question) };
        const committed = commitAfterAwait(fence, () => this.store.transaction(() => {
          this.store.put('host_question', record.requestId, { ...record, state: 'superseded', supersededBy: next.requestId });
          this.store.put('host_question', next.requestId, next);
          const index = this.store.get<QuestionIndex>('host_question_index', record.contextKey)!;
          index.revision = Math.max(index.revision + 1, next.revision); next.revision = index.revision;
          for (const question of next.questions) index.latest[question.id] = next.requestId;
          this.store.put('host_question', next.requestId, next);
          this.store.put('host_question_index', record.contextKey, index);
        }));
        if (!committed.ok) return committed;
        this.notify(record.requestId);
        await this.conversation.opened(context, next);
        return prepared;
      }
      changes.push(prepared.value);
    }
    const current = this.authority.authorize(context);
    if (!current.ok) return current;
    const committed = commitAfterAwait(fence, () => this.store.transaction(() => {
      for (const change of changes) change();
      record.state = 'answered'; record.answers = structuredClone(input.answers);
      if(record.designReviewScope)record.answeredAt=new Date().toISOString();
      this.store.put('host_question', record.requestId, record);
    }));
    if (!committed.ok) return committed;
    await this.deliverInGate(context, record);
    this.notify(record.requestId);
    return success(undefined);
  }

  async recover(context: HostContext): Promise<HostResult<void>> {
    return this.gate.run(context, async () => {
      const allowed = this.authority.authorize(context);
      if (!allowed.ok) return allowed;
      for (const record of this.store.all<HostQuestionRecord>('host_question').filter(record => record.contextKey === conversationKey(context) && record.principalId === context.principalId)) {
        if (record.state === 'answered' && record.delivery === 'pending') { await this.deliverInGate(context, record); this.notify(record.requestId); }
        else if (record.state === 'open') await this.conversation.opened(context, record);
      }
      return success(undefined);
    });
  }

  read(context: HostContext, requestId: string): HostResult<HostQuestionRecord> {
    const allowed = this.authority.authorize(context);
    if (!allowed.ok) return allowed;
    const record = this.store.get<HostQuestionRecord>('host_question', requestId);
    return record && record.contextKey === conversationKey(context) && record.principalId === context.principalId
      ? success(record) : refusal('unauthorized', 'Question access is not granted.');
  }

  private async deliverInGate(context: HostContext, record: HostQuestionRecord): Promise<void> {
    const fence = captureCommitFence(context, this.authority, this.gate);
    await this.conversation.deliver(context, record, record.blocking && this.active.has(record.requestId) && !this.active.get(record.requestId)?.aborted);
    const delivered = commitAfterAwait(fence, () => this.store.put('host_question', record.requestId, { ...record, delivery: 'delivered' }));
    if (!delivered.ok) throw new Error(delivered.error.message);
  }

  private wait(context: HostContext, requestId: string): Promise<HostResult<AskResult>> {
    return new Promise(resolve => {
      const listeners = this.waiters.get(requestId) ?? new Set<() => void>();
      const finish = (result: HostResult<AskResult>) => {
        this.active.delete(requestId);
        listeners.delete(check); if (!listeners.size) this.waiters.delete(requestId);
        context.signal?.removeEventListener('abort', abort); resolve(result);
      };
      const abort = () => finish(refusal('aborted', 'Blocking question wait was stopped; the question remains open.'));
      const check = () => {
        const record = this.read(context, requestId);
        if (!record.ok) finish(record);
        else if (record.value.state === 'superseded' && record.value.supersededBy) {
          this.active.delete(requestId); listeners.delete(check); if (!listeners.size) this.waiters.delete(requestId);
          context.signal?.removeEventListener('abort', abort);
          this.active.set(record.value.supersededBy, context.signal);
          void this.wait(context, record.value.supersededBy).then(resolve);
        } else if (record.value.state === 'superseded') finish(refusal('schema_invalid', 'Question was superseded.'));
        else if (record.value.state === 'answered' && record.value.delivery === 'delivered') finish(success({ answers: record.value.answers! }));
      };
      listeners.add(check); this.waiters.set(requestId, listeners);
      context.signal?.addEventListener('abort', abort, { once: true });
      if (context.signal?.aborted) abort(); else check();
    });
  }

  private notify(requestId: string): void { for (const listener of [...this.waiters.get(requestId) ?? []]) listener(); }
}
