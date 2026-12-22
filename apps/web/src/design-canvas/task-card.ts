// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { TaskDeliveryStatus } from './task-delivery.js';
import { rowsText } from './rows.text.js';
import { ConversationControls, RunExecutionControls } from './conversation-controls.js';
import { TaskDetails } from './task-details.js';
import { canvasDecisions, rowComposition, runDetailTask, TaskOutputBar, type TaskOutputs } from './task-outputs.js';
import { taskOutputsText } from './task-outputs.text.js';
import { rowsText as taskCardText, rowsTextByLocale as taskCardTextByLocale } from './rows.text.js';
import { createElement as h, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DurableWorkerTasks } from './durable-workers.js';
import { TargetRecoveryPanel } from './target-recovery-panel.js';
import type { ArtifactRef, Conversation, Device, Run, VisualObligation, WorkerTaskSummary } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import { Elapsed } from './status-bar.js';
import { cacheHitRatio, lockNotice, packageModel, routedByLabel, runDevices, runStatus, type OpenDecision } from './run-status.js';
import { CanvasDecisionView, TaskActionView, WaitingQuestion } from './task-actions.js';
import { Progress } from '../ui/progress.js';
import { LocalAgentJobs } from './local-agent-jobs.js';
import { WorkflowRunCardLine } from './workflow-run-panel.js';
import { ContinuationFactsNotice } from './continuation-facts.js';
import { DocumentBadge } from './document-status.js';
import { actionErrorCopy, errorCopy, type ErrorCopy } from './error-copy.js';
import { targetMetadata } from '../target-presentation.js';
import { recallSummary } from '../experience-libraries.js';
import { attachedAnchorArtifacts, assetLinkageText } from './asset-linkage.js';
import { anchorDisplayTitle, useAnchorContents } from './dialogue-dock.js';
import { attentionText } from './attention.text.js';

const packageStateLabel: Record<WorkerTaskSummary['state'], string> = { queued: taskCardText.queued, running: taskCardText.running, succeeded: taskCardText.succeeded, failed: taskCardText.failed, cancelled: taskCardText.cancelled, timed_out: taskCardText.timedOut, interrupted: taskCardText.interrupted };
/** The newest image the run produced, which a mark answer on its card is drawn over. */
export function latestRunImage(run: Run, artifacts: DesignCanvasController['state']['artifacts']): ArtifactRef | undefined {
  for (const ref of [...(run.deliverableRefs ?? []), ...run.artifactRefs].reverse()) {
    const artifact = artifacts.find(value => value.artifactId === ref.artifactId && value.version === ref.version);
    if (artifact?.availability === 'available' && artifact.mediaType.startsWith('image/')) return { artifactId: ref.artifactId, version: ref.version };
  }
  return undefined;
}
const tokens = (value: number): string => value >= 10_000 ? `${Math.round(value / 1000)}k` : String(value);

function TaskAnchorAttachment({ controller, run }: { controller: DesignCanvasController; run: Run }) {
  const contents = useAnchorContents(controller), anchors = attachedAnchorArtifacts(run, controller.state.artifacts);
  if (!anchors.length) return null;
  const titles = anchors.map(artifact => anchorDisplayTitle(artifact, contents));
  return h('span', { className: 'task-card-anchor-chip', title: titles.join(assetLinkageText.listSeparator) }, assetLinkageText.attached(assetLinkageText.more(titles[0]!, titles.length)));
}

