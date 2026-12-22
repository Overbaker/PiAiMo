// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import type { ArtifactRef, ViewCaptureRecord } from '@aimo/contracts/web';
import { locale, type Locale } from '../i18n.js';
import type { DesignCanvasController } from './controller.js';
import { restoreMessage, restoreTarget, selectCaptureObjects } from './view-capture.js';
import { captureInfoText as text, captureInfoTextByLocale } from './capture-info.text.js';
import { useObjectOutlinePreference } from './object-outline-preference.js';

export const CAPTURE_INFO_OBJECT_LIMIT = 8;
export function captureInfoSummary(record: ViewCaptureRecord, lang: Locale = locale): string {
  const t = captureInfoTextByLocale[lang], unit = record.units?.model;
  const units = unit ? (t.units as Record<string, string>)[unit] ?? unit : t.unknownUnits;
  return [record.host?.product ?? 'Rhino', record.viewportName, record.displayMode.name, t.projections[record.projection],
    `${record.size.width}×${record.size.height}`, units, record.selection.total ? t.objects(record.selection.total) : t.noObjects,
    new Date(record.capturedAt).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US')].join(' · ');
}
export function captureInfoActions(record: ViewCaptureRecord | undefined, connected: boolean, lang: Locale = locale) {
  const t = captureInfoTextByLocale[lang];
  return {
    disabledReason: !record ? t.loading : record.restoreUnavailable ? t.unavailable : !connected ? t.disconnected : undefined,
    canSelect: !!record?.selection.objects.length,
    canOutline: !!record?.selection.objects.some(object => object.screenBox && object.screenBox.w > 0 && object.screenBox.h > 0),
  };
}
export function captureInfoObjects(record: ViewCaptureRecord) {
  const objects = record.selection.objects.slice(0, CAPTURE_INFO_OBJECT_LIMIT);
  return { objects, remaining: Math.max(0, record.selection.total - objects.length, record.selection.objects.length - objects.length) };
}
const vector = (point: { x: number; y: number; z: number }) => [point.x, point.y, point.z].map(value => Number(value.toFixed(2))).join(', ');
export function CaptureInfoPanel({ record, lang = locale }: { record: ViewCaptureRecord; lang?: Locale }) {
  const t = captureInfoTextByLocale[lang], { objects, remaining } = captureInfoObjects(record);
  const fields = [[t.location, vector(record.camera.location)], [t.target, vector(record.camera.target)], [t.up, vector(record.camera.up)],
    ...(record.camera.lensLengthMillimeters !== undefined ? [[t.lens, String(Number(record.camera.lensLengthMillimeters.toFixed(2)))]] : []),
    ...(record.host ? [[t.host, `${record.host.product} ${record.host.productVersion}`], [t.adapter, record.host.adapterVersion]] : []),
    ...(record.captureId ? [[t.captureId, record.captureId.slice(0, 8)]] : []),
    ...(record.trigger ? [[t.trigger, t.triggers[record.trigger]]] : [])];
  return h('div', { className: 'capture-info-panel nowheel', role: 'region', 'aria-label': t.info },
    h('dl', {}, ...fields.map(([label, value]) => h('div', { key: label }, h('dt', {}, label), h('dd', {}, value)))),
    !record.selection.total && h('p', {}, t.emptyHint),
    !!objects.length && h('ul', {}, ...objects.map(object => h('li', { key: object.id }, [object.type, object.layer, object.name, object.tags?.['IFC.Class']].filter(Boolean).join(' · ')))),
    remaining > 0 && h('p', {}, t.more(remaining)));
}

/** React Flow's node wrapper owns keyboard focus, outside the article. */
export function useCaptureFocus(card: RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    const node = card.current?.closest('.react-flow__node') ?? card.current;
    if (!enabled || !node) return;
    const update = () => setFocused(node.contains(document.activeElement));
    const blur = (event: Event) => setFocused(node.contains((event as FocusEvent).relatedTarget as Node | null));
    update(); node.addEventListener('focusin', update); node.addEventListener('focusout', blur);
    return () => { node.removeEventListener('focusin', update); node.removeEventListener('focusout', blur); };
  }, [card, enabled]);
  return focused;
}

export interface CaptureInfoProps {
  controller: DesignCanvasController;
  recordRef: ArtifactRef;
  areaId: string;
  expanded: boolean;
  toggle(): void;
  preferenceKey?: string;
}
/** Mounted on selection/focus or explicit expansion. The controller deduplicates immutable record reads. */
export function CaptureInfo({ controller, recordRef, areaId, expanded, toggle, preferenceKey }: CaptureInfoProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  const record = state.captureRecords?.[`${recordRef.artifactId}@${recordRef.version}`];
  const [failure, setFailure] = useState(false), [attempt, setAttempt] = useState(0), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const [outlines, setOutlines] = useObjectOutlinePreference(preferenceKey);
  useEffect(() => {
    let current = true; setFailure(false);
    void controller.loadCaptureRecord(recordRef).catch(() => { if (current) setFailure(true); });
    return () => { current = false; };
  }, [controller, recordRef.artifactId, recordRef.version, attempt]);
  const target = record && restoreTarget(state, record), actions = captureInfoActions(record, !!target);
  const run = (action: () => Promise<string>) => {
    setBusy(true); setNotice('');
    void action().then(setNotice).catch(error => setNotice(error instanceof Error ? error.message : text.failed)).finally(() => setBusy(false));
  };
  return h('section', { className: 'capture-info nodrag nopan', role: 'group', 'aria-label': text.info,
    onDoubleClick: (event: React.MouseEvent) => event.stopPropagation() },
    record ? h('div', { className: 'capture-info-strip nowheel', tabIndex: 0 }, captureInfoSummary(record)) : h('div', { role: 'status' }, failure ? text.failed : text.loading),
    h('div', { className: 'capture-info-actions' },
      failure && h('button', { type: 'button', onClick: () => setAttempt(value => value + 1) }, text.retry),
      h('button', { type: 'button', disabled: busy || !!actions.disabledReason, title: actions.disabledReason,
        onClick: () => { if (target && !actions.disabledReason) run(async () => restoreMessage(await controller.documentAction(target, 'view_restore', { artifactRef: recordRef, originAreaId: areaId }))); } }, text.restore),
      actions.canSelect && h('button', { type: 'button', disabled: busy || !!actions.disabledReason, title: actions.disabledReason,
        onClick: () => run(() => selectCaptureObjects(controller, recordRef, record!.selection.objects.map(object => object.id), areaId)) }, text.select),
      actions.canOutline && h('button', { type: 'button', 'aria-pressed': outlines, onClick: () => setOutlines(!outlines) }, outlines ? text.hideOutlines : text.showOutlines),
      expanded && h('button', { type: 'button', 'aria-expanded': true, onClick: toggle }, text.hideInfo)),
    actions.disabledReason && record && h('small', { className: 'capture-info-reason' }, actions.disabledReason),
    notice && h('small', { role: 'status' }, notice),
    expanded && record && h(CaptureInfoPanel, { record }));
}
