// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { CompareCameraSession, type CompareSide } from '../src/design-canvas/compare-camera.js';
import { orbitDistanceRange, presetCamera, type ModelBounds, type ModelCameraState } from '../src/model-camera.js';

const box: ModelBounds = { min: [-2, 0, -3], max: [2, 6, 3] };
function viewer(session: CompareCameraSession, side: CompareSide, bounds = box) {
  let camera = presetCamera('axon', bounds);
  const restored: ModelCameraState[] = [];
  return {
    restored,
    move(next: ModelCameraState) { camera = next; session.changed(side); },
    access: {
      bounds: () => bounds,
      capture: () => camera,
      restore(next: ModelCameraState) { camera = next; restored.push(next); session.changed(side); },
    },
  };
}

test('compare shares either camera after 100 ms, keeps the last change, and suppresses restore feedback', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = new CompareCameraSession(), a = viewer(session, 'left'), b = viewer(session, 'right');
  session.connect('left', a.access); session.connect('right', b.access);
  const before = b.restored.length;
  a.move(presetCamera('plan', box)); a.move(presetCamera('elevation', box));
  t.mock.timers.tick(99); assert.equal(b.restored.length, before);
  t.mock.timers.tick(1); assert.deepEqual(b.access.capture(), a.access.capture());
  assert.deepEqual(b.access.capture(), presetCamera('elevation', box));
  t.mock.timers.tick(1000); assert.equal(b.restored.length, before + 1);
  b.move(presetCamera('street', box)); t.mock.timers.tick(100);
  assert.deepEqual(a.access.capture(), presetCamera('street', box));
  session.dispose();
});

test('late models and replacements use union bounds and the selected preset; all five presets apply to both', () => {
  const session = new CompareCameraSession(), a = viewer(session, 'left');
  const other: ModelBounds = { min: [4, -2, 0], max: [10, 2, 8] }, b = viewer(session, 'right', other);
  session.selectPreset('plan'); session.connect('left', a.access); session.connect('right', b.access);
  const combined: ModelBounds = { min: [-2, -2, -3], max: [10, 6, 8] };
  assert.deepEqual(a.access.capture(), presetCamera('plan', combined));
  assert.deepEqual(b.access.capture(), a.access.capture());
  for (const preset of ['plan', 'section', 'elevation', 'axon', 'street'] as const) {
    session.selectPreset(preset);
    assert.deepEqual(a.access.capture(), presetCamera(preset, combined));
    assert.deepEqual(b.access.capture(), a.access.capture());
  }
  session.disconnect('right'); session.connect('right', b.access);
  assert.deepEqual(b.access.capture(), presetCamera('street', combined));
  session.dispose();
});

test('unmount cancels pending camera captures; one model never schedules shared changes', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = new CompareCameraSession(), a = viewer(session, 'left'), b = viewer(session, 'right');
  session.connect('left', a.access);
  const before = a.restored.length;
  a.move(presetCamera('plan', box)); t.mock.timers.tick(100);
  assert.equal(a.restored.length, before);
  session.connect('right', b.access);
  a.move(presetCamera('section', box)); session.disconnect('left');
  const remaining = b.restored.length; t.mock.timers.tick(1000);
  assert.equal(b.restored.length, remaining);
  session.dispose();
});

/** Mirrors OrbitControls.update(): the restored position is clamped to the viewer's distance range. */
function clampingViewer(session: CompareCameraSession, side: CompareSide, own: ModelBounds) {
  let range = orbitDistanceRange(own), camera = presetCamera('axon', own);
  return {
    bounds: () => own,
    distanceRange(shared?: ModelBounds) { range = orbitDistanceRange(shared ?? own); },
    capture: () => camera,
    restore(next: ModelCameraState) {
      const offset = next.position.map((value, axis) => value - next.target[axis]!) as [number, number, number];
      const length = Math.hypot(...offset), clamped = Math.min(range.max, Math.max(range.min, length));
      camera = { ...next, position: offset.map((value, axis) => next.target[axis]! + value * clamped / length) as [number, number, number] };
      session.changed(side);
    },
  };
}

test('models of very different size capture the same shared camera after restore', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const small: ModelBounds = { min: [-1, -1, -1], max: [1, 1, 1] }, large: ModelBounds = { min: [-1000, -1000, -1000], max: [1000, 1000, 1000] };
  const session = new CompareCameraSession(), a = clampingViewer(session, 'left', small), b = clampingViewer(session, 'right', large);
  session.connect('left', a); session.connect('right', b);
  assert.deepEqual(a.capture(), b.capture());
  assert.deepEqual(a.capture(), presetCamera('axon', large));
  for (const preset of ['plan', 'street'] as const) { session.selectPreset(preset); assert.deepEqual(a.capture(), b.capture()); }
  const far = presetCamera('axon', large); a.restore(far); t.mock.timers.tick(100);
  assert.deepEqual(b.capture(), a.capture());
  session.disconnect('right');
  a.restore(far); assert.ok(Math.hypot(...a.capture().position) <= orbitDistanceRange(small).max * 1.000001, 'a lone model returns to its own range');
  session.dispose();
});
