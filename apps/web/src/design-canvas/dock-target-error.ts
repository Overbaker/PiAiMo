// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, useState, useSyncExternalStore } from 'react';
import type { TargetAddress } from '@aimo/contracts/web';
import { ApiFailure } from '../api.js';
import type { DesignCanvasController } from './controller.js';
import { CloseIcon } from './icons.js';
import { candidateLabel, recoveryText } from './target-recovery-text.js';

export const DOCK_TARGET_ERROR_ID = 'aimo-dock-target-error';
export const isTargetNotObserved = (error: unknown): boolean => error instanceof ApiFailure && error.detail.code === 'target_not_observed';

/**
 * The service refused an explicit target it no longer observes. The draft stays in the dock; the block offers the
 * three ways on, and only a resend, the close button or a new send clears it (D7).
 */
export function DockTargetError({ controller, areaId, compact }: { controller: DesignCanvasController; areaId: string; compact: boolean }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const failed = state.targetError?.[areaId];
  const [choosing, setChoosing] = useState(false), [choice, setChoice] = useState(''), [busy, setBusy] = useState(false);
  if (!failed) return null;
  const candidates = failed.details.currentTargets ?? [];
  const resend = (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    void work().catch(error => { if (!isTargetNotObserved(error)) controller.report(error); }).finally(() => setBusy(false));
  };
  const send = (target?: TargetAddress) => resend(() => controller.resendAfterTargetError(areaId, target));
  const disabled = busy || state.busy;
  const label = (index: number) => { const candidate = candidates[index]!; return candidate.deviceName ? `${candidateLabel(candidate)} · ${candidate.deviceName}` : candidateLabel(candidate); };
  const chosen = choice === '' ? undefined : candidates[Number(choice)];
  return h('section', { id: DOCK_TARGET_ERROR_ID, className: 'aimo-dock-target-error', role: 'alert', onKeyDown: (event: React.KeyboardEvent) => { if (event.key === 'Escape' && choosing) { event.stopPropagation(); setChoosing(false); } } },
    h('div', { className: 'aimo-dock-target-error-head' },
      h('p', {}, recoveryText.dockMessage()),
      h('button', { type: 'button', className: 'aimo-dock-ref-remove', 'aria-label': recoveryText.close(), onClick: () => controller.clearTargetError(areaId) }, h(CloseIcon, { size: 10 }))),
    h('div', { className: 'aimo-dock-target-error-actions' },
      h('button', { type: 'button', disabled, onClick: () => resend(async () => { await controller.refreshDocuments(); await controller.resendAfterTargetError(areaId, failed.target); }) }, recoveryText.refreshAndRetry()),
      candidates.length > 0 && h('button', { type: 'button', disabled, 'aria-expanded': choosing, onClick: () => setChoosing(value => !value) }, recoveryText.chooseCurrent()),
      h('button', { type: 'button', disabled, onClick: () => send() }, recoveryText.sendWithoutTarget())),
    choosing && candidates.length > 0 && h('div', { className: 'aimo-dock-target-chooser' },
      compact
        ? h('select', { 'aria-label': recoveryText.chooseCurrent(), value: choice, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setChoice(event.target.value) },
          h('option', { value: '' }, recoveryText.choosePlaceholder()),
          ...candidates.map((candidate, index) => h('option', { key: index, value: String(index), title: candidate.filePath }, label(index))))
        : h('div', { role: 'radiogroup', 'aria-label': recoveryText.chooseCurrent() },
          ...candidates.map((candidate, index) => h('label', { key: index, title: candidate.filePath },
            h('input', { type: 'radio', name: `${DOCK_TARGET_ERROR_ID}-${areaId}`, checked: choice === String(index), onChange: () => setChoice(String(index)) }),
            h('span', {}, label(index))))),
      h('button', { type: 'button', disabled: disabled || !chosen, onClick: () => { if (chosen) send(chosen.target); } }, recoveryText.send())));
}
