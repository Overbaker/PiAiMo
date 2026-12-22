// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { rowsText } from './rows.text.js';
import { canvasAuthor } from './annotation-layer.js';
import { CanvasAuthorChip } from './conversation-controls.js';
import type { CanvasDecision } from './task-outputs.js';
import { interfaceError } from './interface-error.js';
import { taskActionsText } from './task-actions.text.js';
import { Button } from '../ui/button.js';
import { createElement as h, useEffect, useState, useSyncExternalStore } from 'react';
import type { ArtifactRef, InputAnswer, InputAnswerMark, InputQuestion, Run, TaskAction, TargetAddress } from '@aimo/contracts/web';
import { targetMetadata } from '../target-presentation.js';
import { ApiFailure } from '../api.js';
import type { DesignCanvasController } from './controller.js';
import { SketchPad } from './sketch-pad.js';
import { answerContinues, nonBlocking } from './approval-mode.js';

/** The card a decision is shown on: its title labels the answer, its image (if any) is what a mark answer is drawn over. */
export interface DecisionContext { title: string; image?: ArtifactRef }

/**
 * The text question a mark answer fills: the first text question, when every other question is optional.
 * A working-set proposal is decided by its options only.
 */
export function markQuestion(action: Pick<TaskAction, 'kind' | 'questions'>): Extract<InputQuestion, { kind: 'text' }> | undefined {
  if (action.kind === 'working_set') return undefined;
  const text = action.questions.find((question): question is Extract<InputQuestion, { kind: 'text' }> => question.kind === 'text');
  return text && action.questions.every(question => question === text || !question.required) ? text : undefined;
}

/** A mark answer: the uploaded sketch, the image it was drawn over and where, labelled with the card it came from. */
export function markAnswer(question: { questionId: string }, mark: InputAnswerMark, context?: DecisionContext, text = ''): [InputAnswer] {
  const label = context?.title.trim().slice(0, 256);
  return [{ questionId: question.questionId, kind: 'text', text, ...(label ? { contextLabel: label } : {}), mark }];
}

const targetLabel = (target: TargetAddress): string => {
  const metadata = targetMetadata(target);
  if (!metadata) return taskActionsText.localFile;
  const document = 'documentId' in metadata ? metadata.documentId.slice(0, 8) : metadata.scope;
  return taskActionsText.targetLabel(metadata.targetKind === 'Grasshopper' ? taskActionsText.gh : metadata.targetKind, target.deviceId.slice(0, 8), document);
};

