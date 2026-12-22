// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CanvasAuthorKind } from './annotation-layer.js';
import { rowsText } from './rows.text.js';
import { AdvisoryReviewControls } from './advisory-reviews.js';
import { createElement as h, useSyncExternalStore } from 'react';
import type { Run } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import { executionSettled } from './conversation-view.js';

/** Host controls live only in the device popover. */
export function HostSnapshotControls({ controller, conversationId }: { controller: DesignCanvasController; conversationId: string }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const view = state.conversationViews?.[conversationId];
  if (!view || view.runtime !== 'durable-1') return null;
  return h('div', { className: 'durable-snapshot-controls' },
    h('button', { type: 'button', disabled: view.frozen || view.refreshing, onClick: () => { void controller.refreshHost(conversationId); } }, view.refreshing ? rowsText.refreshingHost : rowsText.refreshHost),
    h('span', {}, rowsText.snapshotTime, ': ', view.snapshot?.observedAt ? h('time', { dateTime: view.snapshot.observedAt }, view.snapshot.observedAt) : rowsText.noSnapshot),
    view.refreshError && h('p', { role: 'alert' }, view.refreshError));
}

/** Executions belong to the current run, so an older card cannot cancel a newer run. */
/** `compact`: the card's status pill already states the turn state, so only time and cancellation remain. */
export function RunExecutionControls({ controller, run, compact = false }: { controller: DesignCanvasController; run: Run; compact?: boolean }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const view = state.conversationViews?.[run.conversationId];
  if (!view || view.runtime !== 'durable-1') return null;
  const latest = state.runs.filter(value => value.conversationId === run.conversationId).sort((a, b) => Date.parse(b.acceptedAt) - Date.parse(a.acceptedAt))[0];
  const ids = new Set(run.executionSummaries.map(value => value.executionId));
  return h('span', { className: 'task-execution-controls', 'aria-label': rowsText.progress },
    ...Object.entries(view.executions).filter(([id]) => ids.has(id) || latest?.runId === run.runId && run.phase !== 'terminal').map(([id, execution]) => execution.progress && h('span', { key: id, className: 'durable-execution-progress', 'data-execution-id': id },
      !compact && h('span', {}, executionSettled(execution.progress) ? rowsText.ended : execution.progress.stage === 'unknown' ? rowsText.verification : rowsText.running),
      h('span', {}, `${Math.floor(execution.progress.elapsedMs / 1000)} s`),
      !executionSettled(execution.progress) && h('button', { type: 'button', disabled: view.frozen || execution.cancelling || !!execution.cancelState, onClick: () => { void controller.cancelHostExecution(run.conversationId, id); } }, execution.cancelState ? rowsText.cancellationRequested : rowsText.cancelExecution),
      execution.error && h('span', { role: 'alert' }, execution.error))));
}

/** This component is mounted only after a task log opens. */
export function ConversationControls({ controller, conversationId }: { controller: DesignCanvasController; conversationId: string }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot), view = state.conversationViews?.[conversationId];
  if (view?.unavailable) return h('p', { role: 'alert' }, view.unavailable);
  return view?.extensions?.includes('advisory-sidecar') ? h(AdvisoryReviewControls, { api: controller.api, conversationId, frozen: view.frozen }) : null;
}


/** The same author chip is used on marks, decisions and confirmations. */
export function CanvasAuthorChip({ author, pending = false, label, title, busy = false, disabled = false, onConfirm }: { author: CanvasAuthorKind; pending?: boolean; label?: string; title?: string; busy?: boolean; disabled?: boolean; onConfirm?: () => void }) {
  const text = pending ? label ?? rowsText.aiSuggestion : label ?? (author === 'agent' ? rowsText.aiAuthor : rowsText.humanAuthor);
  const props = { className: `canvas-author-chip is-${author}${pending ? ' is-proposed' : ''}`, 'data-author': author, ...(title ? { title } : {}) };
  return pending && onConfirm ? h('button', { ...props, type: 'button', disabled: busy || disabled, 'aria-busy': busy, onClick: (event: React.MouseEvent) => { event.stopPropagation(); onConfirm(); } }, text)
    : h('span', props, text);
}
