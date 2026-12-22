// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@aimo/contracts';
import type { ApprovalMode, ApprovalResolution, InputAnswer, InputQuestion, Project, RunIntent } from '@aimo/contracts';
import type { Store } from './store.js';
import type { AnchorAuthor } from './anchor-entities.js';
import { fail, now } from './store.js';

/**
 * Run approval mode (aimo-run-latency-economy D12–D18). `approvalMode` only decides whether a run waits for a
 * person's confirmation; it never changes execution routing, validation or the recoverable-model-workflow handling
 * of uncertain execution effects (that other "yolo" is a separate policy and is not read here).
 */
export function approvalModeOf(frozenInput: Pick<RunIntent, 'approvalMode'> | undefined): ApprovalMode {
  return frozenInput?.approvalMode === 'yolo' ? 'yolo' : 'ask';
}

/** The frozen form of a run input: a missing mode is `ask`; the value never changes after acceptance. */
export function freezeApprovalMode<T extends Pick<RunIntent, 'approvalMode'>>(intent: T): T & { approvalMode: ApprovalMode } {
  return { ...intent, approvalMode: approvalModeOf(intent) };
}

/** Resolve once inside run acceptance; callers subsequently read only frozenInput. */
export function resolveApprovalMode(intent: RunIntent, settings: Project['settings']): { approvalMode: ApprovalMode; approvalResolution: ApprovalResolution } {
  return {
    approvalMode: intent.approvalMode ?? settings?.approvalMode ?? defaultApprovalMode(),
    approvalResolution: { source: intent.approvalMode !== undefined ? 'intent' : settings?.approvalMode !== undefined ? 'project' : 'default', projectSettingsRevision: settings?.revision ?? 0 },
  };
}

export function defaultApprovalMode(environment: NodeJS.ProcessEnv = process.env): ApprovalMode {
  return environment.AIMO_DEFAULT_APPROVAL_MODE === 'yolo' ? 'yolo' : 'ask';
}

export interface DeferredAssumption { questionId: string; kind: 'choice' | 'text'; prompt: string; optionId?: string; label?: string }
/** Whether a YOLO run may publish these questions without waiting: design choices and text, never a target choice (D16). */
export function deferrable(questions: readonly InputQuestion[]): boolean {
  return questions.length > 0 && questions.every(question => question.kind !== 'target');
}
/**
 * The non-blocking form of design questions: each choice states the option the run continues with, the model's
 * `defaultOptionId` when it names an offered option, else the first option. A model-supplied `assumedOptionId` is
 * never trusted; an unknown `defaultOptionId` is dropped.
 */
export function deferQuestions(questions: readonly InputQuestion[]): { questions: InputQuestion[]; assumed: DeferredAssumption[] } {
  const assumed: DeferredAssumption[] = [];
  const normalized = questions.map(question => {
    if (question.kind === 'target') fail(400, 'input_target_blocks', 'validation', 'Target questions always wait for the person.');
    if (question.kind === 'text') { assumed.push({ questionId: question.questionId, kind: 'text', prompt: question.prompt }); return structuredClone(question); }
    const { assumedOptionId: _ignored, defaultOptionId, ...rest } = structuredClone(question);
    const option = question.options.find(value => value.optionId === defaultOptionId) ?? question.options[0]!;
    assumed.push({ questionId: question.questionId, kind: 'choice', prompt: question.prompt, optionId: option.optionId, label: option.label });
    return { ...rest, ...(defaultOptionId === option.optionId ? { defaultOptionId } : {}), assumedOptionId: option.optionId } satisfies InputQuestion;
  });
  return { questions: normalized, assumed };
}
export const DEFERRED_GUIDANCE = 'Continue with the stated assumptions and say in your reply which ones you assumed. The run does not wait; if the person answers while this run is still working, the answer is injected once as an aimo.input-answer message before your next turn.';

