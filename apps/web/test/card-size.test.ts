// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasPlacement, CanvasTaskArea } from '@aimo/contracts/web';
import { applyCanvasEdit, isEmptyEdit } from '../src/design-canvas/canvas-history.js';
import { AUTO_HEIGHT, RESIZE_BOUNDS, boundedBox, naturalHeight, resizePatch, restoreAutoPatch, shownHeight } from '../src/design-canvas/card-size.js';

const card = (placementId: string, extra: Partial<CanvasPlacement> = {}): CanvasPlacement => ({ placementId, resourceRef: { kind: 'task', resourceId: `run-${placementId}` }, position: { x: 10, y: 20 }, width: 340, height: 250, collapsed: false, locked: false, ...extra });
const area = (placements: CanvasPlacement[]): CanvasTaskArea => ({ areaId: 'area-1', revision: 1, placements } as unknown as CanvasTaskArea);

test('a hand-sized card keeps its height; a fitting card follows its content within the limits', () => {
  assert.equal(shownHeight(250, 'manual', true, 90), 250);
  assert.equal(shownHeight(250, undefined, false, 90), 250, 'preview cards keep their box');
  assert.equal(shownHeight(250, undefined, true, undefined), 250, 'not yet measured');
  assert.equal(shownHeight(250, undefined, true, 90), AUTO_HEIGHT.min);
  assert.equal(shownHeight(250, undefined, true, 180.4), 180);
  assert.equal(shownHeight(250, undefined, true, 900), AUTO_HEIGHT.max);
});

test('the natural height does not depend on the current box', () => {
  // Header 60 + region padding 12; content 100. Shown in a 250 box (region 190) or a 140 box (region 80).
  assert.equal(naturalHeight({ offsetHeight: 250 }, { clientHeight: 190, paddingY: 12 }, { offsetHeight: 100 }), 172);
  assert.equal(naturalHeight({ offsetHeight: 140 }, { clientHeight: 80, paddingY: 12 }, { offsetHeight: 100 }), 172);
});

test('a resize is one patch that marks the card manual and undoes exactly', () => {
  const before = area([card('a'), card('b')]);
  const edit = resizePatch(before, 'a', { x: -30.4, y: 0, width: 480.2, height: 5000 });
  const resized = applyCanvasEdit(before, edit, 'redo');
  assert.deepEqual(resized.placements[0], { ...card('a'), position: { x: -30, y: 0 }, width: 480, height: RESIZE_BOUNDS.maxHeight, sizing: 'manual' });
  assert.deepEqual(resized.placements[1], card('b'));
  assert.deepEqual(applyCanvasEdit(resized, edit, 'undo'), before);
  assert.ok(isEmptyEdit(resizePatch(before, 'missing', { x: 0, y: 0, width: 300, height: 300 })));
});

test('restoring automatic size removes only the manual mark', () => {
  const sized = area([card('a', { sizing: 'manual', height: 400 })]);
  const edit = restoreAutoPatch(sized, 'a');
  const restored = applyCanvasEdit(sized, edit, 'redo');
  assert.deepEqual(restored.placements[0], card('a', { height: 400 }));
  assert.equal('sizing' in restored.placements[0]!, false);
  assert.deepEqual(applyCanvasEdit(restored, edit, 'undo'), sized);
});

test('dragged boxes stay inside the resize bounds', () => {
  assert.deepEqual(boundedBox({ x: 1.6, y: 2.4, width: 10, height: 10 }), { x: 2, y: 2, width: RESIZE_BOUNDS.minWidth, height: RESIZE_BOUNDS.minHeight });
});
