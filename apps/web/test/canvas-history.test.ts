// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasPlacement, CanvasTaskArea } from '@aimo/contracts/web';
import { applyCanvasEdit, CanvasHistory, HISTORY_LIMIT, isEmptyEdit, recordCanvasEdit, removalOf, stepCanvasHistory, historyFor, type CanvasEdit } from '../src/design-canvas/canvas-history.js';
import { applySelectChanges, dragScope, movedPositions } from '../src/design-canvas/selection.js';
import { resolveCanvasShortcut } from '../src/design-canvas/keyboard-shortcuts.js';

const card = (placementId: string, x: number, y: number, parentPlacementId?: string): CanvasPlacement => ({ placementId, resourceRef: { kind: 'artifact', resourceId: `artifact-${placementId}`, version: 1 }, position: { x, y }, width: 340, height: 250, collapsed: false, locked: false, ...(parentPlacementId ? { parentPlacementId } : {}) });
const area = (placements: CanvasPlacement[], extra: Partial<CanvasTaskArea> = {}): CanvasTaskArea => ({ areaId: 'area-1', revision: 3, runRefs: ['run-1'], placements, viewport: { x: 0, y: 0, zoom: 1 }, ...extra } as unknown as CanvasTaskArea);
const move = (placementId: string, before: [number, number], after: [number, number]) => ({ placementId, before: { x: before[0], y: before[1] }, after: { x: after[0], y: after[1] } });

test('a group move replays in both directions and leaves cards it did not move alone', () => {
  const edit: CanvasEdit = { kind: 'move', moves: [move('a', [0, 0], [50, 40]), move('b', [400, 0], [450, 40])] };
  const moved = applyCanvasEdit(area([card('a', 0, 0), card('b', 400, 0), card('c', 800, 0)]), edit, 'redo');
  assert.deepEqual(moved.placements.map(value => value.position), [{ x: 50, y: 40 }, { x: 450, y: 40 }, { x: 800, y: 0 }]);
  // Someone else moved c and added d meanwhile; undo returns only a and b.
  const concurrent = { ...moved, placements: [...moved.placements.map(value => value.placementId === 'c' ? { ...value, position: { x: 900, y: 90 } } : value), card('d', 0, 600)] };
  const undone = applyCanvasEdit(concurrent, edit, 'undo');
  assert.deepEqual(undone.placements.map(value => [value.placementId, value.position.x, value.position.y]), [['a', 0, 0], ['b', 400, 0], ['c', 900, 90], ['d', 0, 600]]);
  assert.deepEqual(undone.runRefs, ['run-1']);
  // A card removed by someone else is skipped rather than recreated.
  assert.deepEqual(applyCanvasEdit(area([card('b', 450, 40)]), edit, 'undo').placements.map(value => value.placementId), ['b']);
});

test('a remove takes contained children along and undo puts every card back in its place', () => {
  const before = area([card('a', 0, 0), card('frame', 100, 0), card('child', 10, 10, 'frame'), card('z', 0, 900)]);
  const edit = removalOf(before, ['frame', 'z']);
  assert.deepEqual(edit.removed.map(value => [value.index, value.placement.placementId]), [[1, 'frame'], [2, 'child'], [3, 'z']]);
  const removed = applyCanvasEdit(before, edit, 'redo');
  assert.deepEqual(removed.placements.map(value => value.placementId), ['a']);
  const withNew = { ...removed, placements: [...removed.placements, card('new', 5, 5)] };
  const restored = applyCanvasEdit(withNew, edit, 'undo');
  assert.deepEqual(restored.placements.map(value => value.placementId), ['a', 'frame', 'child', 'z', 'new']);
  assert.equal(restored.placements.find(value => value.placementId === 'child')!.parentPlacementId, 'frame');
  // Undo twice never duplicates a card.
  assert.equal(applyCanvasEdit(restored, edit, 'undo').placements.length, 5);
  // A restored child whose container is gone stands alone, which the service accepts.
  const orphan = applyCanvasEdit(area([card('a', 0, 0)]), { kind: 'remove', removed: [{ index: 1, placement: card('child', 10, 10, 'frame') }] }, 'undo');
  assert.equal(orphan.placements[1]!.parentPlacementId, undefined);
});

