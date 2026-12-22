// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { interfaceError } from './interface-error.js';
import { taskScopeText } from './task-scope.text.js';
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationWorkingSet, Device, DeviceList, TargetAddress, TargetList, WorkingSetEntry, WorkingSetUpdate } from '@aimo/contracts/web';
import { ApiFailure } from '../api.js';
import { rowsText, rowsTextByLocale } from './rows.text.js';
import { ContextMenu, type ContextMenuState } from './context-menu.js';
import { Icon } from '../ui/icon.js';
import { observationFresh } from '../status-refresh.js';
import { targetKey, targetMetadata, targetPresentation } from '../target-presentation.js';
import type { DesignCanvasController } from './controller.js';
import { useLiveRefresh } from './live-refresh.js';
import { addPathResource, pathOfferBlocked, documentIdentity } from './path-resource.js';
import { documentStatuses, documentTypeIcons } from './document-status.js';

export const taskScopeListTextByLocale = { zh: rowsTextByLocale.zh.scopeList, en: rowsTextByLocale.en.scopeList };
const text = rowsText.scopeList;
type Role = 'read' | 'edit' | 'output';
type Candidate = { target: TargetAddress; name: string; instance: string; label: string; device: Device; current: boolean; state: keyof typeof documentStatuses };
type Pending = { areaId: string; conversationId?: string; change: { target: TargetAddress; label: string; role: Role } | { removeEntryId: string; label: string } };

