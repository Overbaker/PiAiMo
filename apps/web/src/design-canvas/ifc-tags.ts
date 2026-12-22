// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createPortal } from 'react-dom';
import { createElement as h, useEffect, useState } from 'react';
import { ifcBuildingElements, isIfcClass, type CanvasDocumentAction, type CanvasDocumentActionReceipt, type IfcSuggestionV1 } from '@aimo/contracts/web';
import { ifcTagsText as text } from './ifc-tags.text.js';
import { ApiFailure } from '../api.js';

export type IfcObject = IfcSuggestionV1['objects'][number];
export const IFC_SUGGESTION_MEDIA_TYPE = 'application/vnd.aimo.ifc-suggestion+json';
export function groupIfcSuggestions(objects: readonly IfcObject[]): Map<string, IfcObject[]> {
  const groups = new Map<string, IfcObject[]>();
  for (const object of objects) groups.set(object.ifcClass, [...groups.get(object.ifcClass) ?? [], object]);
  return groups;
}
export function changeIfcClass(object: IfcObject, value: string): IfcObject {
  if (!isIfcClass(value)) throw new Error(text.invalidClass);
  const entry = ifcBuildingElements.find(entry => entry.name === value)!;
  return { ...object, ifcClass: value, predefinedType: entry.predefinedTypes.some(type => type === object.predefinedType) ? object.predefinedType : 'NOTDEFINED', psets: [] };
}
/** Empty values are omitted: the host does not accept empty UserText writes. */
export function ifcTagPatches(objects: readonly IfcObject[], human = true): NonNullable<CanvasDocumentAction['tags']> {
  if (!objects.length || objects.length > 200) throw new Error(text.jobFailedRetry);
  return objects.map(object => {
    if (!isIfcClass(object.ifcClass)) throw new Error(text.invalidClass);
    const set = Object.fromEntries(Object.entries({ 'IFC.Class': object.ifcClass, 'IFC.PredefinedType': object.predefinedType, 'IFC.Name': object.name, 'AiMo.Function': object.function,
      'AiMo.Tag.Source': human ? 'human' : object.by, 'AiMo.Tag.Fingerprint': object.fingerprint,
      ...Object.fromEntries(object.psets.map(property => [`${property.pset}.${property.property}`, property.value])),
    }).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !!entry[1].trim()));
    return { objectId: object.objectId, set };
  }) as NonNullable<CanvasDocumentAction['tags']>;
}
export function undoIfcPatches(previous: NonNullable<CanvasDocumentActionReceipt['previous']>): NonNullable<CanvasDocumentAction['tags']> {
  if (!previous.length || previous.length > 200) throw new Error(text.jobFailedRetry);
  return previous.map(({ objectId, values }) => ({ objectId,
    set: Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => entry[1] !== null && entry[1] !== '')),
    delete: Object.entries(values).filter(([, value]) => value === null || value === '').map(([key]) => key),
  })) as NonNullable<CanvasDocumentAction['tags']>;
}
export function ifcFailure(error: unknown): { message: string; action: 'edit' | 'refresh' | 'retry' } {
  if (error instanceof Error && error.message === text.documentClosed) return { message: text.documentClosed, action: 'refresh' };
  if (error instanceof Error && error.message === text.documentChanged) return { message: text.documentChanged, action: 'refresh' };
  const code = error instanceof ApiFailure ? error.detail.code : '';
  if (code === 'tag_objects_atomic_unavailable') return { message: text.updatePlugin, action: 'refresh' };
  if (code === 'tag_objects_edit_required') return { message: text.editRequired, action: 'edit' };
  if (/generation|document_changed|stale/.test(code)) return { message: text.documentChanged, action: 'refresh' };
  if (/closed|not_open|not_observed|offline/.test(code)) return { message: text.documentClosed, action: 'refresh' };
  return { message: text.jobFailedRetry, action: 'retry' };
}
/** Server-owned status: yolo writes happen in Cloud, never as a side effect of rendering a badge. */
export interface IfcTagEntry {
  id: string; suggestion: IfcSuggestionV1; status: 'suggested' | 'written' | 'failed' | 'dismissed';
  author?: 'human' | 'agent'; written?: number; missing?: string[]; previous?: CanvasDocumentActionReceipt['previous']; writtenAt?: string;
}
export interface IfcTagActions {
  accept(entry: IfcTagEntry, objects: IfcObject[]): Promise<unknown>;
  dismiss(entry: IfcTagEntry): Promise<unknown>;
  resuggest(entry: IfcTagEntry): Promise<unknown>;
  undo(entry: IfcTagEntry): Promise<unknown>;
  addEditable(entry: IfcTagEntry): Promise<unknown>;
  refresh(): Promise<unknown>;
}
function IfcDrawerPortal({ children }: { children?: React.ReactNode }) { return typeof document === 'undefined' ? children : createPortal(children, document.body); }
export function IfcTags({ entry, actions, documentOpen = true, openRequest = 0 }: { entry: IfcTagEntry; actions: IfcTagActions; documentOpen?: boolean; openRequest?: number }) {
  const [open, setOpen] = useState(false), [objects, setObjects] = useState(entry.suggestion.objects), [busy, setBusy] = useState(false), [failure, setFailure] = useState<ReturnType<typeof ifcFailure>>(), [notice, setNotice] = useState('');
  const [now, setNow] = useState(Date.now);
  useEffect(() => { if (openRequest) setOpen(true); }, [openRequest]);
  useEffect(() => { if (entry.status === 'dismissed') setOpen(false); }, [entry.status]);
  useEffect(() => { setObjects(entry.suggestion.objects); }, [entry.suggestion]);
  useEffect(() => { if (!entry.writtenAt) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [entry.writtenAt]);
  if (entry.status === 'dismissed' && !open) return null;
  const written = entry.status === 'written', label = entry.status === 'failed' ? text.jobFailedRetry : written ? `${text.written(entry.written ?? objects.length)}${entry.author === 'agent' ? ` · ${text.ai}` : ''}` : text.suggestions(objects.length);
  const act = (work: () => Promise<unknown>, message?: string) => {
    if (busy) return;
    setBusy(true); setFailure(undefined); setNotice('');
    void work().then(() => { if (message) setNotice(message); }).catch(error => setFailure(ifcFailure(error))).finally(() => setBusy(false));
  };
  const update = (objectId: string, change: (object: IfcObject) => IfcObject) => setObjects(values => values.map(object => object.objectId === objectId ? change(object) : object));
  const canUndo = written && !!entry.previous?.length && !!entry.writtenAt && now < Date.parse(entry.writtenAt) + 600_000;
  return h('span', { className: 'ifc-tags', onPointerDown: (event: React.PointerEvent) => event.stopPropagation(), onClick: (event: React.MouseEvent) => event.stopPropagation() },
    h('button', { type: 'button', className: `ifc-tag-badge${written ? ' is-written' : ''}`, 'aria-expanded': open, onClick: () => setOpen(value => !value) }, label),
    open && h(IfcDrawerPortal, {}, h('aside', { className: 'ifc-tag-drawer nodrag nopan nowheel', 'aria-label': text.tags(objects.length), 'aria-busy': busy },
      h('header', {}, h('strong', {}, text.tags(objects.length)), h('button', { type: 'button', onClick: () => setOpen(false) }, text.close)),
      !documentOpen && h('p', {}, text.documentClosed),
      failure && h('p', { role: 'status' }, failure.message, h('button', { type: 'button', disabled: busy, onClick: () => act(() => failure.action === 'edit' ? actions.addEditable(entry) : failure.action === 'refresh' ? actions.refresh() : actions.resuggest(entry)) }, failure.action === 'edit' ? text.addEditable : text.retry)),
      ...[...groupIfcSuggestions(objects)].map(([name, group]) => h('details', { key: name, open: true }, h('summary', {}, `${name} · ${group.length}`), ...group.map(object => h('fieldset', { key: object.objectId, disabled: busy || written },
        h('legend', {}, object.name || object.objectId),
        h('label', {}, text.class, h('select', { value: object.ifcClass, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => update(object.objectId, current => changeIfcClass(current, event.target.value)) }, ...ifcBuildingElements.map(entry => h('option', { key: entry.name, value: entry.name }, entry.name)))),
        h('label', {}, text.name, h('input', { value: object.name, maxLength: 256, onChange: (event: React.ChangeEvent<HTMLInputElement>) => update(object.objectId, current => ({ ...current, name: event.target.value })) })),
        h('label', {}, text.function, h('input', { value: object.function, maxLength: 80, onChange: (event: React.ChangeEvent<HTMLInputElement>) => update(object.objectId, current => ({ ...current, function: event.target.value })) })),
        h('small', {}, object.predefinedType, ' · ', object.by === 'luna' ? text.byLuna : text.bySol, ' · ', object.evidence.join(' · ')),
        object.psets.length > 0 && h('details', {}, h('summary', {}, text.pset), ...object.psets.map(property => h('div', { key: `${property.pset}.${property.property}` }, `${property.pset}.${property.property} · ${property.value}${property.unit ? ` ${property.unit}` : ''}`))))))),
      h('footer', {},
        !written && h('button', { type: 'button', disabled: busy || !documentOpen || !objects.length, onClick: () => act(() => actions.accept(entry, objects), text.written(objects.length)) }, busy ? text.writing : text.acceptAll),
        !written && h('button', { type: 'button', disabled: busy, onClick: () => act(() => actions.dismiss(entry)) }, text.dismiss),
        h('button', { type: 'button', disabled: busy, onClick: () => act(() => actions.resuggest(entry)) }, text.resuggest),
        canUndo && h('button', { type: 'button', disabled: busy || !documentOpen, onClick: () => act(() => actions.undo(entry), text.undoWrite) }, text.undoWrite)),
      !!entry.missing?.length && h('p', {}, text.missing(entry.missing.length)))),
    notice && h('span', { className: 'design-toast', role: 'status' }, notice));
}

/** The frozen document-action contract can be used independently of the suggestion list transport. */
export async function writeIfcTags(controller: import('./controller.js').DesignCanvasController, areaId: string, entry: IfcTagEntry, objects: IfcObject[]): Promise<CanvasDocumentActionReceipt> {
  const { restoreTarget } = await import('./view-capture.js');
  const target = restoreTarget(controller.state, entry.suggestion);
  if (!target) throw new Error(text.documentClosed);
  return controller.documentAction(target, 'tag_objects', { originAreaId: areaId, tags: ifcTagPatches(objects) });
}
export async function undoIfcTags(controller: import('./controller.js').DesignCanvasController, areaId: string, entry: IfcTagEntry, now = Date.now()): Promise<CanvasDocumentActionReceipt> {
  const { restoreTarget } = await import('./view-capture.js');
  const target = restoreTarget(controller.state, entry.suggestion);
  if (!target) throw new Error(text.documentClosed);
  if (!entry.previous?.length || !entry.writtenAt || now >= Date.parse(entry.writtenAt) + 600_000) throw new Error(text.documentChanged);
  return controller.documentAction(target, 'tag_objects', { originAreaId: areaId, tags: undoIfcPatches(entry.previous) });
}
