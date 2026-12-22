// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { toSource, type OffsetPoint, type Size2D } from './annotation-layer.js';

export type { OffsetPoint, Size2D } from './annotation-layer.js';

/** Maps a click through object-fit:contain letterboxing into the immutable source image space. */
export function containedImagePoint(container: Size2D, image: Size2D, point: OffsetPoint): OffsetPoint | undefined {
  return toSource(container, image, point, 0);
}

/** Maps the displayed, possibly quarter-turned preview back to the immutable source page (see `annotation-layer.ts`). */
export function containedRotatedImagePoint(container: Size2D, image: Size2D, point: OffsetPoint, rotation: 0 | 90 | 180 | 270): OffsetPoint | undefined {
  return toSource(container, image, point, rotation);
}
