// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { HostCaptureStatus } from './host-capture.js';
import { storyboardText } from './storyboard.text.js';
import { HostSnapshotControls } from './conversation-controls.js';
import { interfaceError } from './interface-error.js';
import { statusBarText } from './status-bar.text.js';
import { LanguageSwitch } from '../ui/language-switch.js';
import { createElement as h, useEffect, useState, useSyncExternalStore } from 'react';
import type { Device, PairingTicket, Run } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import { deviceStateLabel, formatElapsed, runDevices, runStatus, stageViewModes, type OpenDecision, type StageViewMode } from './run-status.js';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover.js';
import { Button } from '../ui/button.js';
import { Dialog, DialogContent } from '../ui/dialog.js';
import { confirmAction } from '../dom.js';

const ticking = (run: Run | undefined): boolean => !!run && run.phase !== 'terminal';

/** Elapsed time ticks locally so run events only have to carry step changes. */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  return h('span', { className: 'status-elapsed' }, formatElapsed(now - since));
}

function unknownCapacityMessage(device: Device | undefined): string {
  return (device?.unknownCapacity ?? 0) > 0 ? statusBarText.unknownCapacity(device!.unknownCapacity ?? 0) : '';
}

export function UnknownCapacityStatus({ device, compact = false }: { device: Device; compact?: boolean }) {
  const message = unknownCapacityMessage(device);
  return message ? h('small', { className: 'status-device-unknown' }, compact ? statusBarText.checking(device.unknownCapacity ?? 0) : message) : null;
}

export const DeviceDot = ({ state }: { state: Device['connectionState'] | 'busy' | 'none' }) => h('span', { className: `status-device-dot is-${state}`, 'aria-hidden': true });

/** Account devices with connection and execution state, reauthorization and revocation, without leaving the canvas. */
function DevicePopover({ controller, devices, executingDeviceId, onPair }: { controller: DesignCanvasController; devices: Device[]; executingDeviceId?: string; onPair(): void }) {
  const [busy, setBusy] = useState<string>(), [error, setError] = useState('');
  const act = (device: Device, work: () => Promise<unknown>, failed: string) => {
    setBusy(device.deviceId); setError('');
    void work().then(() => controller.refreshDevices()).catch(value => setError(interfaceError(value, failed))).finally(() => setBusy(undefined));
  };
  const reauthorize = (device: Device) => {
    const account = controller.api.session?.principal.accountName ?? '';
    void confirmAction(statusBarText.reauthorizeTitle, statusBarText.reauthorizeConfirm(device.displayName, account), statusBarText.reauthorize).then(confirmed => {
      if (!confirmed) return;
      controller.showDevices(true);
      act(device, () => controller.reauthorizeDevice(device.deviceId), statusBarText.reauthorizeFailed);
    });
  };
  const revoke = (device: Device) => act(device, () => controller.revokeDevice(device.deviceId), statusBarText.revokeFailed);
  return h(PopoverContent, { 'aria-label': statusBarText.myDevices },
    h('p', { className: 'status-empty' }, statusBarText.deviceHelp),
    controller.active && controller.threadOf(controller.active.areaId) && h(HostSnapshotControls, { controller, conversationId: controller.threadOf(controller.active.areaId)! }),
    devices.length ? h('ul', { className: 'status-device-list' }, ...devices.map(device => {
      const executing = device.deviceId === executingDeviceId && device.connectionState === 'online';
      const state = device.ownerPrincipalId === null ? statusBarText.ownerUnknown : deviceStateLabel[device.connectionState];
      return h('li', { key: device.deviceId, 'data-device-id': device.deviceId },
        h(DeviceDot, { state: executing ? 'busy' : device.connectionState }),
        h('span', { className: 'status-device-name' }, device.displayName),
        h('div', { className: 'status-device-details' },
          h('small', {}, statusBarText.deviceDetails(state, executing, device.connectorVersion)),
          h(UnknownCapacityStatus, { device })),
        device.connectionState === 'revoked'
          ? h(Button, { disabled: busy === device.deviceId, onClick: () => reauthorize(device) }, busy === device.deviceId ? statusBarText.authorizing : statusBarText.reauthorize)
          : h(Button, { variant: 'ghost', disabled: busy === device.deviceId, onClick: () => revoke(device) }, busy === device.deviceId ? statusBarText.revoking : statusBarText.revoke),
      );
    })) : h('p', { className: 'status-empty' }, statusBarText.noDevices),
    error && h('p', { role: 'alert' }, error),
    h(Button, { variant: 'menuAction', size: 'default', onClick: onPair }, statusBarText.pairNew),
  );
}