test('a group remove takes grandchildren (a sketch attached to a grouped card) along and undo restores the whole tree', () => {
  const before = area([card('group', 0, 0), card('host', 10, 10, 'group'), card('sketch', 5, 5, 'host'), card('other', 900, 0)]);
  const edit = removalOf(before, ['group']);
  assert.deepEqual(edit.removed.map(value => value.placement.placementId), ['group', 'host', 'sketch']);
  const removed = applyCanvasEdit(before, edit, 'redo');
  assert.deepEqual(removed.placements.map(value => value.placementId), ['other']);
  const restored = applyCanvasEdit(removed, edit, 'undo');
  assert.deepEqual(restored.placements.map(value => [value.placementId, value.parentPlacementId]), [['group', undefined], ['host', 'group'], ['sketch', 'host'], ['other', undefined]]);
});

test('workflow layout moves restore saved positions or return nodes to unplaced', () => {
  const address = { workflowId: 'w', instancePath: ['root'] as [string] };
  const layouts = [{ ...address, nodes: [{ instanceId: 'a', position: { x: 1, y: 1 } }], viewport: { x: 5, y: 5, zoom: 1 } }] as NonNullable<CanvasTaskArea['workflowLayouts']>;
  const edit: CanvasEdit = { kind: 'layout', address, moves: [{ instanceId: 'a', before: { x: 1, y: 1 }, after: { x: 20, y: 20 } }, { instanceId: 'b', after: { x: 400, y: 0 } }] };
  const moved = applyCanvasEdit(area([], { workflowLayouts: layouts }), edit, 'redo');
  assert.deepEqual(moved.workflowLayouts![0]!.nodes, [{ instanceId: 'a', position: { x: 20, y: 20 } }, { instanceId: 'b', position: { x: 400, y: 0 } }]);
  assert.deepEqual(moved.workflowLayouts![0]!.viewport, { x: 5, y: 5, zoom: 1 });
  assert.deepEqual(applyCanvasEdit(moved, edit, 'undo').workflowLayouts, layouts);
});

test('empty edits are not undo steps', () => {
  assert.equal(isEmptyEdit({ kind: 'move', moves: [move('a', [1, 1], [1, 1])] }), true);
  assert.equal(isEmptyEdit({ kind: 'move', moves: [move('a', [1, 1], [1, 2])] }), false);
  assert.equal(isEmptyEdit({ kind: 'remove', removed: [] }), true);
  assert.equal(isEmptyEdit({ kind: 'layout', address: { workflowId: 'w', instancePath: ['r'] }, moves: [{ instanceId: 'a', after: { x: 0, y: 0 } }] }), false);
});

test('history stacks: undo then redo, a new action clears redo, stacks are per area and bounded', () => {
  const history = new CanvasHistory(), edit: CanvasEdit = { kind: 'move', moves: [move('a', [0, 0], [1, 1])] };
  let notified = 0; history.subscribe(() => notified++);
  const first = history.push('area-1', '移动卡片', edit), second = history.push('area-1', '移出卡片', { kind: 'remove', removed: [] });
  assert.equal(history.peek('area-1', 'undo'), second); assert.equal(history.peek('area-2', 'undo'), undefined);
  const step = history.begin('area-1', 'undo')!; assert.equal(step, second);
  assert.equal(history.begin('area-1', 'undo'), undefined, 'one step at a time');
  history.commit(step, 'undo');
  assert.equal(history.peek('area-1', 'undo'), first); assert.equal(history.peek('area-1', 'redo'), second);
  const redo = history.begin('area-1', 'redo')!; history.commit(redo, 'redo');
  assert.equal(history.peek('area-1', 'undo'), second); assert.equal(history.peek('area-1', 'redo'), undefined);
  // A failed step stays where it was.
  const failed = history.begin('area-1', 'undo')!; history.abort(failed);
  assert.equal(history.peek('area-1', 'undo'), second); assert.equal(history.busy, false);
  // Undo, then a new action: the redo branch is gone.
  history.commit(history.begin('area-1', 'undo')!, 'undo');
  history.push('area-1', '移动卡片', edit);
  assert.equal(history.peek('area-1', 'redo'), undefined);
  // A new action while an undo is saving also clears redo; the undone step does not reappear there.
  const saving = history.begin('area-1', 'undo')!; history.push('area-1', '微调位置', edit); history.commit(saving, 'undo');
  assert.equal(history.peek('area-1', 'redo'), undefined);
  assert.equal(history.peek('area-1', 'undo')!.label, '微调位置');
  history.discard(history.peek('area-1', 'undo')!);
  assert.equal(history.peek('area-1', 'undo'), first);
  for (let index = 0; index < HISTORY_LIMIT + 5; index++) history.push('area-2', `step ${index}`, edit);
  let count = 0; while (history.peek('area-2', 'undo')) { history.commit(history.begin('area-2', 'undo')!, 'undo'); count++; }
  assert.equal(count, HISTORY_LIMIT);
  assert.ok(notified > 0 && history.snapshot() === notified);
});

