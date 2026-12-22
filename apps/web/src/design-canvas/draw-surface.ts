// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { drawSurfaceText } from './draw-surface.text.js';
import { createElement as h, useEffect, useRef, useState } from 'react';
import type { Point2D } from '@aimo/contracts/web';
import { annotationOverlayText } from './annotation-overlay.text.js';
import { MarkTextPrompt, promptPlacement, type CardDrawing, type MarkTarget, type PendingMark } from './annotation-overlay.js';
import { newMarkId, type Size2D } from './annotation-layer.js';
import { shapePoints, spaceHeld, strokePixels, thinStroke, toSourcePoints, type DrawStyle } from './drawing.js';

/**
 * The drawing surface over a card body (SVG / HTML / Mermaid, text, note, anchor, program, hybrid result, 3D
 * snapshot): pen and shape strokes and, in mark mode, a point or region with its text. Points are fractions of the
 * measured content box (the img / iframe / canvas, or the body itself), saved as marks on the version shown. It is
 * a subset of the picture preview's pointer handling: no rotation, no letterbox, no pages, and a tap draws nothing,
 * so a double-click still opens the card. It takes pointers only while a tool is on, above any frame or 3D view.
 */
export type DrawSurfaceProps = {
  title?: string;
  drawing?: CardDrawing; onStroke?: (points: Point2D[], style: DrawStyle, target?: MarkTarget) => Promise<void>; onDrawError?: (error: unknown) => void;
  marking?: boolean; target?: MarkTarget; onMark?: (mark: PendingMark, text: string) => Promise<void>; endMarking?: () => void;
};

/** Under this many screen pixels of travel a press is a tap: it draws nothing (and makes a point mark in mark mode). */
export const TAP_PIXELS = 3;
/** The identity a stroke or mark belongs to; when the card shows another version or page it is dropped. */
export const surfaceIdentity = (target: MarkTarget | undefined): string => target ? `${target.artifactRef.artifactId}@${target.artifactRef.version}#${target.pageId}` : '';
/** Where a pointer is on the surface, in fractions of its box (outside 0..1 beyond its edges). */
export const surfacePoint = (rect: { left: number; top: number; width: number; height: number }, client: { x: number; y: number }): Point2D =>
  ({ x: rect.width ? (client.x - rect.left) / rect.width : 0, y: rect.height ? (client.y - rect.top) / rect.height : 0 });
const travel = (points: readonly Point2D[], size: Size2D): number => Math.max(0, ...points.map(point => Math.hypot((point.x - points[0]!.x) * size.width, (point.y - points[0]!.y) * size.height)));
/** The stroke a drag draws (box fractions, inside the box), or nothing for a tap. */
export function surfaceStroke(drawing: CardDrawing, points: readonly Point2D[], size: Size2D): Point2D[] | undefined {
  if (!points.length || travel(points, size) < TAP_PIXELS) return undefined;
  const line = drawing.tool === 'shape' ? shapePoints(drawing.shape, points[0]!, points.at(-1)!, size) : thinStroke(points);
  return toSourcePoints(line, 0);
}
/** The mark a press in mark mode makes: a region when dragged, a point when tapped. */
export function surfaceMark(first: Point2D, last: Point2D, size: Size2D): { kind: 'point'; point: Point2D } | { kind: 'region'; first: Point2D; second: Point2D } {
  const [a, b] = toSourcePoints([first, last], 0) as [Point2D, Point2D];
  return travel([first, last], size) < TAP_PIXELS ? { kind: 'point', point: b } : { kind: 'region', first: a, second: b };
}

