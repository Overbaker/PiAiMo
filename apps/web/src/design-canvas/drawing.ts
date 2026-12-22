// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { drawingText } from './drawing.text.js';
import type { Point2D } from '@aimo/contracts/web';
import { unturn, type QuarterTurn } from './annotation-layer.js';

/**
 * Drawing straight onto a card's picture (canvas pen and shape tools). Points are worked out in the displayed
 * picture (0..1 of the box as shown, rotation included) and saved on the unrotated source page, like every mark.
 */
export type ShapeKind = 'rect' | 'ellipse' | 'arrow' | 'line';
export interface DrawStyle { color: string; width: number }
export interface DrawingSettings { pen: DrawStyle; shape: ShapeKind }

/** What the strokes mean, by colour; the colour is saved with the mark, so the meaning travels with it. */
export const penColors = [
  { id: 'change', label: drawingText.change, color: '#c8372d' }, // color-literal-ok: persisted annotation data
  { id: 'reference', label: drawingText.reference, color: '#2c6bb5' }, // color-literal-ok: persisted annotation data
  { id: 'highlight', label: drawingText.highlight, color: '#e5b200b3' }, // color-literal-ok: persisted annotation data
] as const;
/** Stored widths are in the mark's normalized space (the contract allows 0.01–100); `strokePixels` draws them. */
export const penWidths = [{ id: 'thin', label: drawingText.thin, width: .02 }, { id: 'medium', label: drawingText.medium, width: .04 }, { id: 'thick', label: drawingText.thick, width: .08 }] as const;
export const shapeKinds: ReadonlyArray<{ kind: ShapeKind; label: string }> = [{ kind: 'rect', label: drawingText.rectangle }, { kind: 'ellipse', label: drawingText.ellipse }, { kind: 'arrow', label: drawingText.arrow }, { kind: 'line', label: drawingText.line }];
export const defaultDrawing: DrawingSettings = { pen: { color: penColors[0].color, width: penWidths[1].width }, shape: 'rect' };

/** On-screen line width of a stored width; earlier region marks (0.01) draw at the thinnest. */
export const strokePixels = (width: number): number => Math.min(16, Math.max(2, Math.round(width * 100)));

/** At most this many points per mark (the contract's limit). */
export const MAX_POINTS = 4096;
/**
 * A freehand line kept light: points closer than `minStep` (box fractions) to the last kept one are dropped, the
 * last point is always kept, and a line still too long is sampled evenly. A tap stays a dot (two equal points).
 */
export function thinStroke(points: readonly Point2D[], minStep = .002, max = MAX_POINTS): Point2D[] {
  if (!points.length) return [];
  const kept: Point2D[] = [points[0]!];
  for (const point of points.slice(1)) { const last = kept.at(-1)!; if (Math.hypot(point.x - last.x, point.y - last.y) >= minStep) kept.push(point); }
  const end = points.at(-1)!; if (kept.at(-1) !== end) kept.push(end);
  if (kept.length === 1) kept.push({ ...kept[0]! });
  if (kept.length <= max) return kept;
  return Array.from({ length: max }, (_, index) => kept[Math.round(index * (kept.length - 1) / (max - 1))]!);
}

/**
 * The outline of a shape dragged from `a` to `b` (box fractions). `box` is the shown size in pixels, so an
 * arrow head keeps its angle on a non-square picture.
 */
export function shapePoints(kind: ShapeKind, a: Point2D, b: Point2D, box: { width: number; height: number }): Point2D[] {
  if (kind === 'line') return [a, b];
  if (kind === 'rect') return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }, a];
  if (kind === 'ellipse') {
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2, rx = Math.abs(b.x - a.x) / 2, ry = Math.abs(b.y - a.y) / 2;
    return Array.from({ length: 49 }, (_, index) => { const angle = index / 48 * Math.PI * 2; return { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) }; });
  }
  // Arrow: the shaft, then both sides of the head drawn back from the tip, in pixels so the head is not skewed.
  const ax = a.x * box.width, ay = a.y * box.height, bx = b.x * box.width, by = b.y * box.height, length = Math.hypot(bx - ax, by - ay);
  if (!length) return [a, b];
  const head = Math.min(length * .3, 28), angle = Math.atan2(by - ay, bx - ax), spread = Math.PI / 7;
  const side = (turnBy: number): Point2D => ({ x: (bx - head * Math.cos(angle + turnBy)) / box.width, y: (by - head * Math.sin(angle + turnBy)) / box.height });
  return [a, b, side(spread), b, side(-spread)];
}

const clamp = (value: number): number => Math.min(1, Math.max(0, value));
/** Box points as saved on the source page: unrotated and kept inside the page. */
export function toSourcePoints(points: readonly Point2D[], rotation: QuarterTurn): Point2D[] {
  return points.map(point => { const source = unturn({ x: clamp(point.x), y: clamp(point.y) }, rotation); return { x: Math.round(source.x * 1e5) / 1e5, y: Math.round(source.y * 1e5) / 1e5 }; });
}

const storageKey = (principalId: string | undefined): string => `aimo.canvas.drawing.${principalId ?? 'anonymous'}`;
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;
/** The pen and shape this user chose last; anything unreadable starts from the defaults. */
export function storedDrawing(principalId: string | undefined, storage: Storage | undefined = globalThis.localStorage): DrawingSettings {
  try {
    const value = JSON.parse(storage?.getItem(storageKey(principalId)) ?? 'null') as Partial<DrawingSettings> | null;
    const color = penColors.find(entry => entry.color === value?.pen?.color)?.color ?? defaultDrawing.pen.color;
    const width = penWidths.find(entry => entry.width === value?.pen?.width)?.width ?? defaultDrawing.pen.width;
    const shape = shapeKinds.find(entry => entry.kind === value?.shape)?.kind ?? defaultDrawing.shape;
    return { pen: { color, width }, shape };
  } catch { return defaultDrawing; }
}
export function storeDrawing(principalId: string | undefined, settings: DrawingSettings, storage: Storage | undefined = globalThis.localStorage): void {
  try { storage?.setItem(storageKey(principalId), JSON.stringify(settings)); } catch { /* the pen preference is optional */ }
}

/** Whether Space, the pan key, is held: a press on a picture then pans the canvas instead of drawing. */
let space = false;
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', event => { if (event.code === 'Space') space = true; }, true);
  window.addEventListener('keyup', event => { if (event.code === 'Space') space = false; }, true);
  window.addEventListener('blur', () => { space = false; });
}
export const spaceHeld = (): boolean => space;
