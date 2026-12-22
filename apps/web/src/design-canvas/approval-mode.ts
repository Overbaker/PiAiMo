// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { approvalModeText } from './approval-mode.text.js';
import type { DesignCanvasController } from './controller.js';
import type { CanvasAreaDraft, InputAnswer, InputQuestion, Run, TaskAction } from '@aimo/contracts/web';

/**
 * The composer's execution-mode choice (aimo-run-latency-economy D13): the four execution preferences plus YOLO,
 * which routes like automatic execution and lets the run confirm scope, paid generation and design assumptions itself.
 */
export const executionModeLabels = { auto: approvalModeText.auto, operation: approvalModeText.operation, csharp: approvalModeText.csharp, python: approvalModeText.python, yolo: approvalModeText.yolo } as const;
export type ExecutionMode = keyof typeof executionModeLabels;
export const executionModes = Object.keys(executionModeLabels) as ExecutionMode[];

/** Project approval wins over historical per-area drafts. */
export function executionModeOf(draft: Pick<CanvasAreaDraft, 'preference' | 'approvalMode'>, approvalMode: 'ask' | 'yolo' = 'ask'): ExecutionMode {
  return approvalMode === 'yolo' ? 'yolo' : draft.preference ?? 'auto';
}
/** Only execution routing remains in the draft; remove the obsolete approval override. */
export function withExecutionMode<T extends Pick<CanvasAreaDraft, 'preference' | 'approvalMode'>>(draft: T, mode: ExecutionMode): Omit<T, 'approvalMode'> {
  const { approvalMode: _obsolete, ...rest } = draft;
  return { ...rest, preference: mode === 'yolo' ? 'auto' : mode };
}

/** S2 supplies this controller interface; keep the integration local while streams merge. */
export function projectApprovalSettings(controller: DesignCanvasController) {
  return controller as DesignCanvasController & {
    projectApprovalMode(): 'ask' | 'yolo';
    setProjectApprovalMode(mode: 'ask' | 'yolo'): Promise<void>;
  };
}

export async function setExecutionMode(controller: DesignCanvasController, areaId: string, mode: ExecutionMode): Promise<void> {
  await projectApprovalSettings(controller).setProjectApprovalMode(mode === 'yolo' ? 'yolo' : 'ask');
  await controller.edit(areaId, current => ({ ...current, draft: withExecutionMode(current.draft, mode) }));
}

/** A design question the run continued past with an assumption; the task keeps running (D16). */
export const nonBlocking = (action: Pick<TaskAction, 'blocking'>): boolean => action.blocking === false;
/** Open actions that make a person the next step: a non-blocking design question never does. */
export const blockingOpen = (action: Pick<TaskAction, 'status' | 'blocking'>): boolean => action.status === 'open' && !nonBlocking(action);

const answerLabel = (question: InputQuestion | undefined, answer: InputAnswer): string => {
  if (answer.kind === 'choice' && question?.kind === 'choice') return question.options.find(option => option.optionId === answer.optionId)?.label ?? answer.optionId;
  if (answer.kind === 'text') return answer.text;
  return '';
};
/** D17: the intent of the continuation a late answer starts after its run ended. */
export function deferredAnswerIntent(questions: readonly InputQuestion[], answers: readonly InputAnswer[]): string {
  const parts = answers.map(answer => { const question = questions.find(value => value.questionId === answer.questionId); return `设计问题「${question?.prompt ?? answer.questionId}」的答案：${answerLabel(question, answer)}`; }); // han-allow: Model-only continuation instruction; preserve the prompt language.
  return `${parts.join('；')}；按此调整前序结果`; // han-allow: Model-only continuation instruction; preserve the prompt language.
}
/** Whether the answer to this action can still reach its run, or must start a continuation instead. */
export const answerContinues = (run: Pick<Run, 'phase'> | undefined, action: Pick<TaskAction, 'blocking'>): boolean => nonBlocking(action) && run?.phase === 'terminal';
