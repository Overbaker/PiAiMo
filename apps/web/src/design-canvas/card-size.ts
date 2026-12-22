// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CanvasPlacement, CanvasTaskArea } from '@aimo/contracts/web';
import type { CanvasEdit } from './canvas-history.js';

type Box = { x: number; y: number; width: number; height: number };

/** Limits of a card resized by hand. */
export const RESIZE_BOUNDS = { minWidth: 200, minHeight: 120, maxWidth: 1200, maxHeight: 1600 } as const;
/** Limits of a text card that fits its content; beyond `max` the content scrolls. */
export const AUTO_HEIGHT = { min: 140, max: 520 } as const;
/** Smaller measured changes are layout noise, not new content. */
export const FIT_TOLERANCE = 2;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * The height a card is shown at: a hand-sized card keeps its saved height; a fitting card follows its measured
 * content within AUTO_HEIGHT; until it is measured, the saved height stands. The fitted height is never saved.
 */
export function shownHeight(stored: number, sizing: CanvasPlacement['sizing'], fits: boolean, measured: number | undefined): number {
  if (sizing === 'manual' || !fits || measured === undefined) return stored;
  return Math.round(clamp(measured, AUTO_HEIGHT.min, AUTO_HEIGHT.max));
}

/** An intent card's shown height: hand-sized keeps its size; otherwise its measured content, at least AUTO_HEIGHT.min, with no upper limit. */
export function intentCardHeight(placement: Pick<CanvasPlacement, 'height' | 'sizing'>, measured: number | undefined): number {
  return placement.sizing === 'manual' || measured === undefined ? placement.height : Math.round(Math.max(AUTO_HEIGHT.min, measured));
}

/**
 * The card's content height independent of its current box. `region` is the card's single flexible, scrolling
 * part and `inner` its natural-height child: everything outside the region keeps its size, so the card needs
 * what it has now, less the region's box, plus the region's padding and its content.
 * Layout pixels (offsetHeight/clientHeight), so the canvas zoom does not change the result.
 */
export function naturalHeight(card: { offsetHeight: number }, region: { clientHeight: number; paddingY: number }, inner: { offsetHeight: number }): number {
  return Math.ceil(card.offsetHeight - region.clientHeight + region.paddingY + inner.offsetHeight);
}

/** A dragged box within RESIZE_BOUNDS, in whole pixels. */
export function boundedBox(box: Box): Box {
  return {
    x: Math.round(box.x), y: Math.round(box.y),
    width: Math.round(clamp(box.width, RESIZE_BOUNDS.minWidth, RESIZE_BOUNDS.maxWidth)),
    height: Math.round(clamp(box.height, RESIZE_BOUNDS.minHeight, RESIZE_BOUNDS.maxHeight)),
  };
}

const patchOf = (area: CanvasTaskArea, placementId: string, change: (placement: CanvasPlacement) => CanvasPlacement): Extract<CanvasEdit, { kind: 'patch' }> => {
  const index = area.placements.findIndex(value => value.placementId === placementId), before = area.placements[index];
  return before ? { kind: 'patch', changes: [{ placementId, index, before, after: change(before) }] } : { kind: 'patch', changes: [] };
};

/** One undoable edit: the card takes the dragged box and is marked as sized by hand. */
export function resizePatch(area: CanvasTaskArea, placementId: string, box: Box): Extract<CanvasEdit, { kind: 'patch' }> {
  const next = boundedBox(box);
  return patchOf(area, placementId, placement => ({ ...placement, position: { x: next.x, y: next.y }, width: next.width, height: next.height, sizing: 'manual' }));
}

/** One undoable edit: the card fits its content again; its saved box stays for undo and for older views. */
export function restoreAutoPatch(area: CanvasTaskArea, placementId: string): Extract<CanvasEdit, { kind: 'patch' }> {
  return patchOf(area, placementId, ({ sizing: _sizing, ...placement }) => placement);
}

/** Display-only row heights, including slots. Measurements are natural content heights, never saved boxes. */
export function sharedOutputHeights(rows: readonly { ids: readonly string[] }[], stored: ReadonlyMap<string, number>, measured: Readonly<Record<string, number | undefined>>): Map<string, number> {
  const result = new Map<string, number>();
  for (const row of rows) {
    const height = Math.min(AUTO_HEIGHT.max, Math.max(AUTO_HEIGHT.min, ...row.ids.map(id => measured[id] ?? stored.get(id) ?? 260)));
    for (const id of row.ids) result.set(id, Math.round(height));
  }
  return result;
}
