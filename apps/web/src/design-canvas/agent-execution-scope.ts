// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import React, { createElement as h, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { AgentExecutionContext, Device, LocalAgentInventory, ScopedMcpServer } from '@aimo/contracts/web';
import { allowedLocalToolKinds } from '@aimo/contracts/web';
import type { DesignCanvasController } from './controller.js';
import { useLiveRefresh } from './live-refresh.js';
import { ProjectFolderAccess, folderAvailable, folderKey, pendingAuthorization } from './project-folder-access.js';
import { folderText as text } from './project-folder-access.text.js';

/** Checks observations only; the service revalidates the grant at admission. */
export function localWorkspaceBlocked(inventory: LocalAgentInventory | undefined, device: Pick<Device, 'deviceId' | 'connectionState'> | undefined, workspaceId: string, revision?: number): string | undefined {
  if (!device || device.connectionState !== 'online') return text.deviceOffline;
  if (!inventory || inventory.deviceId !== device.deviceId) return text.runtimeUnconfirmed;
  if (!inventory.runtime.available) return text.runtimeUnavailable(inventory.runtime.reason, inventory.runtime.sandbox);
  if (inventory.runtime.protocolVersion !== 2 || inventory.runtime.mode !== 'tool-executor') return text.runtimeIncompatible;
  const workspace = inventory.workspaces.find(value => value.workspaceId === workspaceId && value.deviceId === device.deviceId);
  if (workspace?.reason === 'workspace_drive_not_allowed') return text.workspaceDriveNotAllowed;
  if (!workspace || !workspace.enabled || workspace.availability !== 'available') return workspace?.reason ?? text.workspaceUnauthorized;
  if (revision !== undefined && workspace.revision !== revision) return text.grantChanged;
  return undefined;
}
export function scopedServers(servers: readonly ScopedMcpServer[], context: AgentExecutionContext): ScopedMcpServer[] {
  return servers.filter(server => server.location === 'cloud' || (context.location === 'connector' && server.location === 'connector' && server.deviceId === context.deviceId));
}
export function AgentExecutionScope({ controller, areaId }: { controller: DesignCanvasController; areaId: string }) {
  const canvas = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const projectId = canvas.projectId;
  const session = useMemo(() => new ProjectFolderAccess(controller.api, projectId, canvas.areas.find(area => area.areaId === areaId)?.draft.executionContext, async context => {
    if (controller.snapshot().projectId !== projectId) return;
    await controller.edit(areaId, area => ({ ...area, draft: { ...area.draft, executionContext: context } }));
  }), [controller, projectId, areaId]);
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const [open, setOpen] = useState(false), [readOnly, setReadOnly] = useState(true), [computer, setComputer] = useState(''), [confirmRevoke, setConfirmRevoke] = useState(false);
  useEffect(() => { void session.load(); setReadOnly(true); setComputer(''); setConfirmRevoke(false); return () => session.dispose(); }, [session]);
  useLiveRefresh(() => session.load(), open || pendingAuthorization(state.request));
  const list = state.list, selected = session.selectedFolder;
  const runtime = state.inventory?.runtime;
  const runtimeBlocked = selected ? localWorkspaceBlocked(state.inventory, list?.devices.find(device => device.deviceId === selected.deviceId), selected.workspaceId, selected.grantRevision) : undefined;
  const readOnlyGrant = selected?.readOnly || state.inventory?.workspaces.find(workspace => workspace.workspaceId === selected?.workspaceId && workspace.deviceId === selected?.deviceId)?.readOnly;
  const operations = runtime ? allowedLocalToolKinds(runtime, !!readOnlyGrant) : [];
  const devices = list?.devices.filter(device => device.connectionState === 'online' && device.supportsProjectFolderAuthorization) ?? [];
  const target = devices.find(device => device.deviceId === computer) ?? (devices.length === 1 ? devices[0] : undefined);
  const pending = pendingAuthorization(state.request);
  const requestDevice = list?.devices.find(device => device.deviceId === state.request?.deviceId);
  const requestMessage = state.request ? state.request.status === 'confirmed_pending_binding' ? text.binding
    : pending ? text.native(requestDevice?.displayName ?? state.request.deviceId) : ['folder_path_hint_invalid', 'folder_path_hint_unsafe'].includes(state.request.reason ?? '') ? text.pathUnavailable : state.request.reason === 'interactive_session_unavailable' ? text.noSession
    : state.request.reason === 'workspace_drive_not_allowed' ? text.workspaceDriveNotAllowed
    : state.request.reason?.includes('busy') ? text.busy : text[state.request.status as 'authorized' | 'cancelled' | 'expired' | 'rejected' | 'unavailable'] : '';
  const blocked = !!state.selected && (!selected || !list || !folderAvailable(selected, list));
  const save = () => session.persistSelection();
  return h('details', { className: 'design-task-settings design-folder-access', open, onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => setOpen(event.currentTarget.open) },
    h('summary', {}, text.summary),
    state.loading && h('p', { role: 'status' }, text.loading),
    list && h(React.Fragment, {},
      !list.folders.some(folder => folder.state === 'authorized') && h('p', {}, text.empty),
      h('label', {}, text.folder, h('select', { 'aria-label': text.folder, value: state.selected, disabled: state.busy, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => { session.select(event.target.value); setConfirmRevoke(false); } },
        h('option', { value: '' }, text.none),
        state.selected && !selected && h('option', { value: state.selected }, text.unavailableLabel),
        ...list.folders.map(folder => h('option', { key: folderKey(folder.deviceId, folder.workspaceId), value: folderKey(folder.deviceId, folder.workspaceId), disabled: !folderAvailable(folder, list) }, `${folder.label} · ${list.devices.find(device => device.deviceId === folder.deviceId)?.displayName ?? folder.deviceId} · ${folder.workspaceId.slice(-6)} · ${folder.readOnly ? text.readOnly : text.writable}${!folderAvailable(folder, list) ? ' · ' + text.unavailableLabel : ''}`)))),
      selected && h('p', { role: 'status' }, runtimeBlocked ?? text.runtimeAvailable(runtime!.sandbox, operations)),
      blocked && h('p', { role: 'alert' }, selected?.state === 'revoking' ? text.revoking : selected?.state === 'revoked' ? text.revoked : text.unavailableFolder),
      selected && h('div', { className: 'design-folder-actions' },
        h('button', { type: 'button', disabled: state.busy || blocked || state.loading || selected.workspaceId === list.defaultWorkspaceId, onClick: () => void session.setDefault() }, text.default),
        selected.state === 'authorized' && h('button', { type: 'button', disabled: state.busy, onClick: () => setConfirmRevoke(true) }, text.revoke)),
      // One click opens the confirmation window on that computer, where the path is typed or browsed.
      devices.length ? h('div', { className: 'design-folder-add' },
        devices.length > 1 && h('select', { 'aria-label': text.computer, value: computer, disabled: state.busy || session.hasUnsettledRequest, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setComputer(event.target.value) }, h('option', { value: '' }, text.computer), ...devices.map(device => h('option', { key: device.deviceId, value: device.deviceId }, device.displayName))),
        h('select', { 'aria-label': text.permission, disabled: state.busy || session.hasUnsettledRequest, value: readOnly ? 'read' : 'write', onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setReadOnly(event.target.value === 'read') }, h('option', { value: 'read' }, text.readOnly), h('option', { value: 'write' }, text.writable)),
        h('button', { type: 'button', disabled: !target || state.busy || session.hasUnsettledRequest, onClick: () => { if (target) void session.create(target.deviceId, readOnly); } }, selected ? text.replace : text.add))
        : h('p', {}, list.devices.some(device => device.connectionState === 'online' && !device.supportsProjectFolderAuthorization) ? text.upgrade : text.noComputer),
      state.request && h('div', { className: 'design-folder-request', 'data-pending': pending ? 'true' : undefined }, h('p', { role: 'status' }, requestMessage), pending && h('button', { type: 'button', disabled: state.busy, onClick: () => void session.cancel() }, text.cancel)),
      confirmRevoke && h('div', { role: 'group', 'aria-label': text.revoke }, h('p', {}, text.revokeWarning), h('div', { className: 'design-folder-actions' }, h('button', { type: 'button', disabled: state.busy, onClick: () => void session.revoke().then(() => setConfirmRevoke(false)) }, text.confirmRevoke), h('button', { type: 'button', onClick: () => setConfirmRevoke(false) }, text.keep)))),
    h('p', {}, text.filesHelp),
    h('fieldset', { className: 'design-mcp-servers', disabled: state.busy }, h('legend', {}, 'MCP'),
      ...state.servers.map(server => h('label', { key: server.serverId }, h('input', { type: 'checkbox', checked: state.serverIds.includes(server.serverId), disabled: !state.serverIds.includes(server.serverId) && (!server.enabled || !['configured', 'connected'].includes(server.status)), onChange: (event: React.ChangeEvent<HTMLInputElement>) => session.toggleServer(server.serverId, event.target.checked) }), `${server.name}${!server.enabled || !['configured', 'connected'].includes(server.status) ? ' · ' + text.unavailableLabel : ''}`)),
      ...state.serverIds.filter(id => !state.servers.some(server => server.serverId === id)).map(id => h('label', { key: id }, h('input', { type: 'checkbox', checked: true, onChange: () => session.toggleServer(id, false) }), `${id} · ${text.unavailableLabel} (${text.removeMcp})`)),
      !state.servers.length && h('p', {}, text.noMcp), session.unavailableMcp && h('p', { role: 'alert' }, text.mcpUnavailable)),
    (state.error || session.awaitingCreateReceipt) && h('div', {}, h('p', { role: 'alert' }, state.error || text.uncertain), h('button', { type: 'button', disabled: state.busy, onClick: () => void session.retry() }, text.retry)),
    h('button', { type: 'button', disabled: !session.canSave, onClick: () => void save() }, state.busy ? text.saving : text.save), state.message && h('p', { role: 'status' }, state.message));
}
