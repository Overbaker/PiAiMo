// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canvasInkText, canvasInkTextByLocale } from './canvas-ink.text.js';
import { createElement as h, useEffect, useRef, useState } from 'react';
import { ViewportPortal } from '@xyflow/react';
import type { Artifact, Point2D } from '@aimo/contracts/web';
import { shapePoints, spaceHeld, strokePixels, thinStroke, type DrawStyle, type ShapeKind } from './drawing.js';

/**
 * Freehand drawing with the pen and shape tools on empty canvas. Strokes drawn close together (in place and time) are one sketch, saved as
 * a transparent PNG placed as a card without a frame. Being a picture, it is selected, moved, deleted, undone and
 * used as a task input like any other. It is stored as a 2D drawing (`drawing2d`), which picture uploads never
 * are, and named with a localized sketch prefix; both together mark it as a sketch (a renamed sketch shows as a normal picture card).
 */
export const INK_PREFIX = '手绘-'; // han-allow: persisted file-name marker identifies existing ink artifacts across locales
export const INK_KIND = 'drawing2d' as const;
export const isInkArtifact = (artifact: Pick<Artifact, 'name' | 'mediaType' | 'kind'> | undefined): boolean =>
  !!artifact && artifact.kind === INK_KIND && artifact.mediaType === 'image/png' && (artifact.name.startsWith(INK_PREFIX) || artifact.name.startsWith(canvasInkTextByLocale.en.namePrefix));
export const inkName = (now = new Date()): string => `${canvasInkText.namePrefix}${now.toISOString().replace(/[:.]/g, '-')}.png`;

/** One stroke in canvas (flow) coordinates. */
export interface InkStroke { points: Point2D[]; style: DrawStyle }
export interface InkBox { x: number; y: number; width: number; height: number }
export type InkTool = { tool: 'pen'; style: DrawStyle } | { tool: 'shape'; style: DrawStyle; shape: ShapeKind };

/** A stroke joins the sketch being drawn when it starts within this many canvas units of it, this soon after the last one. */
export const INK_JOIN_GAP = 160;
export const INK_JOIN_MS = 1200;
/** The smallest card the canvas places (the placement contract's minimum); a smaller sketch is centred in it. */
const MIN_BOX = { width: 80, height: 60 };
/** The largest card the canvas places (the placement contract's maximum), less room for the line width. */
export const INK_MAX_EXTENT = 9900;

