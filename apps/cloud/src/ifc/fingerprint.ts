// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ViewCaptureRecord } from '@aimo/contracts';
import { digest } from '../store.js';

export type CaptureObject = ViewCaptureRecord['selection']['objects'][number];
export interface ObjectMetrics { area?: number; volume?: number; length?: number; isClosed?: boolean }
const millimetres: Record<string, number> = { millimeters: 1, millimetres: 1, mm: 1, centimeters: 10, cm: 10, meters: 1000, metres: 1000, m: 1000, inches: 25.4, feet: 304.8 };
const relative = (n: number | undefined) => n === undefined || !Number.isFinite(n) ? null : n === 0 ? 0 : Number(n.toPrecision(4));
/** Identity and location are deliberately absent: translated copies share geometry. Units remain part of identity. */
export function objectFingerprint(object: CaptureObject, units?: ViewCaptureRecord['units'], metrics: ObjectMetrics = {}): string {
  const unit = units?.model ?? 'unknown', scale = millimetres[unit.toLowerCase()];
  const dimensions = object.bbox ? (['x', 'y', 'z'] as const).map(axis => {
    const length = object.bbox!.max[axis] - object.bbox!.min[axis];
    return scale ? Math.round(length * scale) : relative(length);
  }) : null;
  return digest({ type: object.type, layer: object.layer, units: unit, dimensions, area: relative(metrics.area), volume: relative(metrics.volume), isClosed: metrics.isClosed ?? null });
}
