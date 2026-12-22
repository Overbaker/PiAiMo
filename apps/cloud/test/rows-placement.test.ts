// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import type { CanvasPlacement } from '@aimo/contracts';
import { taskPosition } from '../src/canvas/task-areas.js';
import { nextRowColumn } from '../src/canvas/row-layout.js';

const card = (placementId: string, x: number, y: number, kind: 'task' | 'artifact' | 'group' = 'task', height = 250): CanvasPlacement => ({ placementId, resourceRef: { kind, resourceId: placementId }, position: { x, y }, width: 340, height, collapsed: false, locked: false });

test('continuations start below the tallest saved result, resolving nested groups', () => {
  const group = card('group', -300, 200, 'group'), task = { ...card('task', 60, 80), parentPlacementId: group.placementId };
  const result = { ...card('result', 430, 80, 'artifact', 520), parentPlacementId: group.placementId };
  const placements = [group, task, result], before = structuredClone(placements);
  assert.deepEqual(taskPosition(placements, task, 'continue', [result]), { x: -240, y: 860 });
  assert.deepEqual(placements, before);
});

test('a branch clears the occupied row including its results', () => {
  const task = card('source', -100, 40), other = card('other', 800, 0), result = card('result', 4000, 40, 'artifact');
  assert.deepEqual(taskPosition([task, other, result], task, 'fork', [result]), { x: 4370, y: 40 });
});

test('shared column geometry clears a 750-wide primary and a supporting card', () => {
  const task = card('source', 0, 0), primary = { ...card('primary', 370, 0, 'artifact'), width: 750 }, supporting = { ...card('supporting', 1150, 0, 'artifact'), width: 360 };
  const placements = [task, primary, supporting];
  const x = nextRowColumn(placements.map(p => ({ ...p.position, width: p.width, height: p.height })));
  assert.equal(x, 1540);
  assert.deepEqual(taskPosition(placements, task, 'fork', [primary, supporting]), { x, y: 0 });
});

test('property: row bottoms and columns obey D5 across negative positions and variable heights', () => {
  fc.assert(fc.property(fc.integer({ min: -1000, max: 1000 }), fc.integer({ min: -1000, max: 1000 }), fc.array(fc.integer({ min: 60, max: 520 }), { minLength: 1, maxLength: 8 }), (x, y, heights) => {
    const task = card('task', x, y), results = heights.map((height, index) => card(`result${index}`, x + 370 + index * 390, y, 'artifact', height));
    assert.deepEqual(taskPosition([task, ...results], task, 'continue', results), { x, y: y + Math.max(250, ...heights) + 60 });
    assert.deepEqual(taskPosition([task, ...results], task, 'fork', results), { x: x + 370 + results.length * 390 - 20, y });
  }), { seed: 3103, numRuns: 150 });
});