/** Pairing is the one device action that opens a dialog: it issues a single-use code for the Launcher. */
function PairingDialog({ controller, onClose }: { controller: DesignCanvasController; onClose(): void }) {
  const [name, setName] = useState(statusBarText.workstationName), [ticket, setTicket] = useState<PairingTicket>(), [busy, setBusy] = useState(false), [error, setError] = useState(''), [copied, setCopied] = useState(false);
  const create = () => {
    setBusy(true); setError('');
    void controller.createPairing(name.trim()).then(setTicket).catch(value => setError(interfaceError(value, statusBarText.pairingFailed))).finally(() => setBusy(false));
  };
  return h(Dialog, { open: true, onOpenChange: (open: boolean) => { if (!open) onClose(); } },
    h(DialogContent, { title: statusBarText.pairingTitle, size: 'sm' },
      h('div', { className: 'status-pairing' },
        h('p', {}, statusBarText.pairingHelp),
        h('label', {}, h('span', {}, statusBarText.displayName), h('input', { value: name, maxLength: 256, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setName(event.target.value) })),
        h(Button, { variant: 'default', size: 'default', disabled: busy || !name.trim(), onClick: create }, busy ? statusBarText.generating : statusBarText.generateCode),
        error && h('p', { role: 'alert' }, error),
        ticket && h('div', { className: 'status-pairing-result', role: 'status' },
          h('span', {}, statusBarText.pairingCode),
          h('strong', { className: 'pairing-code' }, ticket.pairingCode),
          h('p', {}, statusBarText.pairingId(ticket.pairingId)),
          h('p', {}, statusBarText.pairingExpiry(new Date(ticket.expiresAt).toLocaleString('zh-CN'))),
          h(Button, { onClick: () => { void navigator.clipboard.writeText(JSON.stringify({ pairingId: ticket.pairingId, pairingCode: ticket.pairingCode })).then(() => setCopied(true)).catch(() => setError(statusBarText.clipboardFailed)); } }, copied ? statusBarText.copied : statusBarText.copyPairing),
        ),
      ),
    ),
  );
}

export interface StatusBarProps {
  controller: DesignCanvasController;
  run?: Run;
  devices: Device[];
  decisions: OpenDecision[];
  onOpenTimeline(): void;
  onFocusDecision(decision: OpenDecision): void;
  viewMode: StageViewMode;
  onViewMode(mode: StageViewMode): void;
  storyboardOpen?: boolean;
  onToggleStoryboard?(): void;
}

/** Live run state for the top-left bar: device, current step with elapsed time, and decisions waiting for the user. */
export function StatusBar({ controller, run, devices, decisions, onOpenTimeline, onFocusDecision, viewMode, onViewMode, storyboardOpen, onToggleStoryboard }: StatusBarProps) {
  const open = !!useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot).devicesOpen, [pairing, setPairing] = useState(false);
  const setOpen = (next: boolean) => controller.showDevices(next);
  const status = runStatus(run), involved = runDevices(run, devices), primary = involved[0];
  const deviceState = !primary ? 'none' : primary.connectionState === 'online' && ticking(run) && run?.selectedTarget?.deviceId === primary.deviceId ? 'busy' : primary.connectionState;
  const deviceText = !primary ? statusBarText.noDevice : involved.length > 1 ? statusBarText.deviceCount(involved.length) : primary.displayName;
  const step = status.step, pendingMessage = unknownCapacityMessage(primary);
  return h('div', { className: 'design-status-bar', role: 'group', 'aria-label': statusBarText.runStatus },
    h(Popover, { open, onOpenChange: (next: boolean) => { setOpen(next); if (next) void controller.refreshDevices().catch(() => undefined); } },
      h(PopoverTrigger, { asChild: true }, h('button', { type: 'button', className: 'status-segment', 'aria-label': primary ? statusBarText.deviceLabel(deviceText, deviceState === 'busy' ? statusBarText.executing : deviceStateLabel[primary.connectionState], pendingMessage) : statusBarText.pairDeviceLabel, },
        h(DeviceDot, { state: deviceState }), h('span', {}, deviceText), primary && h(UnknownCapacityStatus, { device: primary, compact: true }))),
      open && h(DevicePopover, { controller, devices, ...(deviceState === 'busy' && primary ? { executingDeviceId: primary.deviceId } : {}), onPair: () => { setOpen(false); setPairing(true); } }),
    ),
    h('span', { role: 'status', 'aria-live': 'polite', className: 'visually-hidden' }, pendingMessage),
    pairing && h(PairingDialog, { controller, onClose: () => setPairing(false) }),
    h('button', { type: 'button', className: `status-segment status-run is-${status.state}`, title: statusBarText.viewSteps, 'aria-label': statusBarText.viewSteps, onClick: onOpenTimeline },
      h('span', { className: 'status-run-state' }, statusBarText.files),
      step && h('span', { className: 'status-run-step' }, statusBarText.step(step.index, step.count, step.title)),
      status.runningPackages > 1 && h('span', { className: 'status-run-packages' }, statusBarText.workers(status.runningPackages)),
      status.startedAt !== undefined && ticking(run) && h(Elapsed, { since: status.startedAt }),
    ),
    decisions.length > 0 && h('button', { type: 'button', className: 'status-segment status-pending', onClick: () => onFocusDecision(decisions[0]!) }, statusBarText.decisions(decisions.length)),
    h('div', { className: 'status-view-controls', role: 'group', 'aria-label': statusBarText.viewGroup },
      h('span', { className: 'status-view-label', 'aria-hidden': true }, statusBarText.viewLabel),
      h('fieldset', { className: 'status-segment status-view-mode' },
        h('legend', { className: 'visually-hidden' }, statusBarText.taskView),
        ...stageViewModes.map(mode => h('label', { key: mode.value, title: statusBarText.viewHelp[mode.value], className: viewMode === mode.value ? 'is-active' : '' },
          h('input', { type: 'radio', name: 'aimo-stage-view-mode', value: mode.value, checked: viewMode === mode.value, onChange: () => onViewMode(mode.value) }), mode.label)))),
    onToggleStoryboard && h('button', { type: 'button', className: 'status-segment status-storyboard', title: storyboardText.purpose, 'aria-haspopup': 'dialog', 'aria-pressed': !!storyboardOpen, 'aria-controls': 'project-storyboard', onClick: onToggleStoryboard }, storyboardText.title),
    h(HostCaptureStatus, { controller }),
    h(LanguageSwitch, { className: 'status-segment', beforeLeave: () => controller.flush() }),
  );
}
