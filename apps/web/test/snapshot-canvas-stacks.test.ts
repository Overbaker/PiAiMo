// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import type { CanvasTaskArea } from '@aimo/contracts/web';
import { assertContract } from '@aimo/contracts/web';
import { applyCanvasEdit } from '../src/design-canvas/canvas-history.js';
import { groupPlacements, groupStackLayout, STACK_OFFSET } from '../src/design-canvas/group-model.js';
import { absoluteBoxes, collapsedOwners } from '../src/design-canvas/container-nodes.js';
import { workflowGroupCollapsed, storeWorkflowGroupCollapsed } from '../src/design-canvas/layout.js';

test('new groups stack behind the first member without changing expanded member positions', () => {
  const area: CanvasTaskArea = { areaId: 'area', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: '画布', viewport: { x: 0, y: 0, zoom: 1 }, workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], collapsed: false, createdAt: '2026-10-08T00:00:00Z', updatedAt: '2026-10-08T00:00:00Z', draft: { intent: '', references: [] }, placements: [0, 1].map(index => ({ placementId: `card-${index}`, resourceRef: { kind: 'artifact', resourceId: `artifact-${index}`, version: 1 }, position: { x: index * 800, y: index * 400 }, width: 340, height: 250, collapsed: false, locked: false })) };
  const before = absoluteBoxes(area.placements), edit = groupPlacements(area, ['card-0', 'card-1'], '方案', 'group');
  const grouped = applyCanvasEdit(area, edit, 'redo'); assertContract('CanvasTaskArea', grouped);
  const group = grouped.placements.find(value => value.placementId === 'group')!;
  assert.equal(group.collapsed, true);
  const members = grouped.placements.filter(value => value.parentPlacementId === 'group');
  assert.deepEqual(groupStackLayout(members), { width: 348, height: 286, layers: 2 });
  assert.equal(collapsedOwners(grouped.placements).size, 2);
  const expanded = grouped.placements.map(value => value.placementId === 'group' ? { ...value, collapsed: false } : value);
  assert.equal(collapsedOwners(expanded).size, 0);
  for (const member of members) assert.deepEqual(absoluteBoxes(expanded).get(member.placementId), before.get(member.placementId));
  assert.deepEqual(applyCanvasEdit(grouped, edit, 'undo').placements, area.placements);
});

test('stack bounds depend on the cover and at most three layers, with deterministic bounded properties', () => {
  fc.assert(fc.property(fc.array(fc.record({ width: fc.integer({ min: 80, max: 10000 }), height: fc.integer({ min: 60, max: 10000 }) }), { minLength: 1, maxLength: 40 }), members => {
    const stack = groupStackLayout(members), cover = members[0]!;
    const layers = Math.min(members.length, 3);
    assert.equal(stack.layers, layers);
    assert.equal(stack.width, Math.min(380, Math.max(240, cover.width)) + (layers - 1) * STACK_OFFSET);
    assert.ok(stack.height <= 294);
    assert.deepEqual(groupStackLayout([cover, ...members.slice(1).map(() => ({ width: 10000, height: 10000 }))]), stack);
  }), { seed: 20261008, numRuns: 100 });
});

test('workflow stack preferences are local to a user, area and view and new groups default to stacked', () => {
  const old = globalThis.localStorage, values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) } });
  try {
    assert.equal(workflowGroupCollapsed('owner-area-view', 'group'), true);
    storeWorkflowGroupCollapsed('owner-area-view', 'group', false);
    assert.equal(workflowGroupCollapsed('owner-area-view', 'group'), false);
    assert.equal(workflowGroupCollapsed('other-area-view', 'group'), true);
    storeWorkflowGroupCollapsed('owner-area-view', 'group', true);
    assert.equal(workflowGroupCollapsed('owner-area-view', 'group'), true);
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => { throw Error('unavailable'); }, setItem: () => { throw Error('unavailable'); } } });
    storeWorkflowGroupCollapsed('private-area-view', 'group', false);
    assert.equal(workflowGroupCollapsed('private-area-view', 'group'), false);
  } finally { Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: old }); }
});
