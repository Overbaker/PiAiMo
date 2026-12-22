// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasPlacement } from '@aimo/contracts/web';
import { absoluteBoxes, collapsedOwners, retargetEdges } from '../src/design-canvas/container-nodes.js';

const card = (placementId: string, x: number, y: number, parentPlacementId?: string, collapsed = false): CanvasPlacement => ({ placementId, resourceRef: { kind: parentPlacementId === undefined && collapsed ? 'group' : 'task', resourceId: placementId }, position: { x, y }, width: 340, height: 250, collapsed, locked: false, ...(parentPlacementId ? { parentPlacementId } : {}) });

test('collapsed groups hide their descendants and take over their edges', () => {
  const placements = [card('outer', 0, 0, undefined, true), card('inner', 10, 10, 'outer'), card('leaf', 10, 10, 'inner'), card('free', 900, 0)];
  const owners = collapsedOwners(placements);
  assert.deepEqual([...owners], [['inner', 'outer'], ['leaf', 'outer']]);
  const edges = retargetEdges([{ id: 'a', source: 'leaf', target: 'free', sourceHandle: '@side-right' }, { id: 'b', source: 'inner', target: 'free' }, { id: 'c', source: 'inner', target: 'leaf' }, { id: 'd', source: 'free', target: 'free2' }], owners);
  assert.deepEqual(edges.map(edge => [edge.source, edge.target]), [['outer', 'free'], ['free', 'free2']], 'edges inside the group vanish and duplicates merge');
  assert.equal(edges[0]!.sourceHandle, undefined, 'a retargeted end gets its side recomputed');
  assert.deepEqual([...collapsedOwners(placements.map(value => ({ ...value, collapsed: false })))], []);
});

test('property: canvas-space boxes follow group chains and live drag positions', () => {
  let seed = 13; const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  for (let trial = 0; trial < 200; trial++) {
    const placements: CanvasPlacement[] = [];
    for (let index = 0; index < 8; index++) placements.push(card(`p${index}`, Math.round(random() * 2000 - 1000), Math.round(random() * 2000 - 1000), index && random() < .6 ? `p${Math.floor(random() * index)}` : undefined));
    const byId = new Map(placements.map(value => [value.placementId, value]));
    const expected = (id: string): { x: number; y: number } => { const value = byId.get(id)!, parent = value.parentPlacementId ? expected(value.parentPlacementId) : { x: 0, y: 0 }; return { x: parent.x + value.position.x, y: parent.y + value.position.y }; };
    const boxes = absoluteBoxes(placements);
    for (const value of placements) assert.deepEqual({ x: boxes.get(value.placementId)!.x, y: boxes.get(value.placementId)!.y }, expected(value.placementId));
    const moved = absoluteBoxes(placements, new Map([['p0', { x: placements[0]!.position.x + 50, y: placements[0]!.position.y }]]));
    for (const value of placements) {
      let root = value; while (root.parentPlacementId) root = byId.get(root.parentPlacementId)!;
      assert.equal(moved.get(value.placementId)!.x, boxes.get(value.placementId)!.x + (root.placementId === 'p0' ? 50 : 0), 'dragging a group moves the edges of its members');
    }
  }
});