const boundsOf = (points: readonly Point2D[]) => {
  const xs = points.map(point => point.x), ys = points.map(point => point.y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
};
/** The card a sketch is placed in: its strokes with their line width, at least the smallest card, centred. */
export function inkBounds(strokes: readonly InkStroke[]): InkBox {
  const { left, top, right, bottom } = boundsOf(strokes.flatMap(stroke => stroke.points));
  const pad = Math.max(...strokes.map(stroke => strokePixels(stroke.style.width))) / 2 + 4;
  const width = Math.max(MIN_BOX.width, right - left + pad * 2), height = Math.max(MIN_BOX.height, bottom - top + pad * 2);
  const x = (left + right) / 2 - width / 2, y = (top + bottom) / 2 - height / 2;
  return { x: Math.round(x), y: Math.round(y), width: Math.ceil(width), height: Math.ceil(height) };
}
/** Where a sketch in `box` (canvas coordinates) is placed: on the canvas, or relative to the card at `origin` it is attached to. */
export const inkPosition = (box: InkBox, origin?: { x: number; y: number }): { x: number; y: number } => origin ? { x: box.x - origin.x, y: box.y - origin.y } : { x: box.x, y: box.y };
/**
 * Where a sketch attached to `host` is measured from: the host's displayed absolute position (row projection and live
 * position overrides included), since the strokes were drawn over what is shown; its saved position only when the
 * host is not drawn. No saved host (a row slot, a local draft) means the sketch stays free.
 */
export const inkOrigin = (saved: { x: number; y: number } | undefined, displayed: { x: number; y: number } | undefined): { x: number; y: number } | undefined =>
  saved ? { x: (displayed ?? saved).x, y: (displayed ?? saved).y } : undefined;
/** Whether strokes fit in one card: wider or taller than that (drawn far zoomed out) they cannot be placed whole. */
export function fitsInk(strokes: readonly InkStroke[]): boolean {
  const { left, top, right, bottom } = boundsOf(strokes.flatMap(stroke => stroke.points));
  return right - left <= INK_MAX_EXTENT && bottom - top <= INK_MAX_EXTENT;
}
/** Whether a stroke belongs with a sketch in `box`: it reaches within `INK_JOIN_GAP` of it. */
export function joinsInk(box: InkBox, stroke: InkStroke): boolean {
  const { left, top, right, bottom } = boundsOf(stroke.points);
  return right >= box.x - INK_JOIN_GAP && left <= box.x + box.width + INK_JOIN_GAP && bottom >= box.y - INK_JOIN_GAP && top <= box.y + box.height + INK_JOIN_GAP;
}

/** What a drag on empty canvas draws: the freehand line, or the chosen shape between its ends; nothing for a tap. */
export function inkStroke(drawing: InkTool, points: readonly Point2D[], zoom: number): InkStroke | undefined {
  if (points.length < 2) return undefined;
  const first = points[0]!, last = points.at(-1)!;
  // Under three screen pixels of travel is a click (it deselects, as on empty canvas), not a mark.
  if (Math.max(...points.map(point => Math.hypot(point.x - first.x, point.y - first.y))) * zoom < 3) return undefined;
  const line = drawing.tool === 'pen' ? thinStroke(points, 1 / Math.max(zoom, .01)) : shapePoints(drawing.shape, first, last, { width: 1, height: 1 });
  return { points: line.map(point => ({ x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 })), style: drawing.style };
}

/** The drawing calls a sketch uses; a 2D canvas context provides them. */
export interface InkCanvas { strokeStyle: string | CanvasGradient | CanvasPattern; lineWidth: number; lineCap: CanvasLineCap; lineJoin: CanvasLineJoin; beginPath(): void; moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; stroke(): void; setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void }
/** Draws the strokes into a canvas covering `box` at `scale` pixels per canvas unit. */
export function drawInk(context: InkCanvas, strokes: readonly InkStroke[], box: InkBox, scale: number): void {
  context.setTransform(scale, 0, 0, scale, -box.x * scale, -box.y * scale);
  context.lineCap = 'round'; context.lineJoin = 'round';
  for (const stroke of strokes) {
    context.strokeStyle = stroke.style.color; context.lineWidth = strokePixels(stroke.style.width);
    context.beginPath(); stroke.points.forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y)); context.stroke();
  }
}
/** The sketch as a transparent PNG, sharp at twice the canvas scale (smaller when that would be too large). */
export async function renderInk(strokes: readonly InkStroke[], box: InkBox): Promise<Blob> {
  const scale = Math.min(2, 4096 / Math.max(box.width, box.height));
  const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(box.width * scale)); canvas.height = Math.max(1, Math.round(box.height * scale));
  const context = canvas.getContext('2d'); if (!context) throw new Error(canvasInkText.renderFailed);
  drawInk(context, strokes, box, scale);
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(canvasInkText.encodeFailed)), 'image/png'));
}

/**
 * Where a press starts a sketch: empty canvas, a sketch already placed (drawing goes on over it), or a card with no
 * drawing surface of its own (a task, group, path resource, live document, row slot): the pen is modal there, so its
 * buttons draw too, and the sketch is attached to that card.
 */
export const SKETCH_HOST = '.react-flow__node.is-sketchable';
const OTHER_TARGETS = '.react-flow__node, .react-flow__edge, .react-flow__edgelabel-renderer, .react-flow__panel, .react-flow__nodesselection, .react-flow__handle, button, input, textarea, select, a';
export function startsInk(target: Element | null): boolean {
  if (!target?.closest('.react-flow__pane, .react-flow__viewport, .react-flow__renderer')) return false;
  const ink = target.closest('.design-resource-card.is-ink');
  return !!ink || !!target.closest(SKETCH_HOST) || !target.closest(OTHER_TARGETS);
}
/** The card a sketch started at `target` is attached to (its node id), if it was started on one. */
export function inkHost(target: Element | null): string | undefined {
  return target?.closest(SKETCH_HOST)?.getAttribute('data-id') ?? undefined;
}

type Flow = { screenToFlowPosition(point: { x: number; y: number }): { x: number; y: number }; getZoom(): number };
type Save = (strokes: InkStroke[], box: InkBox, host?: string) => Promise<void>;
/**
 * Strokes waiting to become one sketch. `save` is the one in effect when the sketch began, so it lands where it was
 * drawn; `host` is the card it was started on (none on empty canvas). A stroke on another host starts a new sketch.
 */
type Batch = { strokes: InkStroke[]; box: InkBox; save: Save; host?: string; timer?: ReturnType<typeof setTimeout> };
/** Whether a stroke started on `host` goes on with the sketch being drawn. */
export const joinsBatch = (batch: { box: InkBox; strokes: readonly InkStroke[]; host?: string }, stroke: InkStroke, host: string | undefined): boolean =>
  batch.host === host && joinsInk(batch.box, stroke) && fitsInk([...batch.strokes, stroke]);

/**
 * Pen and shape presses on empty canvas, or on a card without a drawing surface, while `drawing` is on. The press is taken before the canvas sees it, so it
 * never moves a sketch under it; Shift (box select), Space (pan), other buttons and the Ctrl/⌘/Alt modifiers keep
 * their canvas meaning. A sketch is saved once its strokes stop for a moment (the wait pauses while a stroke is being
 * drawn), when the next stroke starts away from it, when `scope` (the task area) changes, the tool is left or the
 * canvas goes away; until its card appears, its strokes stay drawn here.
 */