/** Run detail on its card: status, current step, device and usage, per-package model, and the decisions it waits on. */
export function TaskCardLog({ controller, run, devices, decisions }: { controller: DesignCanvasController; run: Run; devices: Device[]; decisions: OpenDecision[] }) {
  useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const status = runStatus(run), step = status.step, device = runDevices(run, devices).find(value => value.deviceId === (run.selectedTarget ?? run.frozenInput.selectedTarget)?.deviceId);
  const target = run.selectedTarget ?? run.frozenInput.selectedTarget, metadata = target && targetMetadata(target);
  const document = target && metadata && 'documentId' in metadata ? controller.state.resources.find(resource => {
    const live = resource.liveDocument ?? resource.documentStatus?.lastLiveDocument;
    return !resource.trashedAt && resource.documentStatus && live?.deviceId === target.deviceId && live.hostInstanceId === metadata.hostInstanceId && live.targetKind === metadata.targetKind && live.documentId === metadata.documentId;
  }) : undefined;
  const durable = controller.state.conversationViews?.[run.conversationId]?.runtime === 'durable-1';
  const packages = controller.featureEnabled('workers') && !durable ? run.workerTasks ?? [] : [];
  // Runs have no token ceiling, so usage is shown as spent tokens and cost only.
  const usage = packages.reduce((total, task) => total + task.usage.input + task.usage.cacheRead + task.usage.output, 0);
  const priced = packages.filter(task => task.usage.cost !== null), cost = priced.reduce((total, task) => total + (task.usage.cost ?? 0), 0);
  const done = run.taskPlan?.steps.filter(value => value.kind !== 'group' && value.status === 'completed').length ?? 0;
  // Evidence of automatic recall: which library entries this run referenced (experience libraries D5/D8).
  const recalled = recallSummary(run);
  return h('div', { className: 'design-task-card-body' },
    h(TaskAnchorAttachment, { controller, run }),
    document && h(DocumentBadge, { resource: document }),
    h(TaskDeliveryStatus, { run }),

    step && h(Progress, { className: 'task-card-progress', value: done, max: step.count, 'aria-label': taskCardText.stepProgress }),
    h(TargetRecoveryPanel, { controller, run }),
    h(ContinuationFactsNotice, { run, controller }),
    lockNotice(run) && h('p', { className: 'task-card-lock card-detail', role: 'note' }, lockNotice(run)),
    h(WaitingQuestion, { run }),
    controller.featureEnabled('design-workflows') && h(WorkflowRunCardLine, { controller, runId: run.runId }),
    controller.featureEnabled('experience-memory') && recalled && h('p', { className: 'task-card-recall card-detail', 'data-testid': 'task-card-recall', title: recalled.title, role: 'note' }, recalled.label),
    h('div', { className: 'task-card-meta card-detail' },
      device && h('span', {}, device.displayName),
      run.phase !== 'terminal' && status.startedAt !== undefined && h(Elapsed, { since: status.startedAt }),
      usage > 0 && h('span', { title: taskCardText.tokenHint }, taskCardText.tokenCount(tokens(usage))),
      priced.length > 0 && h('span', { title: priced.length < packages.length ? taskCardText.partialCost : taskCardText.modelCost }, taskCardText.cost(cost < .01 ? cost.toFixed(4) : cost.toFixed(2), priced.length < packages.length)),
    ),
    controller.featureEnabled('workers') && durable && h(DurableWorkerTasks, { controller, conversationId: run.conversationId, runId: run.runId }),
    h(LocalAgentJobs, { api: controller.api, run }),
    packages.length > 0 && h('ul', { className: 'task-card-packages card-detail', 'aria-label': taskCardText.workers }, ...packages.map(task => {
      const ratio = cacheHitRatio(task.usage, task.cacheHitRatio), tier = task.tier === 'fast' ? taskCardText.fast : task.tier === 'strong' ? taskCardText.strong : undefined;
      const routing = task.routedBy ? routedByLabel[task.routedBy] : undefined;
      return h('li', { key: task.taskId, title: [task.purpose, routing].filter(Boolean).join(' · '), 'aria-label': taskCardText.workerLabel(task.purpose || taskCardText.workers, packageModel(task), tier, routing, packageStateLabel[task.state], ratio) },
        h('span', { className: `task-package-state is-${task.state}`, 'aria-hidden': true }),
        tier && h('span', { className: `task-package-tier is-${task.tier}`, 'aria-hidden': true }, tier),
        h('span', { className: 'task-package-model' }, packageModel(task)),
        h('small', {}, ratio === undefined ? taskCardText.noCache : taskCardText.cacheRatio(ratio)));
    })),

  );
}

/** The action layer's ⋯ menu: everything the card can do besides its outputs and log. */
export interface TaskCardMenu { onExpand?: () => void; continueThread?: { label: string; action: () => void } }

/**
 * Three layers (ui-hierarchy D16): the original intent is the card title; one status layer (one state pill,
 * elapsed time and decisions; the sentence is the person's, so no AI mark); one action layer (outputs, log, ⋯). Interjections hang under the title while live.
 */