/** A late answer to a non-blocking question, delivered once to the running model (D17). */
export interface DeferredInputAnswer { itemId: string; runId: string; inputRequestId: string; questions: InputQuestion[]; answers: InputAnswer[]; acceptedAt: string; deliveredAt?: string; author?: AnchorAuthor }
const BUCKET = 'deferred_input_answer';
export const INPUT_ANSWER_TYPE = 'aimo.input-answer';
export function deferredAnswerId(runId: string, inputRequestId: string): string { return 'input-answer:' + runId + ':' + inputRequestId; }
export function recordDeferredAnswer(store: Store, runId: string, inputRequestId: string, questions: readonly InputQuestion[], answers: readonly InputAnswer[], author?: AnchorAuthor): DeferredInputAnswer {
  const itemId = deferredAnswerId(runId, inputRequestId);
  const existing = store.get<DeferredInputAnswer>(BUCKET, itemId);
  if (existing) return existing;
  const value: DeferredInputAnswer = { itemId, runId, inputRequestId, questions: structuredClone([...questions]), answers: structuredClone([...answers]), acceptedAt: now(), ...(author ? { author } : {}) };
  store.put(BUCKET, itemId, value); return value;
}
function answerText(question: InputQuestion | undefined, answer: InputAnswer): Record<string, unknown> {
  if (answer.kind === 'choice' && question?.kind === 'choice') {
    const option = question.options.find(value => value.optionId === answer.optionId);
    const assumed = question.assumedOptionId ? question.options.find(value => value.optionId === question.assumedOptionId) : undefined;
    return { optionId: answer.optionId, label: option?.label ?? answer.optionId, ...(assumed ? { assumed: assumed.label, changed: assumed.optionId !== answer.optionId } : {}) };
  }
  if (answer.kind === 'text') return { text: answer.text, ...(answer.contextLabel ? { contextLabel: answer.contextLabel } : {}), ...(answer.mark ? { mark: answer.mark } : {}) };
  return { answer };
}
/** Undelivered late answers of a run as model notice items; the id names the exact content, so an item is sent once. */
export function deferredAnswerItems(store: Store, runId: string): { id: string; customType: typeof INPUT_ANSWER_TYPE; content: string }[] {
  return store.all<DeferredInputAnswer>(BUCKET).filter(value => value.runId === runId && !value.deliveredAt).sort((a, b) => a.acceptedAt.localeCompare(b.acceptedAt) || a.itemId.localeCompare(b.itemId)).map(value => {
    const answers = value.answers.map(answer => { const question = value.questions.find(q => q.questionId === answer.questionId); return { questionId: answer.questionId, prompt: question?.prompt ?? '', ...answerText(question, answer) }; });
    return { id: value.itemId, customType: INPUT_ANSWER_TYPE, content: canonicalJson({ id: value.itemId, inputRequestId: value.inputRequestId, answers, ...(value.author ? { author: value.author } : {}),
      guidance: value.author?.kind === 'agent' ? 'An agent applied this decision under yolo approval mode. This is not a human answer. Use the recorded choice; the person can override it.' : 'The person answered a design question you continued past with an assumption. Where the answer differs from your assumption, adjust the affected work before completing; otherwise continue.' }) };
  });
}
/** Marks delivery from the durable transcript entry; ids that are not late answers are ignored. */
export function markDeferredDelivered(store: Store, itemIds: readonly string[]): string[] {
  const rest: string[] = [];
  for (const itemId of itemIds) {
    const value = itemId.startsWith('input-answer:') ? store.get<DeferredInputAnswer>(BUCKET, itemId) : undefined;
    if (!itemId.startsWith('input-answer:')) { rest.push(itemId); continue; }
    if (value && !value.deliveredAt) store.put(BUCKET, itemId, { ...value, deliveredAt: now() });
  }
  return rest;
}
export function undeliveredDeferredAnswers(store: Store, runId: string): number {
  return store.all<DeferredInputAnswer>(BUCKET).filter(value => value.runId === runId && !value.deliveredAt).length;
}
