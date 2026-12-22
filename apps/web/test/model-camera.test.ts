// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { CAMERA_PRESETS, cameraPreset, presetCamera, validModelCamera, type ModelBounds, type ModelCameraState } from '../src/model-camera.js';

const bounds: ModelBounds = { min: [-4, 10, -2], max: [8, 18, 6] };
test('all camera presets are pure, finite Y-up frames, including flat and point bounds', () => {
  const before = structuredClone(bounds);
  for (const box of [bounds, { min: [0, 0, 0], max: [0, 0, 0] }, { min: [-1, 0, -1], max: [1, 0, 1] }] as ModelBounds[]) {
    for (const preset of CAMERA_PRESETS) assert.equal(validModelCamera(presetCamera(preset, box)), true, preset);
  }
  const first = presetCamera('axon', bounds); first.target[0] = 999;
  assert.deepEqual(bounds, before); assert.deepEqual(presetCamera('axon', bounds).target, [2, 14, 2]);
});

test('plan looks down with a nondegenerate up; section is right-side and elevation is front', () => {
  const plan = presetCamera('plan', bounds), section = presetCamera('section', bounds), elevation = presetCamera('elevation', bounds);
  assert.deepEqual(plan.up, [0, 0, -1]);
  assert.equal(plan.position[0], plan.target[0]); assert.equal(plan.position[2], plan.target[2]); assert.ok(plan.position[1] > plan.target[1]);
  assert.deepEqual(section.position.slice(1), section.target.slice(1)); assert.ok(section.position[0] > section.target[0]);
  assert.deepEqual(elevation.position.slice(0, 2), elevation.target.slice(0, 2)); assert.ok(elevation.position[2] > elevation.target[2]);
});

test('axon is 45 degrees in plan and 35.264 degrees above the horizon', () => {
  const camera = presetCamera('axon', bounds), [x, y, z] = camera.position.map((value, axis) => value - camera.target[axis]!);
  assert.ok(Math.abs(Math.atan2(x!, z!) * 180 / Math.PI - 45) < 1e-8);
  assert.ok(Math.abs(Math.atan2(y!, Math.hypot(x!, z!)) * 180 / Math.PI - 35.26438968) < 1e-6);
});

test('street is horizontal at 1.6 metres above model ground; unknown view falls back to axon', () => {
  const camera = presetCamera('street', bounds);
  assert.equal(camera.position[1], 11.6); assert.equal(camera.target[1], 11.6); assert.deepEqual(camera.up, [0, 1, 0]);
  for (const preset of CAMERA_PRESETS) assert.equal(cameraPreset(preset), preset);
  assert.equal(cameraPreset('front'), 'axon'); assert.equal(cameraPreset(), 'axon');
});

test('persisted camera rejects degenerate orientation and invalid clipping planes', () => {
  const camera: ModelCameraState = { position: [3, 2, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 40, near: .01, far: 1000 };
  assert.equal(validModelCamera(camera), true);
  for (const invalid of [
    { ...camera, position: camera.target },
    { ...camera, up: camera.position },
    { ...camera, near: 0 },
    { ...camera, far: .001 },
    { ...camera, fov: 180 },
    { ...camera, position: [NaN, 0, 0] as [number, number, number] },
  ]) assert.equal(validModelCamera(invalid), false);
});