test('recorded edits and undo/redo run as ordinary area edits through the controller queue', async () => {
  let current = area([card('a', 0, 0), card('b', 400, 0)]); const edits: string[] = []; let fail = false;
  const controller = { edit: async (areaId: string, mutate: (value: CanvasTaskArea) => CanvasTaskArea) => { edits.push(areaId); if (fail) throw new Error('409'); current = mutate(structuredClone(current)); } };
  const edit: CanvasEdit = { kind: 'move', moves: [move('a', [0, 0], [10, 10]), move('b', [400, 0], [410, 10])] };
  await recordCanvasEdit(controller, 'area-1', '移动 2 张卡片', edit, value => ({ ...value, viewport: { x: 1, y: 2, zoom: 1 } }));
  assert.deepEqual(current.placements.map(value => value.position), [{ x: 10, y: 10 }, { x: 410, y: 10 }]);
  assert.deepEqual(current.viewport, { x: 1, y: 2, zoom: 1 });
  assert.equal(edits.length, 1, 'a group move is one edit');
  assert.equal((await stepCanvasHistory(controller, 'area-1', 'undo'))!.label, '移动 2 张卡片');
  assert.deepEqual(current.placements.map(value => value.position), [{ x: 0, y: 0 }, { x: 400, y: 0 }]);
  assert.deepEqual(current.viewport, { x: 1, y: 2, zoom: 1 }, 'view state is not part of undo');
  await stepCanvasHistory(controller, 'area-1', 'redo');
  assert.deepEqual(current.placements.map(value => value.position), [{ x: 10, y: 10 }, { x: 410, y: 10 }]);
  // A move that fails to save is not left as an undo step.
  fail = true;
  await assert.rejects(recordCanvasEdit(controller, 'area-1', '移动卡片', { kind: 'move', moves: [move('a', [10, 10], [99, 99])] }));
  assert.equal(historyFor(controller).peek('area-1', 'undo')!.label, '移动 2 张卡片');
  await assert.rejects(stepCanvasHistory(controller, 'area-1', 'undo'));
  assert.equal(historyFor(controller).peek('area-1', 'undo')!.label, '移动 2 张卡片', 'a failed undo keeps the step');
  fail = false;
  // Nothing moved: no edit, no step.
  const before = edits.length;
  await recordCanvasEdit(controller, 'area-1', '移动卡片', { kind: 'move', moves: [move('a', [10, 10], [10, 10])] });
  assert.equal(edits.length, before);
});

test('selection follows React Flow select changes and a drag moves the right cards', () => {
  const start = ['a'];
  assert.deepEqual(applySelectChanges(start, [{ type: 'select', id: 'b', selected: true }, { type: 'position', id: 'a' }]), ['a', 'b']);
  assert.deepEqual(applySelectChanges(['a', 'b'], [{ type: 'select', id: 'a', selected: false }]), ['b']);
  assert.equal(applySelectChanges(start, [{ type: 'select', id: 'a', selected: true }, { type: 'remove', id: 'a' }]), start, 'unchanged selection keeps its identity');
  assert.deepEqual(dragScope('a', true, false, ['a', 'b', 'c']), ['a', 'b', 'c']);
  assert.deepEqual(dragScope('d', false, false, ['a', 'b', 'd']), ['d'], 'grabbing an unselected card moves only it');
  assert.deepEqual(dragScope('d', false, true, ['a', 'b', 'd']), ['d', 'a', 'b'], 'a modifier adds it to the moving selection');
  const saved = new Map([['a', { x: 0, y: 0 }], ['b', { x: 400, y: 0 }]]);
  assert.deepEqual(movedPositions(saved, [{ id: 'a', position: { x: 30, y: 5 } }, { id: 'b', position: { x: 400, y: 0 } }, { id: 'ghost', position: { x: 1, y: 1 } }]), [{ id: 'a', before: { x: 0, y: 0 }, after: { x: 30, y: 5 } }]);
});

test('undo and redo shortcuts', () => {
  assert.deepEqual(resolveCanvasShortcut({ key: 'z', code: 'KeyZ', ctrlKey: true }, false), { kind: 'undo' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'z', code: 'KeyZ', metaKey: true }, false), { kind: 'undo' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true }, false), { kind: 'redo' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'Z', code: 'KeyZ', metaKey: true, shiftKey: true }, false), { kind: 'redo' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'y', code: 'KeyY', ctrlKey: true }, false), { kind: 'redo' });
  assert.equal(resolveCanvasShortcut({ key: 'z', code: 'KeyZ' }, true), undefined);
});
