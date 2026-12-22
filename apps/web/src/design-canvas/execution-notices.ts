// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { executionNoticesText } from './execution-notices.text.js';
import { executionNoticeHeadline } from './execution-notice-copy.js';
import { createElement as h, useState } from 'react';
import type { ExecutionNotice, ExecutionNoticeAction, ExecutionNoticeActionResult, Run } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import { errorMessage } from './error-copy.js';

export const noticeHeadlineText = (notice: ExecutionNotice): string => executionNoticeHeadline(notice);
export const noticeActionLabel = (action: ExecutionNoticeAction): string => action.action === 'view_changes' ? executionNoticesText.viewChanges : action.label;
export function noticeResultMessage(result: ExecutionNoticeActionResult): string {
  if (result.action !== 'view_changes') return result.message;
  if (result.messageCode === 'notice_view_changes_failed') return executionNoticesText.notice_view_changes_failed(result.errorCode);
  if (result.messageCode === 'notice_action_not_dispatched_after_restart') return executionNoticesText.notice_action_not_dispatched_after_restart;
  if (result.messageCode) return result.message;
  if (result.state === 'running') return executionNoticesText.viewing;
  if (result.state === 'succeeded') return executionNoticesText.viewed;
  if (result.state === 'unknown') return executionNoticesText.resultUnknown;
  return result.message;
}

/** Applies a live `execution.notice` (or an action response) to its run; an older revision never replaces a newer one. */
export function mergeNotice<R extends Pick<Run, 'executionNotices'>>(run: R, notice: ExecutionNotice): R {
  const notices = run.executionNotices ?? [];
  const prior = notices.find(value => value.executionId === notice.executionId);
  if (prior && prior.revision > notice.revision) return run;
  return { ...run, executionNotices: prior ? notices.map(value => value.executionId === notice.executionId ? notice : value) : [...notices, notice] };
}

export const noticeKey = (notice: ExecutionNotice): string => `${notice.executionId}:${notice.kind}:${notice.headline}`;
/**
 * Notices of the area's current (latest) run, newest first and bounded; notices of earlier runs are returned separately
 * so a continuation does not repeat them. A dismissed notice stays hidden until it changes kind or headline.
 */
export function visibleNotices(runs: Run[], dismissed: ReadonlySet<string>, limit = 6): { current: { run: Run; notice: ExecutionNotice }[]; earlier: { run: Run; notice: ExecutionNotice }[] } {
  const latest = [...runs].sort((a, b) => a.acceptedAt.localeCompare(b.acceptedAt)).at(-1)?.runId;
  const all = runs.flatMap(run => (run.executionNotices ?? []).map(notice => ({ run, notice })))
    .filter(({ notice }) => !dismissed.has(noticeKey(notice)))
    .sort((a, b) => b.notice.createdAt.localeCompare(a.notice.createdAt));
  return { current: all.filter(value => value.run.runId === latest).slice(0, limit), earlier: all.filter(value => value.run.runId !== latest).slice(0, limit) };
}

/**
 * Live execution notice (yolo mode): says concretely what happened and offers only actions executable now. It never
 * blocks the task — the agent keeps working whether or not anything here is used — and can be dismissed.
 */
export function ExecutionNoticeCard({ controller, run, notice, onDismiss }: { controller: DesignCanvasController; run: Run; notice: ExecutionNotice; onDismiss(): void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const latest = notice.actionResults?.at(-1);
  const running = latest?.state === 'running';
  const act = (action: ExecutionNoticeAction): void => {
    if (busy || running) return; setBusy(true); setError('');
    void controller.noticeAction(run, notice.executionId, action.action)
      .catch(value => setError(value instanceof Error ? errorMessage(value) : executionNoticesText.failed))
      .finally(() => setBusy(false));
  };
  return h('section', { className: `design-execution-notice is-${notice.kind}`, role: 'status', 'aria-label': executionNoticesText.noticeLabel(notice.executionId.slice(0, 8)), 'data-notice-kind': notice.kind },
    h('p', { className: 'design-execution-notice-headline' }, noticeHeadlineText(notice)),
    notice.actions.length > 0 && h('div', { className: 'design-execution-notice-actions' }, ...notice.actions.map(action =>
      h('button', { key: action.action, type: 'button', disabled: busy || running, onClick: () => act(action) }, noticeActionLabel(action)))),
    latest && h('p', { className: `design-execution-notice-result is-${latest.state}`, role: latest.state === 'failed' ? 'alert' : 'status' },
      noticeResultMessage(latest) + (latest.modelDelivery === 'undelivered' ? executionNoticesText.undelivered : '')),
    error && h('p', { role: 'alert' }, error),
    h('button', { type: 'button', className: 'design-execution-notice-dismiss', 'aria-label': executionNoticesText.dismissLabel, onClick: onDismiss }, executionNoticesText.dismiss),
  );
}

export function ExecutionNoticeList({ controller, runs }: { controller: DesignCanvasController; runs: Run[] }) {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const { current, earlier } = visibleNotices(runs, dismissed);
  if (!current.length && !earlier.length) return null;
  const card = ({ run, notice }: { run: Run; notice: ExecutionNotice }) => h(ExecutionNoticeCard, { key: `${notice.executionId}:${notice.revision}`, controller, run, notice,
    onDismiss: () => setDismissed(value => new Set([...value, noticeKey(notice)])) });
  return h('div', { className: 'design-execution-notices', 'aria-label': executionNoticesText.notices, 'aria-live': 'polite' },
    ...current.map(card),
    earlier.length > 0 && h('details', { className: 'design-execution-notices-earlier' }, h('summary', {}, executionNoticesText.earlier(earlier.length)), ...earlier.map(card)));
}
