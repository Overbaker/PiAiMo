// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, useState } from 'react';
import type { Annotation, Point2D, ViewCaptureRecord } from '@aimo/contracts/web';
import { turn, type QuarterTurn } from './annotation-layer.js';
import { objectMarksText as text } from './object-marks.text.js';

export type ObjectRef = NonNullable<Annotation['objectRefs']>[number];
export type ObjectMark = { kind: 'point'; point: Point2D } | { kind: 'region'; first: Point2D; second: Point2D } | { kind: 'text'; position: Point2D } | { kind: 'stroke'; points: readonly Point2D[] };
const boxes = (record?: ViewCaptureRecord) => record?.selection.objects.filter(object => object.screenBox && object.screenBox.w > 0 && object.screenBox.h > 0) ?? [];
/** Marks and screen boxes are both in the unrotated source image's normalized coordinates. */
export function resolveMarkObjects(mark: ObjectMark, record?: ViewCaptureRecord): ObjectRef[] | undefined {
  const objects = boxes(record);
  if (!objects.length) return undefined;
  const point = mark.kind === 'point' ? mark.point : mark.kind === 'text' ? mark.position : undefined;
  const points = mark.kind === 'region' ? [mark.first, mark.second] : mark.kind === 'stroke' ? mark.points : undefined;
  if (!point && !points?.length) return [];
  const xs = points?.map(p => p.x) ?? [], ys = points?.map(p => p.y) ?? [];
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const candidates = objects.flatMap(object => {
    const b = object.screenBox!, area = b.w * b.h;
    if (point) return point.x >= b.x && point.x <= b.x + b.w && point.y >= b.y && point.y <= b.y + b.h ? [{ object, score: -area }] : [];
    const ratio = Math.max(0, Math.min(right, b.x + b.w) - Math.max(left, b.x)) * Math.max(0, Math.min(bottom, b.y + b.h) - Math.max(top, b.y)) / area;
    const center = b.x + b.w / 2 >= left && b.x + b.w / 2 <= right && b.y + b.h / 2 >= top && b.y + b.h / 2 <= bottom;
    return center || ratio >= .6 ? [{ object, score: ratio }] : [];
  }).sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  return candidates.filter(({ object }) => !seen.has(object.id) && !!seen.add(object.id)).slice(0, point ? 3 : 50)
    .map(({ object: { id, name, layer } }) => ({ id, ...(name ? { name } : {}), ...(layer ? { layer } : {}) }));
}
/** Large captures draw only the resolved objects, bounded even if several marks are hovered together. */
export function objectOutlines(record: ViewCaptureRecord | undefined, resolved: readonly ObjectRef[] = [], limit = 200) {
  const objects = boxes(record), ids = new Set(resolved.map(object => object.id));
  return (objects.length > limit ? objects.filter(object => ids.has(object.id)) : objects).slice(0, Math.max(0, limit));
}
export function objectLabel(object: ObjectRef, record?: ViewCaptureRecord): string {
  const tags = record?.selection.objects.find(value => value.id === object.id)?.tags;
  return [object.name || object.id, object.layer, tags?.['IFC.Class'], tags?.['AiMo.Function']].filter(Boolean).join(' · ');
}
export function ObjectOutlines({ record, resolved = [], rotation = 0, visible = true }: { record?: ViewCaptureRecord; resolved?: readonly ObjectRef[]; rotation?: QuarterTurn; visible?: boolean }) {
  if (!visible) return null;
  const selected = new Set(resolved.map(object => object.id));
  return h('svg', { className: 'object-outlines', viewBox: '0 0 1 1', preserveAspectRatio: 'none', 'aria-hidden': true }, ...objectOutlines(record, resolved).map(object => {
    const b = object.screenBox!, a = turn({ x: b.x, y: b.y }, rotation), z = turn({ x: b.x + b.w, y: b.y + b.h }, rotation);
    return h('rect', { key: object.id, 'data-object-id': object.id, className: selected.has(object.id) ? 'is-resolved' : undefined, x: Math.min(a.x, z.x), y: Math.min(a.y, z.y), width: Math.abs(a.x - z.x), height: Math.abs(a.y - z.y), vectorEffect: 'non-scaling-stroke' });
  }));
}
export const OBJECT_OUTLINES_KEY = 'aimo.canvas.showObjects';
export function showObjectOutlines(storage?: Pick<Storage, 'getItem'>, key = OBJECT_OUTLINES_KEY): boolean { try { return storage?.getItem(key) !== '0'; } catch { return true; } }
/** Shared by pending marks, saved marks and the selection-only dock reference. */
export function ObjectChip({ objects, record, onRemove, onSelect, disabledReason, label }: { objects?: readonly ObjectRef[]; record?: ViewCaptureRecord; onRemove?: (id: string) => void; onSelect?: () => Promise<unknown>; disabledReason?: string; label?: string }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  return h('span', { className: 'object-chip' },
    h('button', { type: 'button', className: 'object-chip-button', 'aria-expanded': open, onClick: () => setOpen(value => !value) }, label ?? (objects === undefined ? text.noObjectPositions : objects.length ? text.circledObjects(objects.length) : text.noObjectsCircled)),
    open && h('span', { className: 'object-chip-list' },
      ...(objects ?? []).slice(0, 8).map(object => h('label', { key: object.id }, onRemove && h('input', { type: 'checkbox', checked: true, disabled: busy, onChange: () => onRemove(object.id) }), objectLabel(object, record))),
      objects && objects.length > 8 && h('small', {}, text.moreObjects(objects.length - 8)),
      onSelect && h('button', { type: 'button', disabled: busy || !!disabledReason || !objects?.length, title: disabledReason, onClick: () => { setBusy(true); setError(''); setNotice(''); void onSelect().then(value => { if (typeof value === 'string') setNotice(value); }).catch(error => setError(error instanceof Error ? error.message : text.hostClosed)).finally(() => setBusy(false)); } }, text.selectInHost),
      disabledReason && h('small', {}, disabledReason), notice && h('small', { role: 'status' }, notice), error && h('small', { role: 'alert' }, error)));
}