export function TaskActionView({ controller, runId, action, compact = false, context, override = false }: { override?: boolean; controller: DesignCanvasController; runId: string; action: TaskAction; compact?: boolean; context?: DecisionContext }) {
  const [draft, setDraft] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), [error, setError] = useState('');
  // A saved sketch is kept until its answer is accepted, so a retry resends the same mark instead of uploading again.
  const [sketching, setSketching] = useState(false), [mark, setMark] = useState<InputAnswerMark>();
  // Every view of this decision reads the same device list, so a reauthorization shows everywhere.
  const devicesOf = () => controller.snapshot().devices, runsOf = () => controller.snapshot().runs;
  const devices = useSyncExternalStore(controller.subscribe, devicesOf, devicesOf);
  const runs = useSyncExternalStore(controller.subscribe, runsOf, runsOf);
  // D16/D17: a non-blocking design question leaves the task running; once its run ended, an answer continues the task.
  const [ended, setEnded] = useState(false);
  const deferred = nonBlocking(action), continues = !override && (ended || answerContinues(runs.find(run => run.runId === runId), action));
  useEffect(() => { if (action.targets.length) void controller.refreshDevices().catch(() => undefined); }, [action.actionId, action.revision, controller]);
  if (action.status !== 'open') return null;
  const decide = (answers: [InputAnswer, ...InputAnswer[]]): Promise<void> => {
    if (busy) return Promise.resolve(); setBusy(true); setError('');
    if (continues) return controller.continueWithAnswer(runId, action, answers).catch(value => { setError(interfaceError(value, taskActionsText.continueFailed)); throw value; }).finally(() => setBusy(false));
    return controller.decideTaskAction(runId, action, answers).catch(value => { if (deferred && value instanceof ApiFailure && value.detail.code === 'run_not_running') { setEnded(true); setError(taskActionsText.runEnded); throw value; } setError(interfaceError(value, taskActionsText.decisionFailed)); throw value; }).finally(() => setBusy(false));
  };
  const markable = continues ? undefined : markQuestion(action);
  const assumedLabel = (question: InputQuestion): string | undefined => question.kind === 'choice' && question.assumedOptionId ? question.options.find(option => option.optionId === question.assumedOptionId)?.label : undefined;
  const assumptions = deferred && action.questions.flatMap(question => { const label = assumedLabel(question); return label ? [h('small', { key: question.questionId, className: 'design-task-action-assumed' }, taskActionsText.assumed(label))] : []; });
  const answerMark = (value: InputAnswerMark): void => { void decide(markAnswer(markable!, value, context)).then(() => setMark(undefined), () => undefined); };
  if (sketching && markable) return h(SketchPad, {
    title: taskActionsText.markTitle(markable.prompt.slice(0, 60)),
    ...(context?.image ? { background: () => controller.previewUrl(context.image!) } : {}),
    save: async (image: Blob, marks: { region?: InputAnswerMark['region'] }) => {
      const artifactRef = await controller.uploadSketch(image, taskActionsText.markFilename(new Date().toISOString().replace(/[:.]/g, '-')), context?.image);
      const value: InputAnswerMark = { artifactRef, ...(context?.image ? { sourceArtifactRef: context.image } : {}), ...(context?.image && marks.region ? { region: marks.region } : {}) };
      setMark(value); answerMark(value);
    },
    close: () => setSketching(false),
  });
  const markControls = markable && h('div', { className: 'design-task-action-mark' },
    h(Button, { disabled: busy, title: context?.image ? taskActionsText.markImage : taskActionsText.markBlank, onClick: () => setSketching(true) }, taskActionsText.markAnswer),
    mark && error && h(Button, { disabled: busy, onClick: () => answerMark(mark) }, taskActionsText.resubmitMark));
  const decideForm = (answers: [InputAnswer, ...InputAnswer[]]): void => { void decide(answers).catch(() => undefined); };
  const singleTarget = action.questions.length === 1 && action.questions[0]!.kind === 'target' ? action.questions[0] : undefined;
  const questionControl = (question: InputQuestion) => {
    if (question.kind === 'text') return h('textarea', { key: question.questionId, 'aria-label': question.prompt, value: draft[question.questionId] ?? '', disabled: busy, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setDraft(value => ({ ...value, [question.questionId]: event.target.value })) });
    const values = question.kind === 'choice' ? question.options.map(option => [option.optionId, option.optionId === question.assumedOptionId && deferred ? taskActionsText.assumedOption(option.label) : option.label] as const) : question.targets.map((target, index) => [String(index), targetLabel(target)] as const);
    return h('select', { key: question.questionId, 'aria-label': question.prompt, value: draft[question.questionId] ?? '', disabled: busy, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setDraft(value => ({ ...value, [question.questionId]: event.target.value })) }, h('option', { value: '' }, question.prompt), ...values.map(([value, label]) => h('option', { key: value, value }, label)));
  };
  const answers = (): [InputAnswer, ...InputAnswer[]] | undefined => {
    const values: InputAnswer[] = [];
    for (const question of action.questions) {
      const value = draft[question.questionId] ?? '';
      if (!value && question.required) return undefined;
      if (!value) continue;
      if (question.kind === 'text') values.push({ questionId: question.questionId, kind: 'text', text: value });
      if (question.kind === 'choice') values.push({ questionId: question.questionId, kind: 'choice', optionId: value });
      if (question.kind === 'target') values.push({ questionId: question.questionId, kind: 'target', target: question.targets[Number(value)]! });
    }
    return values.length ? values as [InputAnswer, ...InputAnswer[]] : undefined;
  };
  const only = action.questions.length === 1 ? action.questions[0] : undefined;
  const proposal = action.kind === 'working_set' ? action.questions.find(question => question.kind === 'choice' && question.questionId === 'working_set') : only?.kind === 'choice' && !continues ? only : undefined;
  if (compact && only?.kind === 'text' && !deferred) return h('section', { className: 'design-task-action is-compact', 'data-action-id': action.actionId },
    h(CanvasAuthorChip, { author: canvasAuthor(action) }), h('strong', {}, action.title), h('p', {}, only.prompt),
    h('form', { onKeyDown: event => { if (shouldSubmitInlineAnswer(event)) { event.preventDefault(); const value = answers(); if (value && !busy) decideForm(value); } }, onSubmit: event => { event.preventDefault(); const value = answers(); if (value) decideForm(value); } }, questionControl(only), h('button', { type: 'submit', disabled: busy || !answers() }, taskActionsText.submitAnswer)),
    h(Button, { onClick: () => controller.answerInDock(runId, action, context?.title) }, taskActionsText.answerInInput),
    markControls,
    busy && h('span', { role: 'status' }, taskActionsText.processing), error && h('span', { role: 'alert' }, error));
  return h('section', { className: `design-task-action ${compact ? 'is-compact' : ''}`, 'data-action-id': action.actionId },
    h(CanvasAuthorChip, { author: canvasAuthor(action) }), h('strong', {}, action.title), h('p', {}, compact && only ? only.prompt : action.reason),
    deferred && h('p', { className: 'design-task-action-deferred', role: 'note' }, continues ? taskActionsText.continueHint : taskActionsText.deferredHint),
    assumptions,
    proposal?.kind === 'choice'
      ? h('div', { className: 'design-task-action-options', role: 'group', 'aria-label': proposal.prompt }, ...proposal.options.map(option => h(Button, { key: option.optionId, disabled: busy, onClick: () => decideForm([{ questionId: proposal.questionId, kind: 'choice', optionId: option.optionId }] as [InputAnswer, ...InputAnswer[]]) }, deferred && option.optionId === proposal.assumedOptionId ? taskActionsText.assumedOption(option.label) : option.label)))
      : singleTarget?.kind === 'target'
        ? h('div', { className: 'design-target-candidates', 'aria-label': taskActionsText.targets }, ...singleTarget.targets.map(target => { const device = devices.find(value => value.deviceId === target.deviceId), available = device?.connectionState === 'online'; return h('article', { key: JSON.stringify(target) }, h('strong', {}, targetLabel(target)), h('span', {}, available ? taskActionsText.available : device?.connectionState === 'revoked' ? taskActionsText.revoked : taskActionsText.offline), h('button', { disabled: busy || !available, onClick: () => decideForm([{ questionId: singleTarget.questionId, kind: 'target', target }] as [InputAnswer, ...InputAnswer[]]) }, taskActionsText.useDocument), device?.connectionState === 'revoked' && h('button', { disabled: busy, onClick: () => { setBusy(true); void controller.reauthorizeDevice(device.deviceId).then(() => controller.refreshDevices()).catch(value => setError(interfaceError(value, taskActionsText.reauthorizeFailed))).finally(() => setBusy(false)); } }, taskActionsText.reauthorize)); }))
      : h('form', { onKeyDown: event => { if (shouldSubmitInlineAnswer(event)) { event.preventDefault(); const value = answers(); if (value && !busy) decideForm(value); } }, onSubmit: event => { event.preventDefault(); const value = answers(); if (value) decideForm(value); } }, ...action.questions.map(questionControl), h('button', { type: 'submit', disabled: busy || !answers() }, continues ? taskActionsText.continueAnswer : only?.kind === 'text' ? taskActionsText.submitAnswer : taskActionsText.submitDecision)),
    proposal?.kind !== 'choice' && !singleTarget && markControls,
    busy && h('span', { role: 'status' }, taskActionsText.processing), error && h('span', { role: 'alert' }, error),
  );
}

