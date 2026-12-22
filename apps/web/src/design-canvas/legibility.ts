// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Legible zoom (aimo-legible-zoom): what a card shows follows how large its text is on screen, not fixed zoom tiers.
 * Three constants (D1), three states (D2), three width buckets (D3). Everything here is derived per frame and never
 * persisted; it changes only paint (D6), so placements, heights and fitting never take zoom as an input.
 */

/** Smallest legible body text, in screen pixels. */
export const BODY_MIN = 9;
/** Smallest legible label (card titles, stage strips, group titles, count chips), in screen pixels. */
export const LABEL_MIN = 12;
/** Narrowest on-screen card that still holds a legible label (about eight 12 px characters). */
export const MERGE_W = 96;
/** The existing semantic-zoom hysteresis, in zoom units, so a zoom resting on a threshold does not flicker. */
export const LEGIBILITY_HYSTERESIS = 0.01;

export type SizeBucket = 's' | 'm' | 'l';
export type CardLegibility = 'full' | 'title' | 'merge';
export const SIZE_BUCKETS: readonly SizeBucket[] = ['s', 'm', 'l'];

/**
 * Bucket edges in card width. 667 is where the card body clamp (design-canvas.css `--card-body-size`) reaches its
 * 14 px cap; 333 is where it leaves its 12 px floor, so every card below 450 reads at 12–12.7 px.
 */
export const BUCKET_EDGES = { m: 450, l: 667 } as const;
/** The body size clamp of `.design-resource-card`: clamp(12px, 10px + .6cqi, 14px). The CSS is the one truth; a unit test binds the two. */
export const BODY_CLAMP = { min: 12, base: 10, perWidth: 0.006, max: 14 } as const;

export const sizeBucket = (width: number | undefined): SizeBucket => (width ?? 0) >= BUCKET_EDGES.l ? 'l' : (width ?? 0) >= BUCKET_EDGES.m ? 'm' : 's';
export const cardBodySize = (width: number): number => Math.min(BODY_CLAMP.max, Math.max(BODY_CLAMP.min, BODY_CLAMP.base + BODY_CLAMP.perWidth * width));

/** The narrowest width each bucket's body threshold is computed for, so no card of the bucket loses its body while still legible. */
const bodyWidth: Record<SizeBucket, number> = { s: 0, m: BUCKET_EDGES.m, l: BUCKET_EDGES.l };
/** The width each bucket's merge threshold is computed for: the canvas's ordinary 340 wide card for `s`, the bucket edge otherwise. */
const mergeWidth: Record<SizeBucket, number> = { s: 340, m: BUCKET_EDGES.m, l: BUCKET_EDGES.l };

/** Below this zoom a bucket's body text is under BODY_MIN screen pixels. */
export const bodyZoom: Readonly<Record<SizeBucket, number>> = Object.fromEntries(SIZE_BUCKETS.map(bucket => [bucket, BODY_MIN / cardBodySize(bodyWidth[bucket])])) as Record<SizeBucket, number>;
/** Below this zoom a row whose widest card is in the bucket is narrower on screen than MERGE_W. */
export const mergeZoom: Readonly<Record<SizeBucket, number>> = Object.fromEntries(SIZE_BUCKETS.map(bucket => [bucket, MERGE_W / mergeWidth[bucket]])) as Record<SizeBucket, number>;

/** The surface classes: `body-<b>` while that bucket's body is legible, `merge-<b>` while that bucket's settled rows fold into stage strips. */
export const LEGIBILITY_CLASSES: readonly string[] = SIZE_BUCKETS.flatMap(bucket => [`body-${bucket}`, `merge-${bucket}`]);

/**
 * The surface classes at `zoom`. With the previous classes, each threshold shifts by the hysteresis away from the
 * current state; without them (first frame) the bare thresholds apply.
 */
export function surfaceClasses(zoom: number, previous?: ReadonlySet<string>): Set<string> {
  const shift = (name: string, on: boolean): number => previous ? (previous.has(name) === on ? -LEGIBILITY_HYSTERESIS : LEGIBILITY_HYSTERESIS) : 0;
  const classes = new Set<string>();
  for (const bucket of SIZE_BUCKETS) {
    if (zoom >= bodyZoom[bucket] + shift(`body-${bucket}`, true)) classes.add(`body-${bucket}`);
    // Merged is the "on" state of merge-<b>; staying merged needs zoom to rise past the threshold plus the hysteresis.
    if (zoom < mergeZoom[bucket] - shift(`merge-${bucket}`, true)) classes.add(`merge-${bucket}`);
  }
  return classes;
}

/** What one card of `width` shows at `zoom` (settled rows only merge; unsettled rows stay at `title`). */
export function cardLegibility(width: number, zoom: number, settled = true): CardLegibility {
  const bucket = sizeBucket(width);
  if (settled && zoom < mergeZoom[bucket]) return 'merge';
  return zoom >= bodyZoom[bucket] ? 'full' : 'title';
}

/** Matches a card whose body is hidden for legibility; content fitting does not measure such a card (D6). */
export const LEGIBILITY_HIDDEN_SELECTOR = SIZE_BUCKETS.map(bucket => `.design-flow-surface:not(.body-${bucket}) .size-${bucket}`).join(', ');
