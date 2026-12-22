// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { annotationLayerText } from './annotation-layer.text.js';
import type { Annotation, ArtifactRef, Message, Point2D } from '@aimo/contracts/web';

export interface Size2D { width: number; height: number }
export interface OffsetPoint { x: number; y: number }
export interface Rect { left: number; top: number; width: number; height: number }
export type QuarterTurn = 0 | 90 | 180 | 270;

const finite = (...values: number[]): boolean => values.every(Number.isFinite);
const turned = (rotation: QuarterTurn): boolean => rotation === 90 || rotation === 270;

/**
 * The rectangle a quarter-turned image occupies when contained in a frame: the turned image is fitted
 * whole and centred. Drawing, hit-testing and flattening marks all go through this one box.
 */
export function displayBox(frame: Size2D, image: Size2D, rotation: QuarterTurn): Rect | undefined {
  if (!finite(frame.width, frame.height, image.width, image.height) || frame.width <= 0 || frame.height <= 0 || image.width <= 0 || image.height <= 0) return undefined;
  const shown = turned(rotation) ? { width: image.height, height: image.width } : image;
  const scale = Math.min(frame.width / shown.width, frame.height / shown.height), width = shown.width * scale, height = shown.height * scale;
  return { left: (frame.width - width) / 2, top: (frame.height - height) / 2, width, height };
}

/** A point of the displayed box (0..1, top-left origin) on the unrotated source page. */
export function unturn(point: Point2D, rotation: QuarterTurn): Point2D {
  if (rotation === 90) return { x: point.y, y: 1 - point.x };
  if (rotation === 180) return { x: 1 - point.x, y: 1 - point.y };
  if (rotation === 270) return { x: 1 - point.y, y: point.x };
  return { x: point.x, y: point.y };
}
/** A source page point (0..1) in the displayed box: the inverse of `unturn`. */
export function turn(point: Point2D, rotation: QuarterTurn): Point2D {
  if (rotation === 90) return { x: 1 - point.y, y: point.x };
  if (rotation === 180) return { x: 1 - point.x, y: 1 - point.y };
  if (rotation === 270) return { x: point.y, y: 1 - point.x };
  return { x: point.x, y: point.y };
}

/** Maps a frame point (px) to the normalized source page; undefined in the letterbox margins. */
export function toSource(frame: Size2D, image: Size2D, point: OffsetPoint, rotation: QuarterTurn): Point2D | undefined {
  const box = displayBox(frame, image, rotation);
  if (!box || !finite(point.x, point.y) || point.x < box.left || point.y < box.top || point.x > box.left + box.width || point.y > box.top + box.height) return undefined;
  return unturn({ x: Math.max(0, Math.min(1, (point.x - box.left) / box.width)), y: Math.max(0, Math.min(1, (point.y - box.top) / box.height)) }, rotation);
}

/** Maps a normalized source page point to the frame (px) where it is drawn. */
export function toDisplay(frame: Size2D, image: Size2D, source: Point2D, rotation: QuarterTurn): OffsetPoint | undefined {
  const box = displayBox(frame, image, rotation); if (!box || !finite(source.x, source.y)) return undefined;
  const shown = turn(source, rotation);
  return { x: box.left + shown.x * box.width, y: box.top + shown.y * box.height };
}

/** What a press in mark mode draws: 标记 (a click marks a point, a drag a box), a freehand line, or a shape spanning the drag. */
export type MarkTool = 'pin' | 'pen' | 'rect' | 'ellipse' | 'arrow';
export type ShapeTool = Exclude<MarkTool, 'pin' | 'pen'>;
/** A drag shorter than this (page fraction) is a click: it marks a point. */
export const MARK_DRAG_MIN = .01;
/** The most points one outline may carry (the contract's limit). */
export const MARK_POINTS_LIMIT = 4096;

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const rounded = (point: Point2D): Point2D => ({ x: Math.round(clamp01(point.x) * 1e4) / 1e4, y: Math.round(clamp01(point.y) * 1e4) / 1e4 });

/**
 * The outline of a shape dragged from `first` to `second` on the source page (0..1). `aspect` is the page's
 * width / height, so an arrow head keeps its angle on a page that is not square; quarter turns preserve it.
 */
