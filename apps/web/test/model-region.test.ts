// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { screenRegionToWorldAabb, validRegionTransform, type RegionCoordinateTransform } from '../src/model-region.js';
import type { ModelCameraState } from '../src/model-camera.js';

const camera: ModelCameraState = { position: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 90, aspect: 1, near: .1, far: 1000 };
const bounds = { min: [-2, -2, -1] as [number, number, number], max: [2, 2, 1] as [number, number, number] };
const identity: RegionCoordinateTransform = { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], toFrame: { system: 'world_3d', unit: 'm' } };
const close = (actual: readonly number[], expected: readonly number[]) => actual.forEach((n, i) => assert.ok(Math.abs(n - expected[i]!) < 1e-7, `${actual} != ${expected}`));

test('screen region follows perspective depth and camera aspect, bounded by the model rather than the far plane', () => {
  const selected = screenRegionToWorldAabb({ x: .4, y: .4, width: .2, height: .2 }, camera, bounds, identity)!;
  close(selected.min, [-1.2, -1.2, -1]); close(selected.max, [1.2, 1.2, 1]);
  const wide = screenRegionToWorldAabb({ x: .4, y: .4, width: .2, height: .2 }, { ...camera, aspect: 2 }, bounds, identity)!;
  close(wide.min, [-2, -1.2, -1]); close(wide.max, [2, 1.2, 1]);
  const full = screenRegionToWorldAabb({ x: 0, y: 0, width: 1, height: 1 }, camera, bounds, identity)!;
  close(full.min, bounds.min); close(full.max, bounds.max);
});

test('unit conversion precedes the row-major affine matrix, including rotation, translation and reflected axes', () => {
  const transform = { ...identity, unitScale: 1000, toFrame: { system: 'world_3d', unit: 'mm' }, matrix: [0, -1, 0, 100, 1, 0, 0, 200, 0, 0, -1, 7500, 0, 0, 0, 1] };
  const selected = screenRegionToWorldAabb({ x: .5, y: .25, width: .25, height: .25 }, camera, bounds, transform)!;
  close(selected.min, [-1900, 200, 6500]); close(selected.max, [100, 2200, 8500]);
  assert.equal(selected.unit, 'mm');
});

test('a rotated camera changes the selection and transformed intersection vertices give a tight AABB', () => {
  const turned = { ...camera, position: [5, 0, 0] as [number, number, number] };
  const selected = screenRegionToWorldAabb({ x: .4, y: .4, width: .2, height: .2 }, turned, bounds, identity)!;
  close(selected.min, [-2, -1.4, -1]); close(selected.max, [2, 1.4, 1]);
  // A 45-degree world rotation: max x+y occurs on the actual frustum vertex, not
  // at a corner of an intermediate camera-space AABB that lies outside the frustum.
  const c = Math.SQRT1_2;
  const rotated = { ...identity, matrix: [c, 0, c, 0, 0, 1, 0, 0, -c, 0, c, 0, 0, 0, 0, 1] };
  const result = screenRegionToWorldAabb({ x: .4, y: .4, width: .2, height: .2 }, camera, bounds, rotated)!;
  close(result.min, [-2.2 * c, -1.2, -2.2 * c]); close(result.max, [1.8 * c, 1.2, 1.8 * c]);
});

test('empty, behind-camera, zero-area and invalid selections never create a region', () => {
  assert.equal(screenRegionToWorldAabb({ x: 0, y: 0, width: .01, height: .01 }, camera, bounds, identity), undefined);
  assert.equal(screenRegionToWorldAabb({ x: .5, y: .5, width: 0, height: 1 }, camera, bounds, identity), undefined);
  assert.equal(screenRegionToWorldAabb({ x: 2, y: 0, width: 1, height: 1 }, camera, bounds, identity), undefined);
  assert.equal(screenRegionToWorldAabb({ x: 0, y: 0, width: 1, height: 1 }, { ...camera, target: [0, 0, 10] }, bounds, identity), undefined);
  assert.equal(validRegionTransform({ ...identity, matrix: [] }), false);
  assert.equal(validRegionTransform({ ...identity, unitScale: 0 }), false);
  assert.equal(validRegionTransform({ ...identity, matrix: identity.matrix.map(() => 0) }), false);
  assert.equal(validRegionTransform({ ...identity, toFrame: { system: 'view_2d', unit: 'm' } }), false);
});