type Live = { points: Point2D[]; size: Size2D; pointerId: number; identity: string; mode: 'draw' | 'mark'; target?: MarkTarget };
export function DrawSurface({ title = '', drawing, onStroke, onDrawError, marking = false, target, onMark, endMarking }: DrawSurfaceProps) {
  const identity = surfaceIdentity(target);
  const draws = !!drawing && !!onStroke && !marking, marks = marking && !!onMark;
  const [live, setLive] = useState<Live>();
  const [saving, setSaving] = useState<Array<{ id: number; points: Point2D[]; style: DrawStyle; identity: string }>>([]), saves = useRef(0);
  const [pending, setPending] = useState<{ mark: Extract<PendingMark, { kind: 'point' | 'region' }>; identity: string }>();
  const opened = useRef(pending); opened.current = pending;
  // Another version or page shown, or the tool left: what was being drawn or named there is dropped.
  useEffect(() => { setLive(undefined); setPending(undefined); }, [identity]);
  useEffect(() => { if (!marking) setPending(undefined); }, [marking]);
  if (!draws && !marks) return null;
  const at = (event: React.PointerEvent<HTMLDivElement>) => { const rect = event.currentTarget.getBoundingClientRect(); return { point: surfacePoint(rect, { x: event.clientX, y: event.clientY }), size: { width: rect.width, height: rect.height } }; };
  const shown = pending?.identity === identity ? pending : undefined;
  const lines = [...saving.filter(entry => entry.identity === identity).map(entry => ({ key: `saving-${entry.id}`, points: entry.points, style: entry.style })),
    ...(live?.mode === 'draw' && drawing && live.identity === identity ? [{ key: 'live', points: (drawing.tool === 'shape' ? surfaceStroke(drawing, live.points, live.size) : live.points) ?? [], style: drawing.style }] : [])].filter(line => line.points.length);
  const region = live?.mode === 'mark' && live.points.length > 1 ? live.points : undefined;
  const percent = (value: number) => `${Math.round(value * 10000) / 100}%`;
  return h('div', {
    className: `draw-surface nodrag nopan nowheel ${marks ? 'is-marking' : 'is-drawing'}`, role: 'application',
    'aria-label': marks ? drawSurfaceText.markOnCard(title) : drawSurfaceText.drawOnCard(title),
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
      // Space held: the press pans the canvas, as everywhere else. One stroke at a time; none while a mark is being named.
      if (event.button !== 0 || spaceHeld() || live || shown || (event.target as Element).closest?.('.mark-text-prompt')) return;
      event.stopPropagation(); event.preventDefault(); event.currentTarget.setPointerCapture?.(event.pointerId);
      const { point, size } = at(event);
      setLive({ points: [point], size, pointerId: event.pointerId, identity, mode: draws ? 'draw' : 'mark', ...(target ? { target: structuredClone(target) } : {}) });
    },
    onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
      if (!live || event.pointerId !== live.pointerId) return;
      event.stopPropagation();
      const { point } = at(event);
      setLive(current => current && { ...current, points: current.mode === 'draw' && drawing?.tool === 'pen' ? [...current.points, point] : [current.points[0]!, point] });
    },
    onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => { if (live && event.pointerId === live.pointerId) setLive(undefined); },
    onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => {
      if (!live || event.pointerId !== live.pointerId) return;
      event.stopPropagation(); setLive(undefined);
      if (live.identity !== identity) return;
      const { point } = at(event), points = live.mode === 'draw' && drawing?.tool === 'pen' ? [...live.points, point] : [live.points[0]!, point];
      if (live.mode === 'mark') {
        const mark = surfaceMark(points[0]!, points.at(-1)!, live.size);
        setPending({ mark: { ...mark, ...(live.target ? { creation: { annotationId: newMarkId(), target: live.target } } : {}) }, identity });
        return;
      }
      if (!drawing || !onStroke) return;
      const stroke = surfaceStroke(drawing, points, live.size); if (!stroke) return;
      const id = ++saves.current, style = drawing.style;
      setSaving(list => [...list, { id, points: stroke, style, identity }]);
      void onStroke(stroke, style, live.target).catch(error => onDrawError?.(error)).finally(() => setSaving(list => list.filter(entry => entry.id !== id)));
    },
  },
    lines.length > 0 && h('svg', { className: 'annotation-outlines is-live', viewBox: '0 0 1 1', preserveAspectRatio: 'none', 'aria-hidden': true },
      ...lines.map(line => h('polyline', { key: line.key, points: line.points.map(point => `${point.x},${point.y}`).join(' '), vectorEffect: 'non-scaling-stroke', style: { stroke: line.style.color, strokeWidth: strokePixels(line.style.width) } }))),
    region && h('span', { className: 'annotation-region is-pending', 'aria-hidden': true, style: { left: percent(Math.min(region[0]!.x, region[1]!.x)), top: percent(Math.min(region[0]!.y, region[1]!.y)), width: percent(Math.abs(region[0]!.x - region[1]!.x)), height: percent(Math.abs(region[0]!.y - region[1]!.y)) } }),
    shown && (() => {
      const mark = shown.mark, end = mark.kind === 'point' ? mark.point : mark.second;
      return [
        mark.kind === 'point' ? h('span', { key: 'pin', className: 'annotation-pin is-pending', style: { left: percent(mark.point.x), top: percent(mark.point.y) }, 'aria-hidden': true })
          : h('span', { key: 'region', className: 'annotation-region is-pending', 'aria-hidden': true, style: { left: percent(Math.min(mark.first.x, mark.second.x)), top: percent(Math.min(mark.first.y, mark.second.y)), width: percent(Math.abs(mark.first.x - mark.second.x)), height: percent(Math.abs(mark.first.y - mark.second.y)) } }),
        onMark && h(MarkTextPrompt, { key: mark.creation?.annotationId ?? 'prompt', label: mark.kind === 'region' ? annotationOverlayText.regionAnnotationText : annotationOverlayText.annotationText, style: promptPlacement(end),
          onSave: async text => {
            await onMark(mark, text);
            // Only the prompt that saved closes, and only if it is still the open one.
            if (opened.current?.mark === mark) { setPending(undefined); endMarking?.(); }
          },
          onCancel: () => { setPending(undefined); endMarking?.(); } }),
      ];
    })());
}