export function shapePoints(tool: ShapeTool, first: Point2D, second: Point2D, aspect = 1): Point2D[] {
  const a = rounded(first), b = rounded(second);
  if (tool === 'rect') {
    const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x), top = Math.min(a.y, b.y), bottom = Math.max(a.y, b.y);
    return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }, { x: left, y: top }];
  }
  if (tool === 'ellipse') {
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2, rx = Math.abs(a.x - b.x) / 2, ry = Math.abs(a.y - b.y) / 2;
    return Array.from({ length: 49 }, (_, step) => rounded({ x: cx + rx * Math.cos(step / 48 * Math.PI * 2), y: cy + ry * Math.sin(step / 48 * Math.PI * 2) }));
  }
  // Arrow: the shaft, then the two barbs drawn out from the tip and back, as one line. Angles are taken in page proportions.
  const scale = aspect > 0 && Number.isFinite(aspect) ? aspect : 1, dx = (b.x - a.x) * scale, dy = b.y - a.y, length = Math.hypot(dx, dy);
  if (!length) return [a, b];
  const head = Math.min(length * .3, .08), angle = Math.atan2(dy, dx);
  const barb = (side: number): Point2D => rounded({ x: b.x - head * Math.cos(angle + side * Math.PI / 7) / scale, y: b.y - head * Math.sin(angle + side * Math.PI / 7) });
  return [a, b, barb(1), b, barb(-1)];
}

/** A freehand line kept light: points closer than `step` to the last kept one are dropped, and at most the contract's limit remain. */
export function thinStroke(points: readonly Point2D[], step = .002): Point2D[] {
  const kept: Point2D[] = [];
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    const last = kept.at(-1), next = rounded(point);
    if (!last || Math.hypot(next.x - last.x, next.y - last.y) >= step) kept.push(next);
  }
  const end = points.length ? rounded(points.at(-1)!) : undefined, last = kept.at(-1);
  if (end && last && (end.x !== last.x || end.y !== last.y)) kept.push(end);
  if (kept.length <= MARK_POINTS_LIMIT) return kept;
  const every = (kept.length - 1) / (MARK_POINTS_LIMIT - 1);
  return Array.from({ length: MARK_POINTS_LIMIT }, (_, index) => kept[Math.round(index * every)]!);
}

/** The bounding box of a drawn outline as its two corners, for stores that keep only a box. */
export function outlineBounds(points: readonly Point2D[]): { first: Point2D; second: Point2D } {
  const xs = points.map(point => point.x), ys = points.map(point => point.y);
  return { first: { x: Math.min(...xs), y: Math.min(...ys) }, second: { x: Math.max(...xs), y: Math.max(...ys) } };
}
/** Whether an outline spans more than a click. */
export const outlineSpans = (points: readonly Point2D[]): boolean => { const { first, second } = outlineBounds(points); return Math.hypot(second.x - first.x, second.y - first.y) > MARK_DRAG_MIN; };

export const MARK_TEXT_LIMIT = 2000;
/** The text a mark is saved with: trimmed, 1–2000 characters; undefined when it cannot be saved. */
export function markText(value: string): string | undefined {
  const text = value.trim();
  return text && text.length <= MARK_TEXT_LIMIT ? text : undefined;
}

/**
 * New marks get ids that sort by creation time, so their numbers survive an edit (which the board
 * stores as remove-and-append) and an undone delete. Earlier marks keep their board order, first.
 */
export function newMarkId(now = Date.now(), random: string = crypto.randomUUID()): string {
  return `mark:${now.toString(36).padStart(10, '0')}:${random}`;
}
const createdAt = (annotationId: string): string | undefined => /^mark:([0-9a-z]{10}):/.exec(annotationId)?.[1];

/** Marks in creation order; numbers are positions in this order per page. */
export function inCreationOrder<T extends Pick<Annotation, 'annotationId'>>(annotations: readonly T[]): T[] {
  return annotations.map((value, index) => ({ value, index, key: createdAt(value.annotationId) }))
    .sort((a, b) => a.key === b.key ? a.index - b.index : a.key === undefined ? -1 : b.key === undefined ? 1 : a.key < b.key ? -1 : 1)
    .map(entry => entry.value);
}