/** `openRequest`: each new value opens the picker and brings it into view (the canvas menu's "Add Rhino / Grasshopper live document…"). */
export function TaskScope({ controller, areaId, activeRun, openRequest }: { controller: DesignCanvasController; areaId: string; activeRun: boolean; openRequest?: number }) {
  const [open, setOpen] = useState(true), [scope, setScope] = useState<ConversationWorkingSet | undefined>(() => controller.scopeFor(areaId));
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (!openRequest) return; setOpen(true); requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'nearest' })); }, [openRequest]);
  const [devices, setDevices] = useState<Device[]>(() => controller.snapshot().devices), [targets, setTargets] = useState<TargetList[]>(() => controller.snapshot().targetLists);
  const [status, setStatus] = useState<'idle' | 'loading' | 'saving' | 'saved' | 'conflict' | 'offline' | 'error'>('idle');
  const [message, setMessage] = useState(''), [checkedAt, setCheckedAt] = useState<Date>();
  const [pickerOpen, setPickerOpen] = useState(!!openRequest), [pending, setPending] = useState<Pending>();
  const [menu, setMenu] = useState<ContextMenuState>();
  const [filter, setFilter] = useState('project'), [query, setQuery] = useState('');
  const generation = useRef(0), saving = useRef(false), pendingRef = useRef<Pending | undefined>(undefined);
  const scopeEpoch = controller.snapshot().scopeEpoch;
  const area = controller.snapshot().areas.find(value => value.areaId === areaId);
  const conversationId = area && controller.threadOf(area.areaId);
  useEffect(() => { if (openRequest) setPickerOpen(true); }, [openRequest]);
  /** A quiet load is the periodic re-check: it keeps the panel as it is unless availability changed. */
  const load = async (quiet = false): Promise<void> => {
    if (saving.current) return;
    const epoch = ++generation.current; if (!quiet && !pendingRef.current) { setStatus('loading'); setMessage(taskScopeText.loading); }
    const deviceResult = await controller.api.request<DeviceList>('listDevices', { query: { projectId: controller.snapshot().projectId } });
    const observations = await Promise.allSettled(deviceResult.devices.slice(0, 64).map(device => controller.api.request<TargetList>('listTargets', { params: { id: device.deviceId } })));
    const accepted = conversationId ? await controller.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: conversationId } }) : undefined;
    if (epoch !== generation.current) return;
    const lists = observations.flatMap(value => value.status === 'fulfilled' ? [value.value] : []);
    setDevices(deviceResult.devices); setTargets(lists); setScope(accepted); controller.observeDocuments(deviceResult.devices, lists); if (accepted) controller.acceptScope(areaId, accepted);
    const partial = observations.some(value => value.status === 'rejected');
    setCheckedAt(new Date());
    if (pendingRef.current) return; // Discovery can refresh without replacing a failed local choice or its retry notice.
    if (partial) { setStatus('idle'); setMessage(''); }
    else if (quiet) setStatus(previous => previous === 'offline' ? 'idle' : previous);
    else { setStatus('idle'); setMessage(''); }
  };
  // Files opened or closed on a device appear without reopening the panel.
  useLiveRefresh(() => load(true), open);
  useEffect(() => {
    if (saving.current) return;
    if (open) void load().catch(error => { setStatus('error'); setMessage(interfaceError(error, taskScopeText.loadFailed)); });
    else if (conversationId) {
      const epoch = ++generation.current;
      void controller.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: conversationId } }).then(value => { if (epoch === generation.current) { setScope(value); controller.acceptScope(areaId, value); } }).catch(() => {});
    }
    return () => { generation.current++; };
  }, [open, conversationId, areaId]);
  useEffect(() => {
    const projected = controller.scopeFor(areaId);
    if (!projected || scope?.conversationId === projected.conversationId && scope.revision >= projected.revision) return;
    setScope(projected);
    if (!pendingRef.current) { setStatus('saved'); setMessage(activeRun ? taskScopeText.savedActive : taskScopeText.saved); }
  }, [scopeEpoch, areaId, activeRun, scope?.conversationId, scope?.revision]);
  const candidates = useMemo(() => targets.flatMap(list => targetPresentation.documents(list).map((value): Candidate | undefined => {
    const device = devices.find(candidate => candidate.deviceId === value.target.deviceId);
    if (!device) return undefined;
    const observed = list.targets.find(entry => targetKey(entry.target) === targetKey(value.target));
    const metadata = targetMetadata(value.target), rawName = observed?.displayName.trim() ?? '', unnamed = !rawName || /^(unnamed|untitled|Rhino document|Grasshopper document|未命名)\*?$/i.test(rawName); // han-allow: Matches host-authored default document names; these names are not translated.
    if (metadata?.scope !== 'RhinoDocument' && metadata?.scope !== 'GhDocument') return undefined;
    const kind = metadata?.targetKind === 'Grasshopper' ? taskScopeText.gh : metadata?.targetKind ?? taskScopeText.document;
    const documentId = metadata.documentId.slice(0, 8);
    const name = unnamed ? taskScopeText.unnamedDocument(kind) : rawName;
    const instance = `${metadata?.hostInstanceId.slice(0, 8) ?? taskScopeText.local}/${documentId}`;
    const label = `${name} · ${device.displayName} · ${instance}`;
    const current = device.connectionState === 'online' && observationFresh(list.observedAt) && observed?.availability === 'Ready';
    const state = !current ? 'unknown' : !observed?.filePath ? 'untracked' : observed.modified === true ? 'modified' : observed.modified === false ? 'synced' : 'unknown';
    return { target: value.target, name, instance, label, device, current, state } satisfies Candidate;
  }).filter((value): value is Candidate => !!value)), [devices, targets]);
  const acceptedEntries = scope?.entries.filter(entry => !!entry.target) ?? [];
  // Explicit choices use the existing working-set API; discovery never saves.
  const save = async (choice: Pending): Promise<void> => {
    if (saving.current) return;
    saving.current = true; generation.current++; pendingRef.current = choice; setPending(choice); setStatus('saving'); setMessage(text.saving);
    let discussion: string | undefined;
    try {
      controller.assertMutable(areaId);
      if (choice.areaId !== areaId || choice.conversationId && choice.conversationId !== controller.threadOf(areaId)) throw Error(text.threadChanged);
      discussion = await controller.ensureDiscussion(areaId);
      let current = controller.scopeFor(areaId) ?? scope;
      if (!current || current.conversationId !== discussion) current = await controller.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: discussion } });
      const entries = structuredClone(current.entries), change = choice.change;
      if ('removeEntryId' in change) {
        const index = entries.findIndex(value => value.entryId === change.removeEntryId); if (index >= 0) entries.splice(index, 1);
      } else {
        const index = entries.findIndex(value => value.target && targetKey(value.target) === targetKey(change.target));
        const next: WorkingSetEntry = { ...(index >= 0 ? entries[index]! : { entryId: crypto.randomUUID(), provenance: 'user' as const }), target: change.target, label: change.label, role: change.role };
        if (index >= 0) entries[index] = next; else entries.push(next);
      }
      const body: WorkingSetUpdate = { expectedRevision: current.revision, routingMode: current.routingMode, entries, ...(current.deliveryMode ? { deliveryMode: current.deliveryMode } : {}) };
      const saved = await controller.api.request<ConversationWorkingSet>('updateWorkingSet', { params: { id: discussion }, body });
      setScope(saved); controller.acceptScope(areaId, saved); pendingRef.current = undefined; setPending(undefined); setStatus('saved'); setMessage(activeRun ? taskScopeText.savedActive : taskScopeText.saved);
    } catch (error) {
      const conflict = error instanceof ApiFailure && ['working_set_stale', 'working_set_duplicate'].includes(error.detail.code);
      setStatus(conflict ? 'conflict' : error instanceof ApiFailure && error.status === 0 ? 'offline' : 'error');
      setMessage(conflict ? text.conflict : interfaceError(error, text.saveFailed));
      if (discussion) try { const accepted = await controller.api.request<ConversationWorkingSet>('getWorkingSet', { params: { id: discussion } }); setScope(accepted); controller.acceptScope(areaId, accepted); } catch { /* The accepted scope and local choice remain visible. */ }
    } finally { saving.current = false; }
  };
  const changeScope = (change: Pending['change']) => save({ areaId, conversationId, change });
  const acceptedKey = new Set(acceptedEntries.map(entry => targetKey(entry.target!)));
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matches = (target: TargetAddress, label: string): boolean => (filter === 'project' || filter === 'task' || filter === `device:${target.deviceId}`) && (!normalizedQuery || label.toLocaleLowerCase().includes(normalizedQuery));
  const visibleAccepted = acceptedEntries;
  const visibleCandidates = filter === 'task' ? [] : candidates.filter(value => !acceptedKey.has(targetKey(value.target)) && matches(value.target, value.label));
  return h('details', { ref: panel, className: 'design-task-scope', open, onToggle: (event: React.SyntheticEvent<HTMLDetailsElement>) => setOpen(event.currentTarget.open) },
    h('summary', {}, taskScopeText.summary(acceptedEntries.length)),
    (status === 'error' || status === 'conflict' || status === 'saving' || !!pending) && h('p', { className: `design-scope-status is-${status}`, role: status === 'error' || status === 'conflict' || status === 'offline' ? 'alert' : 'status' }, message),
    pending && pending.areaId === areaId && (!pending.conversationId || pending.conversationId === conversationId) && h('article', { className: 'design-scope-pending' },
      h('strong', {}, text.pending), h('span', {}, pending.change.label),
      h('span', {}, 'removeEntryId' in pending.change ? text.remove : taskScopeText[pending.change.role]),
      h('button', { type: 'button', disabled: status === 'saving', onClick: () => save(pending) }, text.retry)),
    acceptedEntries.length === 0 && h('p', { className: 'design-scope-empty' }, text.empty),
    ...visibleAccepted.map(entry => {
      const device = devices.find(value => value.deviceId === entry.target!.deviceId), candidate = candidates.find(value => targetKey(value.target) === targetKey(entry.target!));
      const identity = documentIdentity(entry.target!);
      const resource = identity && controller.snapshot().resources.find(value => {
        const live = value.liveDocument ?? value.documentStatus?.lastLiveDocument;
        return !value.trashedAt && live && live.deviceId === identity.deviceId && live.hostInstanceId === identity.hostInstanceId && live.documentId === identity.documentId && live.targetKind === identity.targetKind;
      });
      const state = !device || device.connectionState !== 'online' ? 'offline' : resource?.documentStatus?.state ?? candidate?.state ?? 'unknown';
      const badge = device?.connectionState === 'revoked' ? { ...documentStatuses.offline, label: taskScopeText.revoked } : documentStatuses[state];
      const local = pending?.areaId === areaId && pending.conversationId === conversationId && 'target' in pending.change && targetKey(pending.change.target) === targetKey(entry.target!) ? pending.change : undefined;
      const role = local?.role ?? (entry.role === 'reference' ? 'read' : entry.role);
      const guidance = device?.connectionState === 'revoked' ? text.revoked : state === 'offline' ? text.offline : state === 'untracked' ? text.untracked : text[role];
      const metadata = targetMetadata(entry.target!), kind = metadata?.targetKind;
      const instance = candidate?.instance ?? `${metadata?.hostInstanceId.slice(0, 8) ?? taskScopeText.local}/${metadata && 'documentId' in metadata ? metadata.documentId.slice(0, 8) : ''}`;
      const observed = targets.find(value => value.deviceId === entry.target!.deviceId)?.targets.find(value => targetKey(value.target) === targetKey(entry.target!));
      const openMenu = (x: number, y: number) => setMenu({ x, y, targetType: 'node', targetId: entry.entryId, groups: [
        { id: 'role', title: text.role, items: (['read', 'edit', 'output'] as const).map(value => ({ id: value, label: taskScopeText[value], checked: role === value, disabled: status === 'saving' || !candidate?.current, action: () => { return changeScope({ target: entry.target!, label: entry.label, role: value }); } })) },
        { id: 'file', items: [
          { id: 'place', label: taskScopeText.place, action: () => { void controller.addDocument(entry.target!, candidate?.label ?? entry.label, areaId).catch(error => controller.report(error)); } },
          { id: 'path', label: rowsText.addPath, disabled: !!pathOfferBlocked(observed, device), action: () => { if (observed) void addPathResource(controller, observed).catch(error => controller.report(error)); } },
          { id: 'remove', label: text.remove, disabled: status === 'saving', action: () => { return changeScope({ removeEntryId: entry.entryId, label: entry.label }); } },
        ] },
      ] });
      return h('article', { key: entry.entryId, className: `design-scope-entry is-${role}${state !== 'synced' && state !== 'reattach_ready' ? ' is-exception' : ''}`, onContextMenu: (event: React.MouseEvent) => { event.preventDefault(); openMenu(event.clientX, event.clientY); } },
        h('div', { className: 'design-scope-identity' }, kind && h(Icon, { name: documentTypeIcons[kind], label: kind }),
          h('strong', { title: candidate?.label ?? entry.label }, candidate?.name ?? entry.label.split(' · ')[0])),
        h('span', { className: 'design-scope-role' }, taskScopeText[role]),
        h('span', { className: `design-scope-badge is-${badge.tone}` }, h(Icon, { name: badge.icon }), badge.label),
        h('button', { type: 'button', className: 'design-scope-more', 'aria-label': rowsText.fileActions, onClick: (event: React.MouseEvent) => { const rect = event.currentTarget.getBoundingClientRect(); openMenu(rect.right, rect.bottom); } }, '⋯'),
        h('p', { className: 'design-scope-guidance', title: guidance }, guidance));
    }),
    h('section', { className: 'design-scope-candidates', 'aria-label': taskScopeText.candidates },
      h('button', { type: 'button', className: 'design-scope-add', 'aria-expanded': pickerOpen, onClick: () => setPickerOpen(value => !value) }, text.add),
      pickerOpen && h('div', {},
        h('div', { className: 'design-scope-filters' }, h('select', { 'aria-label': taskScopeText.scopeFilter, value: filter, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setFilter(event.target.value) }, h('option', { value: 'task' }, taskScopeText.currentTask), h('option', { value: 'project' }, taskScopeText.project), ...devices.map(device => h('option', { key: device.deviceId, value: `device:${device.deviceId}` }, taskScopeText.device(device.displayName, device.deviceId.slice(0, 8))))), h('input', { type: 'search', 'aria-label': taskScopeText.searchDocuments, placeholder: taskScopeText.searchPlaceholder, value: query, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setQuery(event.target.value) })),
        h('h4', {}, filter === 'task' ? taskScopeText.listedAbove : taskScopeText.availableFiles(visibleCandidates.length)),
        ...visibleCandidates.map(candidate => {
          const openMenu = (x: number, y: number) => setMenu({ x, y, targetType: 'node', groups: [{ id: 'candidate', items: [{ id: 'place-only', label: rowsText.placeWithoutJoining, action: () => { void controller.addDocument(candidate.target, candidate.label, areaId).catch(error => controller.report(error)); } }] }] });
          return h('div', { key: targetKey(candidate.target), className: 'design-scope-candidate-row', onContextMenu: (event: React.MouseEvent) => { event.preventDefault(); openMenu(event.clientX, event.clientY); } },
            h('button', { type: 'button', className: 'design-scope-candidate', title: candidate.label, disabled: !candidate.current || status === 'saving', onClick: () => changeScope({ target: candidate.target, label: candidate.label, role: 'read' }) },
              h('strong', {}, candidate.name), h('span', {}, candidate.current ? taskScopeText.available : taskScopeText.unavailable)),
            h('button', { type: 'button', className: 'design-scope-more', 'aria-label': rowsText.fileActions, onClick: (event: React.MouseEvent) => { const box = event.currentTarget.getBoundingClientRect(); openMenu(box.right, box.bottom); } }, '⋯'));
        }),
        visibleCandidates.length === 0 && status !== 'loading' && h('p', { className: 'design-scope-help' }, taskScopeText.noDocuments))),
    h('p', { className: 'design-scope-checked', role: 'status' }, checkedAt ? taskScopeText.checked(checkedAt.toLocaleTimeString()) : taskScopeText.checking),
    menu && h(ContextMenu, { state: menu, onClose: () => setMenu(undefined) }),
  );
}