export function TaskCardBody({ controller, run, devices, decisions, outputs, onShowOutputs, menu, placementId, basisChanged = false }: { controller: DesignCanvasController; run: Run; devices: Device[]; decisions: OpenDecision[]; outputs?: TaskOutputs; onShowOutputs?: () => void; menu?: TaskCardMenu; /** The intent card copy, so a targeted log request opens only here. */ placementId?: string; /** A frozen input refers to an anchor that now needs review; nothing reruns by itself. */ basisChanged?: boolean }) {
  const messages = controller.messagesFor?.(run) ?? [], live = run.phase !== 'terminal';
  const rows = live ? controller.interjectionsFor?.(run) ?? [] : [];
  const anchored = attachedAnchorArtifacts(run, controller.state.artifacts).length > 0;
  const arranged = run.phase === 'terminal' && !!rowComposition(run, messages);
  return h('div', { className: 'design-task-card-body task-card-layers' },
    (anchored || rows.length > 0 || basisChanged) && h('div', { className: 'task-layer-notes' },
      anchored && h(TaskAnchorAttachment, { controller, run }),
      basisChanged && h('p', { className: 'task-basis-changed', role: 'note' }, attentionText.basisChanged),
      ...rows.map((row, index) => h('p', { key: index, className: 'task-interjection' }, interjectionText(row)))),
    h('div', { className: 'task-layer-status' },
      h(FailureNextStep, { key: run.runId, controller, run }),
      ...decisions.map(({ action }) => { const image = latestRunImage(run, controller.state.artifacts); return h('div', { key: action.actionId, className: 'task-decision' }, h('span', { className: 'task-decision-label' }, rowsText.decision), h(TaskActionView, { controller, runId: run.runId, action, compact: true, context: { title: run.frozenInput.intent.slice(0, 80), ...(image ? { image } : {}) } })); }),
      ...canvasDecisions(run, messages).map(decision => h(CanvasDecisionView, { key: decision.messageId, controller, decision }))),
    h('div', { className: 'task-layer-actions nodrag' },
      h(TaskOutputBar, { outputs, onShowOutputs: () => onShowOutputs?.() }),
      h(TaskLogDrawer, { controller, run, devices, placementId }),
      h(TaskCardMore, { controller, run, menu, arranged })));
}

const interjectionText = (row: { createdAt: string; text: string }): string => rowsText.interjectionLine(new Date(row.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }), row.text);

/** Rearrange, expand, cancel and thread switching: present but quiet until asked for. */
function TaskCardMore({ controller, run, menu, arranged = false }: { controller: DesignCanvasController; run: Run; menu?: TaskCardMenu; arranged?: boolean }) {
  const rearranging = !!controller.state.rearrangingRows?.includes(run.runId), stop = (event: React.MouseEvent) => event.stopPropagation();
  const close = (event: React.MouseEvent) => { stop(event); (event.currentTarget as HTMLElement).closest('details')?.removeAttribute('open'); };
  return h('details', { className: 'task-card-more nodrag' },
    h('summary', { title: rowsText.moreActions, 'aria-label': rowsText.moreActions }, '⋯'),
    h('div', { className: 'task-card-more-menu', role: 'menu' },
      run.phase === 'terminal' && h('button', { type: 'button', role: 'menuitem', className: 'task-card-rearrange', ...(arranged ? { title: rowsText.arranged } : {}), disabled: rearranging, 'aria-busy': rearranging, onClick: (event: React.MouseEvent) => { close(event); void controller.rearrangeRow(run).catch(error => controller.report(error)); } }, rearranging ? rowsText.rearranging : rowsText.rearrange),
      menu?.onExpand && h('button', { type: 'button', role: 'menuitem', className: 'task-card-expand', title: taskOutputsText.expandHint, onClick: (event: React.MouseEvent) => { close(event); menu.onExpand?.(); } }, taskOutputsText.expand),
      menu?.continueThread && h('button', { type: 'button', role: 'menuitem', className: 'card-continue-thread', onClick: (event: React.MouseEvent) => { close(event); menu.continueThread?.action(); } }, menu.continueThread.label),
      run.phase !== 'terminal' && h('button', { type: 'button', role: 'menuitem', className: 'task-card-cancel', disabled: !!run.cancelSummary.requested, onClick: (event: React.MouseEvent) => { close(event); void controller.cancel(run.runId).catch(error => controller.report(error)); } }, run.cancelSummary.requested ? rowsText.cancellationRequested : rowsText.cancelRun)));
}

