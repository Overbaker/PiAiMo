// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
export interface ModelCameraState {
  position: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  fov: number;
  aspect?: number;
  near: number;
  far: number;
}

export const CAMERA_PRESETS = ['plan', 'section', 'elevation', 'axon', 'street'] as const;
export type CameraPreset = typeof CAMERA_PRESETS[number];
export interface ModelBounds { min: [number, number, number]; max: [number, number, number] }

export function cameraPreset(value?: string): CameraPreset {
  return CAMERA_PRESETS.includes(value as CameraPreset) ? value as CameraPreset : 'axon';
}

/** glTF is Y-up. Bounds and returned camera are independent of any saved placement view. */
/** Orbit distance limits the viewer applies for these bounds; shared views use one range from union bounds. */
export function orbitDistanceRange(bounds: ModelBounds): { min: number; max: number } {
  const radius = Math.max(Math.hypot(...bounds.max.map((value, axis) => value - bounds.min[axis]!)) / 2, .001);
  return { min: radius / 100, max: radius * 100 };
}

export function presetCamera(preset: CameraPreset, bounds: ModelBounds): ModelCameraState {
  const target = bounds.min.map((value, axis) => (value + bounds.max[axis]!) / 2) as ModelCameraState['target'];
  const radius = Math.max(Math.hypot(...bounds.max.map((value, axis) => value - bounds.min[axis]!)) / 2, .001);
  // A narrow field of view gives the plan an orthographic feel without changing viewer projection.
  const fov = preset === 'plan' ? 10 : 40;
  const distance = radius / Math.sin(fov * Math.PI / 360) * 1.12;
  const direction: [number, number, number] = preset === 'plan' ? [0, 1, 0]
    : preset === 'section' ? [1, 0, 0]
    : preset === 'elevation' || preset === 'street' ? [0, 0, 1]
    : [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)];
  if (preset === 'street') target[1] = bounds.min[1] + 1.6;
  return {
    position: target.map((value, axis) => value + direction[axis]! * distance) as ModelCameraState['position'],
    target, up: preset === 'plan' ? [0, 0, -1] : [0, 1, 0], fov,
    near: Math.max(radius / 10000, .00001), far: Math.max(radius * 1000, distance * 2),
  };
}

/** Reject degenerate camera frames before passing persisted data to the renderer. */
export function validModelCamera(value: ModelCameraState): boolean {
  const vectors = [value.position, value.target, value.up];
  if (!vectors.every(vector => Array.isArray(vector) && vector.length === 3 && vector.every(n => Number.isFinite(n) && Math.abs(n) <= 1e15))) return false;
  const direction = value.position.map((n, i) => n - value.target[i]!);
  const cross = [direction[1]! * value.up[2] - direction[2]! * value.up[1], direction[2]! * value.up[0] - direction[0]! * value.up[2], direction[0]! * value.up[1] - direction[1]! * value.up[0]];
  return Math.hypot(...direction) > 1e-10 && Math.hypot(...value.up) > 1e-10 && Math.hypot(...cross) > 1e-10
    && (value.aspect === undefined || Number.isFinite(value.aspect) && value.aspect > 0 && value.aspect <= 10000)
    && Number.isFinite(value.fov) && value.fov > 0 && value.fov < 180
    && Number.isFinite(value.near) && Number.isFinite(value.far) && value.near > 0 && value.far > value.near;
}
