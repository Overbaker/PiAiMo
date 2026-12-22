// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { containedImagePoint, containedRotatedImagePoint } from '../src/design-canvas/image-point.js';

test('contained image clicks retain source coordinates and reject letterbox margins', () => {
  assert.deepEqual(containedImagePoint({ width: 400, height: 300 }, { width: 400, height: 200 }, { x: 200, y: 150 }), { x: .5, y: .5 });
  assert.equal(containedImagePoint({ width: 400, height: 300 }, { width: 400, height: 200 }, { x: 200, y: 20 }), undefined);
  assert.deepEqual(containedImagePoint({ width: 200, height: 400 }, { width: 100, height: 200 }, { x: 0, y: 400 }), { x: 0, y: 1 });
  assert.equal(containedImagePoint({ width: 0, height: 100 }, { width: 1, height: 1 }, { x: 0, y: 0 }), undefined);
});

test('quarter-turn previews map drag anchors back to the same source page coordinates', () => {
  const container = { width: 300, height: 300 }, source = { width: 400, height: 200 };
  assert.deepEqual(containedRotatedImagePoint(container, source, { x: 150, y: 75 }, 90), { x: 0.25, y: 0.5 });
  assert.deepEqual(containedRotatedImagePoint(container, source, { x: 225, y: 150 }, 180), { x: 0.25, y: 0.5 });
  assert.deepEqual(containedRotatedImagePoint(container, source, { x: 150, y: 225 }, 270), { x: 0.25, y: 0.5 });
  assert.equal(containedRotatedImagePoint(container, source, { x: 20, y: 150 }, 90), undefined);
});
