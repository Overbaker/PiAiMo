// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, useState } from 'react';
import { canonicalJson, type Run, type TargetAddress } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import { candidateLabel, documentLabel, recoveryText } from './target-recovery-text.js';
import { actionErrorCopy } from './error-copy.js';
import { documentTypeIcons } from './document-status.js';
import { Icon } from '../ui/icon.js';

const VISIBLE_CANDIDATES = 3, MAX_CANDIDATES = 8;

/** The previous document is gone: the card offers the current ones, a refresh and a history-only exit (D7). */
export function TargetRecoveryPanel({ controller, run }: { controller: DesignCanvasController; run: Run }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [open, setOpen] = useState(false), [expanded, setExpanded] = useState(false);
  const recovery = run.targetRecovery;
  if (!recovery) return null;
  if (recovery.status === 'rebound') {
    const chosen = recovery.candidates.find(candidate => recovery.resolvedTarget !== undefined && canonicalJson(candidate.target) === canonicalJson(recovery.resolvedTarget));
    return h('p', { className: 'task-card-recovery card-detail', role: 'status' }, recoveryText.rebound(chosen ? candidateLabel(chosen) : documentLabel({ target: recovery.resolvedTarget })));
  }
  if (recovery.status === 'history_only') return h('p', { className: 'task-card-recovery card-detail', role: 'status' }, recoveryText.historyDone());
  const act = (action: 'select' | 'refresh' | 'history_only', target?: TargetAddress) => {
    if (busy) return;
    setBusy(true); setError('');
    void controller.resolveTargetRecovery(run, action, target).catch(value => setError(actionErrorCopy(value).line)).finally(() => setBusy(false));
  };
  const previous = documentLabel({ ...recovery.previous, target: recovery.previousTarget });
  const candidates = recovery.candidates.slice(0, MAX_CANDIDATES);
  // document-lineage D9: the reopened original path is offered first; whether the file changed is the user's call.
  const original = candidates.find(candidate => candidate.match === 'same_path');
  // The list stays folded behind Other document so the card shows one decision at a time.
  const listed = !open ? [] : expanded ? candidates : candidates.slice(0, VISIBLE_CANDIDATES);
  const time = (value: string | undefined) => value ? new Date(value).toLocaleString() : undefined;
  const line = recovery.reason === 'device_offline' ? recoveryText.offline() : recovery.reason === 'rhino_output_not_ready' ? recoveryText.rhinoOutputUnavailable() : original ? recoveryText.samePathReopened() : candidates.length ? recoveryText.closedChooseOther() : recoveryText.closedOpenAndRefresh();
  const facts = original && recoveryText.fileFacts(original.fileInfo && 'mtime' in original.fileInfo ? time(original.fileInfo.mtime) : undefined, time(original.lastRecorded?.mtime), original.lastRecorded && recoveryText.source(original.lastRecorded.source));
  return h('section', { className: 'design-task-recovery task-card-target-recovery nodrag', 'aria-label': recoveryText.chooseCurrent() },
    h('p', { className: 'task-card-status', role: 'status' },
      h(Icon, { name: documentTypeIcons[recovery.previous.hostKind], label: recovery.previous.hostKind }),
      h('strong', { title: recovery.previous.filePath }, previous),
      h('span', { className: 'task-card-reason' }, line)),
    facts && h('p', { className: 'card-detail' }, facts),
    original?.lastSessionModified && h('p', { className: 'task-card-recovery-warning', role: 'note' }, recoveryText.unsavedLost()),
    listed.length > 0 && h('div', { className: 'design-target-candidates task-card-recovery-list' },
      ...listed.map(candidate => h('article', { key: canonicalJson(candidate.target) },
        h(Icon, { name: documentTypeIcons[candidate.hostKind], label: candidate.hostKind }),
        h('strong', { title: candidate.filePath }, candidateLabel(candidate)),
        h('span', { className: `document-status-chip ${candidate.match === 'same_path' ? 'is-primary' : 'is-neutral'}` }, candidate.match === 'same_path' ? recoveryText.samePath() : recoveryText.otherDocument()),
        candidate.deviceName && h('span', {}, candidate.deviceName),
        h('button', { type: 'button', disabled: busy, onClick: () => act('select', candidate.target) }, recoveryText.useThis()))),
      !expanded && candidates.length > listed.length && listed.length > 0 && h('button', { type: 'button', disabled: busy, onClick: () => setExpanded(true) }, recoveryText.showAll(candidates.length))),
    recovery.candidatesTruncated && h('p', { role: 'note' }, recoveryText.truncated()),
    !recovery.discoveryComplete && h('p', { role: 'note' }, recoveryText.incomplete()),
    h('div', { className: 'target-recovery-actions' },
      original ? h('button', { type: 'button', className: 'is-primary', disabled: busy, onClick: () => act('select', original.target) }, recoveryText.continue())
        : candidates.length > 0 && !open && h('button', { type: 'button', className: 'is-primary', disabled: busy, onClick: () => setOpen(true) }, recoveryText.changeDocument()),
      h('button', { type: 'button', disabled: busy, onClick: () => act('refresh') }, recoveryText.refresh()),
      h('details', { className: 'target-recovery-more' },
        h('summary', { 'aria-label': recoveryText.more() }, '···'),
        original && !open && h('button', { type: 'button', disabled: busy, onClick: () => setOpen(true) }, recoveryText.changeDocument()),
        h('button', { type: 'button', disabled: busy, onClick: () => act('history_only') }, recoveryText.viewRecordOnly()))),
    error && h('p', { role: 'alert' }, error));
}