export function useCanvasInk({ surface, flow, drawing, scope, save, failed }: { surface: React.RefObject<HTMLElement | null>; flow: React.RefObject<Flow | undefined>; drawing: InkTool | undefined; scope: string | undefined; save: Save; failed(error: unknown): void }): InkStroke[] {
  const [shown, setShown] = useState<InkStroke[]>([]);
  const latest = useRef({ drawing, save, failed }); latest.current = { drawing, save, failed };
  const batch = useRef<Batch | undefined>(undefined), saving = useRef<InkStroke[]>([]), current = useRef<InkStroke | undefined>(undefined);
  const live = useRef(true), detach = useRef<(() => void) | undefined>(undefined);
  const refresh = () => { if (live.current) setShown([...saving.current, ...(batch.current?.strokes ?? []), ...(current.current ? [current.current] : [])]); };
  const flush = () => {
    const done = batch.current; batch.current = undefined; if (!done) return;
    clearTimeout(done.timer);
    saving.current = [...saving.current, ...done.strokes]; refresh();
    void done.save(done.strokes, done.box, done.host).catch(error => latest.current.failed(error)).finally(() => { saving.current = saving.current.filter(stroke => !done.strokes.includes(stroke)); refresh(); });
  };
  const wait = () => { const pending = batch.current; if (!pending) return; clearTimeout(pending.timer); pending.timer = setTimeout(flush, INK_JOIN_MS); };
  useEffect(() => {
    const element = surface.current; if (!element) return;
    const down = (event: PointerEvent) => {
      const tool = latest.current.drawing, view = flow.current;
      if (detach.current || !tool || !view || event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || spaceHeld() || !startsInk(event.target as Element)) return;
      event.preventDefault(); event.stopPropagation();
      // The sketch being drawn waits while this stroke is drawn.
      clearTimeout(batch.current?.timer);
      const zoom = view.getZoom(), points = [view.screenToFlowPosition({ x: event.clientX, y: event.clientY })], host = inkHost(event.target as Element);
      const move = (next: PointerEvent) => {
        if (next.pointerId !== event.pointerId) return;
        points.push(view.screenToFlowPosition({ x: next.clientX, y: next.clientY }));
        current.current = inkStroke(tool, points, zoom); refresh();
      };
      const stop = () => { window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', end, true); window.removeEventListener('pointercancel', end, true); detach.current = undefined; };
      const end = (last: PointerEvent) => {
        if (last.pointerId !== event.pointerId) return;
        stop();
        const stroke = last.type === 'pointerup' ? inkStroke(tool, points, zoom) : undefined; current.current = undefined;
        if (stroke && !fitsInk([stroke])) latest.current.failed(new Error(canvasInkText.strokeTooLarge));
        else if (stroke) {
          if (batch.current && !joinsBatch(batch.current, stroke, host)) flush();
          const strokes = [...(batch.current?.strokes ?? []), stroke];
          batch.current = { strokes, box: inkBounds(strokes), save: batch.current?.save ?? latest.current.save, ...(host ? { host } : {}) };
        }
        wait(); refresh();
      };
      window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', end, true); window.addEventListener('pointercancel', end, true);
      detach.current = () => { stop(); current.current = undefined; refresh(); };
    };
    // Capture on the surface: the canvas below never sees the press, so it starts no selection box and no card drag.
    element.addEventListener('pointerdown', down, true);
    return () => element.removeEventListener('pointerdown', down, true);
  }, [surface.current]);
  // Leaving the tool or the task area saves what was drawn there; a stroke still being drawn is dropped.
  useEffect(() => { if (!drawing) { detach.current?.(); flush(); } }, [!drawing]);
  useEffect(() => () => { detach.current?.(); flush(); }, [scope]);
  useEffect(() => () => { live.current = false; }, []);
  return shown;
}

/** The strokes not yet placed as a sketch card, drawn in canvas coordinates under the cards' layer. */
export function InkLayer({ strokes }: { strokes: readonly InkStroke[] }) {
  if (!strokes.length) return null;
  return h(ViewportPortal, { children: h('svg', { className: 'canvas-ink-live', 'aria-hidden': true, style: { position: 'absolute', left: 0, top: 0, width: 1, height: 1, overflow: 'visible', pointerEvents: 'none' } },
    ...strokes.map((stroke, index) => h('polyline', { key: index, points: stroke.points.map(point => `${point.x},${point.y}`).join(' '), fill: 'none', stroke: stroke.style.color, strokeWidth: strokePixels(stroke.style.width), strokeLinecap: 'round', strokeLinejoin: 'round' }))) });
}
