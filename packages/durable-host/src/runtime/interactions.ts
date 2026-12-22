// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { defineDoc, type ConversationId, type Harness } from '@earendil-works/pi-durable';
import { nextStatus, type AskInput, type ConversationState, type HostContext, type QuestionAnswer, type StatusEvent } from '@aimo/host-api';
import { RuntimeStatus } from './documents.js';

type Question = { requestId: string; revision: number; blocking: boolean; state: string;
  questions: AskInput['questions']; answers?: QuestionAnswer[] };
export interface DurableQuestionDelivery { requestId: string; content: string; question: Question; event?: StatusEvent }
export const RuntimeQuestions = defineDoc<{ requests: Record<string, Question> }>({ checkpointWhen: () => false, kind: 'aimo.questions', version: 1,
  scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ requests: {} }) });
const AnswerDeliveries = defineDoc<{ requests: Record<string, { content: string; mode: 'resume' | 'submit' | 'write'; state: 'pending' | 'done' }> }>({ checkpointWhen: () => false,
  kind: 'aimo.question_deliveries', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ requests: {} }),
});

export function createDurableQuestionBridge(harness: Harness, conversationId: (logicalId: string) => ConversationId,
  writeContext: (context: HostContext) => typeof BACKGROUND_CONTEXT = () => BACKGROUND_CONTEXT) {
  const publish = async (context: HostContext, question: Question, event?: StatusEvent) => {
    const commitContext = writeContext(context);
    await harness.commit(async tx => {
      const id = conversationId(context.conversationId);
      const requests = await tx.doc(RuntimeQuestions, id);
      for (const previous of Object.values(requests.requests)) {
        if (previous.requestId !== question.requestId && previous.state === 'open'
          && previous.questions.some(old => question.questions.some(current => current.id === old.id))) previous.state = 'superseded';
      }
      requests.requests[question.requestId] = JSON.parse(JSON.stringify(question)) as Question;
      if (event) {
        const status = await tx.doc(RuntimeStatus, id);
        const state = nextStatus(status.state, event);
        if (state !== status.state) { status.state = state; status.revision++; }
      }
    }, commitContext);
  };
  const deliver = async (context: HostContext, delivery: DurableQuestionDelivery, mode: 'resume' | 'submit' | 'write') => {
    const commitContext = writeContext(context);
    const id = conversationId(context.conversationId);
    const before = await harness.commit(async tx => ({
      state: (await tx.doc(RuntimeStatus, id)).state,
      submission: await tx.submissionByRequest(id, delivery.requestId),
    }), commitContext);
    const passive = ['stopping', 'stopped', 'delivered'].includes(before.state);
    if (passive && before.submission?.status === 'queued') await harness.abortSubmission(before.submission.id, commitContext, id);
    const effect = await harness.commit(async tx => {
      const markers = await tx.doc(AnswerDeliveries, id);
      const previous = markers.requests[delivery.requestId];
      if (previous?.content !== undefined && previous.content !== delivery.content) throw new Error('Question answer identity conflicts with persisted content.');
      const submission = await tx.submissionByRequest(id, delivery.requestId);
      const withdrawn = passive && submission?.status === 'unanswered' && submission.entry === undefined;
      if (previous?.state === 'done' && !(previous.mode === 'submit' && withdrawn)) return false;
      const status = await tx.doc(RuntimeStatus, id);
      if (mode === 'submit' && ['stopping', 'stopped', 'delivered'].includes(status.state)) mode = 'write';
      if (submission && !withdrawn) { markers.requests[delivery.requestId] = { content: delivery.content, mode: 'submit', state: 'done' }; return false; }
      markers.requests[delivery.requestId] = { content: delivery.content, mode, state: mode === 'submit' ? 'pending' : 'done' };
      (await tx.doc(RuntimeQuestions, id)).requests[delivery.question.requestId] = JSON.parse(JSON.stringify(delivery.question)) as Question;
      if (mode === 'write') await tx.appendEntry(id, { kind: 'aimo.question-answer', data: { requestId: delivery.requestId },
        model: [{ role: 'user', content: delivery.content, timestamp: Date.now() }] });
      if (delivery.event && mode !== 'write') {
        const state = nextStatus(status.state, delivery.event);
        if (state !== status.state) { status.state = state; status.revision++; }
      }
      return mode === 'submit';
    }, commitContext);
    if (!effect) return;
    const conversation = await harness.conversation(id, BACKGROUND_CONTEXT);
    if (!conversation) throw new Error('Question conversation is missing.');
    await conversation.submit({ type: 'input', requestId: delivery.requestId, content: delivery.content, whenBusy: 'steer' }, commitContext);
    await harness.commit(async tx => { (await tx.doc(AnswerDeliveries, id)).requests[delivery.requestId]!.state = 'done'; }, commitContext);
  };
  return {
    async status(context: HostContext): Promise<ConversationState> {
      return (await harness.snapshot(RuntimeStatus, conversationId(context.conversationId), BACKGROUND_CONTEXT))?.state ?? 'idle';
    },
    publish,
    async recoverPassive(context: HostContext): Promise<void> {
      if (!['stopping', 'stopped', 'delivered'].includes(await this.status(context))) return;
      const id = conversationId(context.conversationId);
      const markers = await harness.snapshot(AnswerDeliveries, id, BACKGROUND_CONTEXT);
      const questions = await harness.snapshot(RuntimeQuestions, id, BACKGROUND_CONTEXT);
      for (const [requestId, record] of Object.entries(markers?.requests ?? {})) {
        if (record.mode !== 'submit') continue;
        const question = Object.values(questions?.requests ?? {}).find(question => requestId === `question-answer:${question.requestId}:${question.revision}`);
        if (question) await deliver(context, { requestId, content: record.content, question }, 'write');
      }
    },
    resume: (context: HostContext, delivery: DurableQuestionDelivery) => deliver(context, delivery, 'resume'),
    submit: (context: HostContext, delivery: DurableQuestionDelivery & { whenBusy: 'steer' }) => deliver(context, delivery, 'submit'),
    write: (context: HostContext, delivery: DurableQuestionDelivery) => deliver(context, delivery, 'write'),
  };
}