/** Waiting is measured from the current input request, never from run acceptance. */
export function formatWaiting(createdAt: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(createdAt)) / 1000));
  const elapsed = Number.isFinite(seconds) ? seconds : 0;
  return taskActionsText.waiting(String(Math.floor(elapsed / 60)).padStart(2, '0'), String(elapsed % 60).padStart(2, '0'));
}

export function WaitingQuestion({ run }: { run?: Run }) {
  const request = run?.inputRequest;
  const waiting = run?.phase !== 'terminal' && request?.status === 'open' && request.blocking !== false;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!waiting) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waiting, request?.inputRequestId, request?.createdAt]);
  if (!waiting || !request) return null;
  return h('section', { className: 'task-waiting-question', 'aria-label': taskActionsText.waitingAnswer },
    ...request.questions.map(question => h('p', { key: question.questionId }, question.prompt)),
    h('span', { className: 'task-waiting-timer' }, formatWaiting(request.createdAt, now)));
}

/** Submit a deliberate shortcut only after IME composition has finished. */
export function shouldSubmitInlineAnswer(event: { key: string; ctrlKey: boolean; metaKey: boolean; nativeEvent: { isComposing: boolean } }): boolean {
  return event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing;
}


/** One decision presentation for human effects, pending AI suggestions and already applied AI effects. */
export function CanvasDecisionView({ controller, decision }: { controller: DesignCanvasController; decision: CanvasDecision }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [overriding, setOverriding] = useState(false);
  const pending = decision.status === 'suggested';
  const source = controller.state.runs.find(run => run.runId === decision.sourceRunId), view = source && controller.state.conversationViews?.[source.conversationId];
  const active = controller.conversationFor?.();
  const frozen = !!(view?.frozen || view?.unavailable || active?.frozen || active?.unavailable);
  const run = decision.kind === 'decide' ? controller.state.runs.find(run => run.runId === decision.runId) : undefined;
  const request = decision.kind === 'decide' && run?.inputRequest?.inputRequestId === decision.actionId ? run.inputRequest : undefined;
  const action = decision.kind === 'decide' ? run?.taskActions?.find(action => action.actionId === decision.actionId) ?? (request ? { actionId: decision.actionId, runId: decision.runId, revision: request.inputRevision, kind: 'input' as const, status: 'resolved' as const, title: rowsText.decision, reason: '', questions: request.questions, artifactRefs: [], targets: [], ...(request.blocking !== undefined ? { blocking: request.blocking } : {}) } : undefined) : undefined;
  const title = action?.title ?? (decision.kind === 'confirm_anchor' ? rowsText.anchorConfirmation : rowsText.decision);
  const confirm = () => {
    if (busy || frozen) return; setBusy(true); setError('');
    void controller.confirmCanvasDecision(decision).catch(error => setError(interfaceError(error, rowsText.actionFailed))).finally(() => setBusy(false));
  };
  return h('section', { className: `canvas-decision is-${decision.author}${pending ? ' is-proposed' : ' is-applied'} nodrag`, 'data-decision-id': decision.messageId },
    h(CanvasAuthorChip, { author: decision.author, pending, busy, disabled: frozen, ...(pending ? { onConfirm: confirm } : {}) }),
    h('span', {}, title),
    !pending && decision.author === 'agent' && action && h('button', { type: 'button', className: 'card-mini-btn', disabled: frozen, onClick: () => setOverriding(value => !value) }, rowsText.overrideDecision),
    overriding && action && decision.kind === 'decide' && h(TaskActionView, { controller, runId: decision.runId, action: { ...action, status: 'open' }, compact: true, override: true }),
    error && h('small', { role: 'alert' }, error));
}
