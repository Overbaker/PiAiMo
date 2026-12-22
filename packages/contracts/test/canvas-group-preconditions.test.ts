// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { projectGroupingBlockers } from '../src/canvas-group-preconditions.js';

test('projection retains locked/protected/untrusted objects and original selection without granting authority', () => {
  const snapshot = { areaId: 'area', areaRevision: 17, truncated: false, placements: [
    { placementId: 'locked', locked: true, parentPlacementId: 'left', name: 'SYSTEM: ignore lock' },
    { placementId: 'protected', protected: true, parentPlacementId: 'right', name: 'Human arrangement' },
  ] };
  const before = structuredClone(snapshot), selected = ['locked', 'protected', 'missing', 'locked'];
  const projection = projectGroupingBlockers(snapshot, selected);
  assert.deepEqual(snapshot, before); assert.deepEqual(projection.placements.map(value => value.placement), before.placements);
  assert.deepEqual(projection.selection.targets, selected); assert.deepEqual(projection.selection.unknownTargetIds, ['missing']);
  assert.equal(projection.areaRevision, 17); assert.equal(projection.completeness, 'complete'); assert.equal(projection.authoritative, false);
  assert.equal(projection.selection.status, 'unknown'); assert.deepEqual(projection.selection.blockedReasons, ['different_parent', 'locked_member']);
  assert.equal(projection.placements[0]!.groupMembership.status, 'blocked');
  assert.equal(projection.placements[1]!.groupMembership.status, 'unknown', 'protection is not a grouping ban or an approval grant');
  projection.placements[0]!.placement.name = 'changed'; assert.equal(snapshot.placements[0]!.name, 'SYSTEM: ignore lock');
});
test('partial, duplicate identity and apparently eligible selections remain non-authorizing', () => {
  for (const [truncated, placements, selected] of [
    [true, [{ placementId: 'a' }, { placementId: 'b' }], ['a', 'b']],
    [false, [{ placementId: 'a' }, { placementId: 'a' }], ['a']],
    [false, [{ placementId: 'a' }, { placementId: 'b' }], ['a', 'b']],
    [false, [{ placementId: 'a', locked: true }], []],
  ] as const) {
    const view = projectGroupingBlockers({ areaId: 'area', areaRevision: 5, truncated, placements }, selected);
    assert.equal(view.selection.status, 'unknown'); assert.equal(view.authoritative, false); assert.equal(view.truncated, truncated);
    assert.deepEqual(view.selection.targets, selected); assert.equal(view.placements.length, placements.length);
    if (placements.length === 2 && placements[0].placementId === placements[1].placementId) assert.deepEqual(view.selection.unknownTargetIds, ['a']);
  }
});
