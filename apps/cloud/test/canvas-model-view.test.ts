// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasModelView } from '@aimo/contracts';
import { validateModelViewGeometry } from '../src/canvas/model-view-validation.js';

test('model view regions cannot escape their captured viewport', () => {
  const view: CanvasModelView = { artifactRef: { artifactId: 'model', version: 1 }, meaning: 'visual_reference', camera: { position: [3, 2, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 40, near: .01, far: 1000 }, region: { x: .2, y: .25, width: .5, height: .5 } };
  assert.doesNotThrow(() => validateModelViewGeometry(view));
  assert.throws(() => validateModelViewGeometry({ ...view, region: { x: .8, y: .2, width: .4, height: .5 } }), /inside the captured viewport/);
  assert.throws(() => validateModelViewGeometry({ ...view, camera: { ...view.camera, target: view.camera.position } }), /nondegenerate/);
});