/** The log opens inside the card (same width); finished interjections move here. */
function TaskLogDrawer({ controller, run, devices, placementId }: { controller: DesignCanvasController; run: Run; devices: Device[]; placementId?: string }) {
  const [open, setOpen] = useState(false);
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  useEffect(() => {
    // Every mounted copy of the card sees the request; only the one that consumes it opens.
    if (state.openLogRunId === run.runId && controller.consumeOpenLog(run.runId, placementId)) setOpen(true);
  }, [controller, run.runId, placementId, state.openLogRunId]);
  const rows = run.phase === 'terminal' ? controller.interjectionsFor?.(run) ?? [] : [];
  return h('details', { className: 'task-card-log nodrag', open, onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => setOpen(event.currentTarget.open) },
    h('summary', {}, rowsText.log), open && h('div', { className: 'task-card-log-content' }, ...rows.map((row, index) => h('p', { key: `interjection:${index}`, className: 'task-interjection' }, interjectionText(row))), h(TaskCardLog, { controller, run, devices, decisions: [] }), h(ConversationControls, { controller, conversationId: run.conversationId }), h(TaskDetails, { controller, task: runDetailTask(run), defaultOpen: true })));
}

const blockerLabels = taskCardText.blockers;

export function failureNextStep(run: Run, obligations: VisualObligation[] = []): { label: string; intent: string; reason: string } | undefined {
  if (run.phase !== 'terminal' || run.targetRecovery?.status === 'history_only') return undefined;
  if (run.outcome === 'blocked') {
    const reason = [...new Set(run.blockers?.map(blocker => blockerLabels[blocker.blockedBy]) ?? [])].join(taskCardText.reasonSeparator) || run.error?.message || taskCardText.blocked;
    const intentReason = [...new Set(run.blockers?.map(blocker => taskCardTextByLocale.zh.blockers[blocker.blockedBy]) ?? [])].join('；') || run.error?.message || taskCardTextByLocale.zh.blocked; // han-allow: model-only instruction separator; preserve the prompt language.
    return { label: taskCardText.continue, reason, intent: `${intentReason}已解除，继续完成未完成部分。` }; // han-allow: Model-only continuation instruction; preserve the prompt language.
  }
  if (run.outcome !== 'failed') return undefined;
  const reason = run.error?.message ?? '';
  if ((run.completionRefusalCode ?? run.error?.code) === 'plan_incomplete') {
    const titles = run.taskPlan?.steps.filter(step => step.kind !== 'group' && step.status !== 'completed' && step.status !== 'skipped').map(step => step.title).join('、') || reason; // han-allow: model-only instruction separator; preserve the prompt language.
    return { label: taskCardText.continue, reason, intent: `继续完成未完成的步骤：${titles}；保留已有结果。` }; // han-allow: Model-only continuation instruction; preserve the prompt language.
  }
  if ((run.completionRefusalCode ?? run.error?.code) === 'visual_review_required') {
    const differences = obligations.filter(value => value.state !== 'passed' && value.state !== 'waived').flatMap(value => value.reviews.at(-1)?.differences ?? []).join('；') || reason; // han-allow: model-only instruction separator; preserve the prompt language.
    return { label: taskCardText.correct, reason, intent: `按视觉核验意见修正：${differences}；修正后重新核验。` }; // han-allow: Model-only continuation instruction; preserve the prompt language.
  }
  // Every other failure (blocker_unverified, an interrupted model response, …) keeps its plan and results too;
  // without a button the card was a dead end (runs 052c6fdf, 69455bda).
  return { label: taskCardText.continue, reason, intent: '继续完成未完成部分；保留已有结果和已确认的决定。' }; // han-allow: Model-only continuation instruction; preserve the prompt language.
}