const sameRef = (a: ArtifactRef, b: ArtifactRef): boolean => a.artifactId === b.artifactId && a.version === b.version;
/** The marks of one page of one exact version, numbered 1.. in creation order. */
export function pageMarks(annotations: readonly Annotation[] | undefined, ref: ArtifactRef, pageId: string): Annotation[] {
  return inCreationOrder((annotations ?? []).filter(value => sameRef(value.artifactRef, ref) && value.pageId === pageId));
}
/** Page numbers (from `page-N` ids) of one version that carry marks, ascending. */
export function markedPageNumbers(annotations: readonly Annotation[] | undefined, ref: ArtifactRef): number[] {
  const pages = new Set((annotations ?? []).filter(value => sameRef(value.artifactRef, ref)).map(value => Number(/^page-(\d+)$/.exec(value.pageId)?.[1])).filter(value => Number.isSafeInteger(value) && value > 0));
  return [...pages].sort((a, b) => a - b);
}

/** Where one numbered mark is drawn in a displayed box, in box fractions (0..1). */
export type PlacedMark =
  | { number: number; annotationId: string; kind: 'point'; at: Point2D; text: string }
  | { number: number; annotationId: string; kind: 'region'; points: Point2D[]; label: Point2D; text?: string };
/** Numbered marks as drawn in a box turned by `rotation`; the label of a region sits at its displayed top-left. */
export function placeMarks(marks: readonly Annotation[], rotation: QuarterTurn): PlacedMark[] {
  return marks.map((mark, index) => {
    if (mark.kind === 'text') return { number: index + 1, annotationId: mark.annotationId, kind: 'point' as const, at: turn(mark.position, rotation), text: mark.text };
    const points = mark.points.map(point => turn(point, rotation));
    return { number: index + 1, annotationId: mark.annotationId, kind: 'region' as const, points, label: { x: Math.min(...points.map(point => point.x)), y: Math.min(...points.map(point => point.y)) }, ...(mark.text ? { text: mark.text } : {}) };
  });
}

/** One line per mark for lists and hover text. */
export function markSummary(mark: Annotation): string {
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  if (mark.kind === 'text') return annotationLayerText.position(percent(mark.position.x), percent(mark.position.y));
  const xs = mark.points.map(point => point.x), ys = mark.points.map(point => point.y);
  return annotationLayerText.region(percent(Math.min(...xs)), percent(Math.min(...ys)), percent(Math.max(...xs)), percent(Math.max(...ys)));
}
export const markTextOf = (mark: Annotation): string => mark.text ?? '';


export type CanvasAuthorKind = 'human' | 'agent';
/** Author is provenance, never inferred from a selected colour or a mark's label. */
export function canvasAuthor(value: unknown): CanvasAuthorKind {
  const author = value && typeof value === 'object' ? (value as { author?: { kind?: unknown } }).author : undefined;
  return author?.kind === 'agent' ? 'agent' : 'human';
}
export const canvasAuthorColor = (author: CanvasAuthorKind): string => author === 'agent' ? 'var(--md-sys-color-tertiary)' : 'var(--md-sys-color-on-surface)';
export type MarkAuthorVisibility = Record<CanvasAuthorKind, boolean>;
export const ALL_MARK_AUTHORS: Readonly<MarkAuthorVisibility> = { human: true, agent: true };
export type MarkAuthorResolver = (mark: Annotation) => CanvasAuthorKind;
export function markAuthorVisible(mark: Annotation, authors: Readonly<MarkAuthorVisibility> = ALL_MARK_AUTHORS, authorOf: MarkAuthorResolver = canvasAuthor): boolean { return authors[authorOf(mark)]; }


/** Cloud keeps the Annotation wire shape unchanged and publishes its author in an aimo_annotation receipt. */
export interface AnnotationAuthor { kind: CanvasAuthorKind; runId?: string; toolCallId?: string }
export function annotationAuthors(boardId: string, messages: readonly Message[]): Map<string, AnnotationAuthor> {
  const authors = new Map<string, AnnotationAuthor>();
  for (const message of [...messages].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))) {
    if (message.tool?.name !== 'aimo_annotation' || message.incomplete || message.text.length > 65536) continue;
    try {
      const value = JSON.parse(message.text);
      if (!value || value.boardId !== boardId || !Array.isArray(value.annotationIds) || value.annotationIds.length > 8 || !value.annotationIds.every((id: unknown) => typeof id === 'string') || !['human', 'agent'].includes(value.author?.kind)) continue;
      for (const id of value.annotationIds) authors.set(id, { kind: value.author.kind, ...(typeof value.author.runId === 'string' ? { runId: value.author.runId } : {}), ...(typeof value.author.toolCallId === 'string' ? { toolCallId: value.author.toolCallId } : {}) });
    } catch { /* Invalid receipts never infer authors from colours or annotation IDs. */ }
  }
  return authors;
}
