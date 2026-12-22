// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { controlsText as text } from './controls.text.js';
import { createElement as h, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { LocalTransferDescriptor } from '@aimo/contracts/web';
import { canonicalJson } from '@aimo/contracts/web';
import type { DesignCanvasController } from '../design-canvas/controller.js';
import type { LocalDraftRecord } from './store.js';

export const draftStateLabel: Record<LocalDraftRecord['state'], string> = { local: text.local, unsaved: text.unsaved, syncing: text.syncing, synced: text.synced, missing: text.missing, failed: text.failed, device: text.device };
export const draftSizeLabel = (size: number): string => size >= 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} MB` : `${Math.ceil(size / 1024)} KB`;

export function LocalDraftControls({ controller, record }: { controller: DesignCanvasController; record: LocalDraftRecord }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const input = useRef<HTMLInputElement>(null);
  const [candidates, setCandidates] = useState<LocalTransferDescriptor[]>([]), [transferring, setTransferring] = useState(false);
  const onlineDevices = state.devices.filter(value => value.connectionState === 'online').map(value => value.deviceId).join('|');
  useEffect(() => { let live = true; void Promise.all(onlineDevices.split('|').filter(Boolean).map(deviceId => controller.localTransferCandidate(deviceId))).then(values => { if (live) setCandidates(values.filter((value): value is LocalTransferDescriptor => value !== undefined)); }); return () => { live = false; }; }, [controller, onlineDevices]);
  const call = (promise: Promise<unknown>) => { void promise.catch(error => controller.report(error)); };
  return h('section', { className: 'local-draft-controls nodrag', 'aria-label': text.operations(record.name) },
    h('span', { className: 'local-draft-status', role: 'status' }, `${draftStateLabel[record.state]} · ${draftSizeLabel(record.size)}`),
    record.error && h('small', { role: 'alert' }, record.error),
    ...candidates.map(descriptor => h('button', { key: descriptor.deviceId, type: 'button', disabled: transferring || !!controller.state.preparing || !record.contentHash || record.state === 'missing', onClick: () => { setTransferring(true); void controller.sendLocalDraftToDevice(record.draftId, descriptor).catch(error => controller.report(error)).finally(() => setTransferring(false)); } }, text.sendTo(controller.state.devices.find(value => value.deviceId === descriptor.deviceId)?.displayName ?? text.designComputer))),
    record.deviceFileRef && h('small', {}, text.originalSaved(record.deviceName ?? text.designComputer)),
    record.deviceFileRef && h('select', { 'aria-label': text.useOriginal(record.name), value: record.inputSource === 'device' && record.selectedTarget ? canonicalJson(record.selectedTarget) : '', onChange: (event: React.ChangeEvent<HTMLSelectElement>) => { const selected = event.currentTarget.value; const target = controller.deviceFileTargets(record.deviceFileRef!.deviceId).find(value => canonicalJson(value.target) === selected)?.target; if (target) call(controller.selectDeviceDraftInput(record.draftId, target)); else if (selected) controller.report(new Error(text.documentChanged)); } }, h('option', { value: '' }, text.selectDocument), ...controller.deviceFileTargets(record.deviceFileRef.deviceId).map(value => h('option', { key: canonicalJson(value.target), value: canonicalJson(value.target) }, value.label))),
    h('button', { type: 'button', disabled: !!state.preparing || record.state === 'missing', onClick: () => call(controller.synchronizeLocalDrafts([record.draftId])) }, record.state === 'failed' ? text.retrySync : text.sync),
    h('button', { type: 'button', disabled: record.state === 'missing', onClick: () => call(controller.exportLocalDraft(record.draftId)) }, text.exportOriginal),
    record.state === 'missing' && h('button', { type: 'button', onClick: () => input.current?.click() }, text.reselectOriginal),
    h('input', { type: 'file', hidden: true, ref: input, onChange: (event: React.ChangeEvent<HTMLInputElement>) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) call(controller.reselectLocalDraft(record.draftId, file)); } }),
    h('button', { type: 'button', onClick: () => call(controller.removeLocalDraft(record.draftId)) }, text.remove));
}