/** Reuse the task-input submission path, which freezes previousRunId at acceptance. */
export async function continueFailedTask(controller: DesignCanvasController, run: Run): Promise<void> {
  let next = failureNextStep(run);
  if (!next) return;
  if ((run.completionRefusalCode ?? run.error?.code) === 'visual_review_required' && run.outcome !== 'blocked') {
    const conversation = await controller.api.request<Conversation>('getConversation', { params: { id: run.conversationId } });
    const latest = new Map<string, VisualObligation>();
    for (const message of conversation.messages) {
      if (message.runId === run.runId && message.visualObligation) latest.set(message.visualObligation.obligationId, message.visualObligation);
    }
    next = failureNextStep(run, [...latest.values()])!;
  }
  const holds = (area: DesignCanvasController['state']['areas'][number]) => area.placements.find(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === run.runId);
  const area = (controller.active && holds(controller.active) ? controller.active : undefined) ?? controller.state.areas.find(value => !!holds(value));
  const placement = area && holds(area);
  if (!area || !placement) throw new Error(taskCardText.taskMissing);
  if (controller.active?.areaId !== area.areaId) controller.selectArea(area.areaId);
  await controller.referenceTask(placement.placementId, area.areaId);
  // An area switch during the save must not send this intent to another task.
  if (controller.active?.areaId !== area.areaId || controller.active.draft.taskInput?.runId !== run.runId) throw new Error(taskCardText.inputChanged);
  await controller.submit(next.intent);
}

/** One live status; superseded explanations remain available without competing alerts. */
export function TaskCardStatus({ run, actionError, continued = false, busy = false, onContinue, onRefresh, controller, interjected = false }: { controller?: DesignCanvasController; interjected?: boolean; run: Run; actionError?: ErrorCopy; continued?: boolean; busy?: boolean; onContinue?: () => void; onRefresh?: () => void }) {
  const lastActionError = actionError?.line ?? '';
  const status = runStatus(run), next = failureNextStep(run), step = status.step;
  const reason = next?.reason || (run.phase === 'terminal' ? run.error?.message : undefined);
  const terminal = reason ? errorCopy(run.outcome === 'blocked' && run.blockers?.length ? undefined : run.error?.code, reason).line : undefined;
  const current = lastActionError || (continued ? taskCardText.continued : terminal);
  const history = [...new Set([terminal, run.error?.message].filter((value): value is string => !!value && value !== current))];
  return h('section', { className: 'task-card-next-step' },
    h('p', { className: 'task-card-status', role: lastActionError ? 'alert' : 'status' },
      h('span', { className: `task-status-chip is-${status.state}` }, status.label),
      run.phase !== 'terminal' && interjected && h('span', { className: 'task-interjection-received' }, rowsText.interjectionReceived),
      controller && h(RunExecutionControls, { controller, run, compact: true }),
      current ? h('span', { className: 'task-card-reason' }, current) : step && h('span', { className: 'task-card-step', title: step.title }, taskCardText.step(step.index, step.count, step.title))),
    // A refused continuation offers its own remedy first; repeating Continue would resend the same refused request.
    actionError && actionError.action !== taskCardText.continue ? h('button', { type: 'button', disabled: busy, onClick: onRefresh }, actionError.action)
      : next && !continued && h('button', { type: 'button', disabled: busy, onClick: onContinue }, next.label),
    history.length > 0 && h('details', { className: 'task-card-history card-detail' },
      h('summary', {}, taskCardText.history), ...history.map(line => h('p', { key: line }, line))));
}

function FailureNextStep({ controller, run }: { controller: DesignCanvasController; run: Run }) {
  const [busy, setBusy] = useState(false), [actionError, setActionError] = useState<ErrorCopy>();
  const pending = useRef(false);
  // Forks leave this task unfinished; only a continuation replaces its next action.
  const continued = controller.state.runs.some(value => value.continuationOfRunId === run.runId);
  const act = (work: () => Promise<unknown>, onError: (error: unknown) => void) => {
    if (pending.current) return;
    pending.current = true; setBusy(true);
    void work().then(() => setActionError(undefined), onError).finally(() => { pending.current = false; setBusy(false); });
  };
  return h(TaskCardStatus, { controller, interjected: (controller.interjectionsFor?.(run).length ?? 0) > 0, run, actionError, continued, busy: busy || controller.state.busy,
    onContinue: () => act(() => continueFailedTask(controller, run), error => setActionError(actionErrorCopy(error))),
    onRefresh: () => act(() => controller.refreshDocuments(), error => setActionError(actionErrorCopy(error))) });
}
