// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat, type CoordinateFrame, type Vec3 } from './contracts.js';
const metres = { m: 1, cm: 0.01, mm: 0.001 };
export function validateFrame(frame: CoordinateFrame): void {
  requireThat(frame && Object.hasOwn(metres, frame.unit) && Number.isFinite(frame.scale) && frame.scale > 0, 'invalid_frame');
  const vector = (v: number[]) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  requireThat(vector(frame.origin) && Array.isArray(frame.rotation) && frame.rotation.length === 3 && frame.rotation.every(vector), 'invalid_frame');
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const dot = frame.rotation[i].reduce((s, x, k) => s + x * frame.rotation[j][k], 0);
    requireThat(Math.abs(dot - (i === j ? 1 : 0)) < 1e-9, 'rotation_not_orthonormal');
  }
}
export function toWorld(point: Vec3, frame: CoordinateFrame): Vec3 {
  validateFrame(frame); requireThat(point.length === 3 && point.every(Number.isFinite), 'invalid_point');
  const scale = frame.scale * metres[frame.unit];
  return frame.rotation.map((row, i) => frame.origin[i] + row.reduce((s, x, k) => s + x * point[k] * scale, 0)) as Vec3;
}
export function fromWorld(point: Vec3, frame: CoordinateFrame): Vec3 {
  validateFrame(frame); requireThat(point.length === 3 && point.every(Number.isFinite), 'invalid_point');
  return [0,1,2].map(i => frame.rotation.reduce((s, row, j) => s + row[i] * (point[j] - frame.origin[j]), 0) / (frame.scale * metres[frame.unit])) as Vec3;
}
