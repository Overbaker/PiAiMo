// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useStatusMessage } from './status-message.js';
import { interfaceError } from './interface-error.js';
import { taskRecoveryText } from './task-recovery.text.js';
import { createElement as h, useEffect, useState } from 'react';
import type { Device, DeviceList, Run } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import { closableTransfers } from '../events.js';

/** Records that a finished host operation's result files did not arrive, so the task can continue; nothing is rerun or recovered. */
function CloseTransfer({ controller, run, busy, invoke }: { controller: DesignCanvasController; run: Run; busy: boolean; invoke(work: Promise<unknown>, success: string): void }) {
  const [acknowledged, setAcknowledged] = useState(false), executions = closableTransfers(run);
  if (!executions.length) return null;
  return h('details', { className: 'design-recovery-form' },
    h('summary', {}, taskRecoveryText.closeTransfer),
    h('p', {}, taskRecoveryText.transferHelp),
    ...executions.map(execution => h('p', { key: execution.executionId }, taskRecoveryText.executionLine(execution.executionId.slice(0, 8), execution.error?.code ?? taskRecoveryText.transferFailed, execution.error?.traceId))),
    h('label', {}, h('input', { type: 'checkbox', checked: acknowledged, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setAcknowledged(event.target.checked) }), taskRecoveryText.acknowledgeTransfer),
    h('button', { disabled: busy || !acknowledged, onClick: () => invoke(controller.closeTransfers(run, executions.map(execution => execution.executionId)), taskRecoveryText.transferRecorded) }, taskRecoveryText.confirmRecord),
  );
}

/** Ends tracking of a task whose execution cannot be verified; dispatched operations are not cancelled or rolled back. */
function CloseTracking({ controller, run, busy, invoke }: { controller: DesignCanvasController; run: Run; busy: boolean; invoke(work: Promise<unknown>, success: string): void }) {
  const [reason, setReason] = useState(''), [acknowledged, setAcknowledged] = useState(false);
  return h('details', { className: 'design-recovery-form' },
    h('summary', {}, taskRecoveryText.closeTracking),
    h('p', {}, taskRecoveryText.trackingHelp),
    h('textarea', { 'aria-label': taskRecoveryText.closeReason, placeholder: taskRecoveryText.reasonPlaceholder, maxLength: 2048, value: reason, onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setReason(event.target.value) }),
    h('label', {}, h('input', { type: 'checkbox', checked: acknowledged, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setAcknowledged(event.target.checked) }), taskRecoveryText.acknowledgeTracking),
    h('button', { disabled: busy || !acknowledged || !reason.trim(), onClick: () => invoke(controller.closeTracking(run, reason.trim()), taskRecoveryText.trackingClosed) }, taskRecoveryText.confirmClose),
  );
}

export function TaskRecovery({ controller, run }: { controller: DesignCanvasController; run: Run }) {
  const [device, setDevice] = useState<Device>(), [busy, setBusy] = useState(false), { message, role, show: setMessage } = useStatusMessage();
  const deviceId = run.selectedTarget?.deviceId;
  const load = (): void => { if (!deviceId) return; void controller.api.request<DeviceList>('listDevices', { query: { projectId: controller.snapshot().projectId } }).then(value => setDevice(value.devices.find(candidate => candidate.deviceId === deviceId))).catch(() => setMessage(taskRecoveryText.connectionFailed, true)); };
  useEffect(load, [deviceId, run.revision, controller]);
  const invoke = (work: Promise<unknown>, success: string): void => { if (busy) return; setBusy(true); setMessage(taskRecoveryText.processing); void work.then(() => setMessage(success)).catch(error => setMessage(interfaceError(error, taskRecoveryText.actionIncomplete), true)).finally(() => setBusy(false)); };
  const unresolved = run.executionSummaries.filter(execution => execution.outcome === 'unknown' || execution.resultCompleteness !== 'complete' && !execution.transferClosed);
  const canResume = run.phase === 'interrupted' && unresolved.length === 0 && (run.inputRequest?.status !== 'open' || run.inputRequest.blocking === false);
  const stalled = run.phase === 'interrupted' || run.phase === 'recovery_required';
  if (!deviceId && !unresolved.length && !canResume && !run.cancelSummary.requested && !stalled) return null;
  return h('section', { className: 'design-task-recovery', 'aria-label': taskRecoveryText.recoveryLabel(run.runId) },
    device?.connectionState === 'revoked' && h('button', { disabled: busy, onClick: () => invoke(controller.reauthorizeDevice(device.deviceId).then(load), taskRecoveryText.authorizationRestored) }, taskRecoveryText.reauthorize),
    device?.connectionState === 'offline' && h('span', {}, taskRecoveryText.offline),
    device?.connectionState === 'incompatible' && h('span', {}, taskRecoveryText.incompatible),
    ...unresolved.map(execution => h('button', { key: execution.executionId, disabled: busy, onClick: () => invoke(controller.reconcile(run, execution.executionId), taskRecoveryText.reconciled) }, taskRecoveryText.reconcile(execution.executionId.slice(0, 8)))),
    canResume && h('button', { disabled: busy, onClick: () => invoke(controller.resume(run), taskRecoveryText.resumed) }, taskRecoveryText.resume),
    run.cancelSummary.requested && run.phase !== 'terminal' && h('span', {}, taskRecoveryText.cancelRequested),
    stalled && h(CloseTransfer, { controller, run, busy, invoke }),
    stalled && h(CloseTracking, { controller, run, busy, invoke }),
    message && h('span', { role }, message),
  );
}
