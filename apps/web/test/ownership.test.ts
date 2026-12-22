// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasPlacement, CanvasTaskArea, DesignResource, Run } from '@aimo/contracts/web';
import { cardOwnership, hiddenByFolds, liftToCanvas, rowCards, wrapMembers } from '../src/design-canvas/ownership.js';

const place = (placementId: string, resourceRef: CanvasPlacement['resourceRef'], extra: Partial<CanvasPlacement> = {}): CanvasPlacement => ({ placementId, resourceRef, position: { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false, ...extra });
const task = (runId: string, extra: Partial<CanvasPlacement> = {}) => place(`task-${runId}`, { kind: 'task', resourceId: runId }, extra);
const art = (id: string, artifactId: string, extra: Partial<CanvasPlacement> = {}) => place(id, { kind: 'artifact', resourceId: artifactId, version: 1 }, extra);
const ref = (artifactId: string) => ({ artifactId, version: 1 });
const run = (runId: string, outputs: string[] = [], inputs: string[] = [], more: Partial<Run['frozenInput']> = {}, phase = 'terminal') => ({ runId, conversationId: 'c', phase, outcome: 'succeeded', deliverableRefs: outputs.map(ref), artifactRefs: [], frozenInput: { intent: runId, inputArtifactRefs: inputs.map(ref), selectionRefs: [], annotations: [], ...more } }) as unknown as Run;
const area = (placements: CanvasPlacement[], runRefs: string[]): Pick<CanvasTaskArea, 'runRefs' | 'placements'> => ({ runRefs, placements });

test('a row owns its intent card and results; the same result shown twice counts once', () => {
  const owned = cardOwnership(area([task('r1'), art('out', 'a1'), art('copy', 'a1'), art('free', 'z')], ['r1']), [run('r1', ['a1'])], []);
  assert.deepEqual(owned.owners.get('task-r1'), ['r1']);
  assert.deepEqual(owned.owners.get('out'), ['r1']);
  assert.equal(owned.owners.get('copy'), undefined, 'a second card of one result is the person\'s own copy');
  assert.equal(owned.owners.get('free'), undefined, 'a card no turn references stays free');
  assert.deepEqual(rowCards(owned, 'r1'), ['task-r1', 'out']);
});

test('an input card read by several turns is owned by all of them and hides only when all are folded', () => {
  const resources = [{ resourceId: 'upload-1', kind: 'image' }] as unknown as DesignResource[];
  const placements = [task('r3'), task('r5'), place('photo', { kind: 'resource', resourceId: 'upload-1' }), art('sketch', 's1'), art('own', 'o3')];
  const runs = [run('r3', ['o3'], ['s1'], { inputResourceIds: ['upload-1'] }), run('r5', [], [], { inputResourceIds: ['upload-1'] })];
  const owned = cardOwnership(area(placements, ['r3', 'r5']), runs, resources);
  assert.deepEqual(owned.owners.get('photo'), ['r3', 'r5']);
  assert.deepEqual(owned.owners.get('sketch'), ['r3'], 'an input one turn read is that turn\'s alone');
  assert.deepEqual([...hiddenByFolds(owned, ['r3'])].sort(), ['own', 'sketch', 'task-r3']);
  assert.ok(hiddenByFolds(owned, ['r3', 'r5']).has('photo'));
  assert.deepEqual(wrapMembers(owned, ['r3']), ['task-r3', 'sketch', 'own']);
  assert.ok(wrapMembers(owned, ['r3', 'r5']).includes('photo'));
});

test('a result another turn reads stays its producer\'s; selections count as inputs', () => {
  const owned = cardOwnership(area([task('r1'), task('r2'), art('plan', 'p'), art('base', 'b')], ['r1', 'r2']),
    [run('r1', ['p']), run('r2', [], ['p'], { selectionRefs: [{ artifactRef: ref('b'), pageId: 'page-1', coordinateSpace: 'image', region: { x: 0, y: 0, width: 1, height: 1 } }] as never })], []);
  assert.deepEqual(owned.owners.get('plan'), ['r1']);
  assert.deepEqual(owned.owners.get('base'), ['r2']);
});

test('attached cards follow their card; a group is owned by what owns all of its contents; position and grouping do not change ownership', () => {
  const placements = [
    task('r1', { position: { x: 900, y: 900 } }), art('out', 'a1', { parentPlacementId: 'g' }), place('ink', { kind: 'artifact', resourceId: 'ink', version: 1 }, { parentPlacementId: 'out' }),
    place('g', { kind: 'group', resourceId: 'g' }), place('mixed', { kind: 'group', resourceId: 'mixed' }), art('other', 'x', { parentPlacementId: 'mixed' }), art('out2', 'a2', { parentPlacementId: 'mixed' }),
  ];
  const owned = cardOwnership(area(placements, ['r1']), [run('r1', ['a1', 'a2'])], []);
  assert.deepEqual(owned.owners.get('out'), ['r1'], 'a result inside a group box is still its turn\'s');
  assert.deepEqual(owned.owners.get('ink'), ['r1'], 'a sketch on a result goes with it');
  assert.deepEqual(owned.owners.get('g'), ['r1']);
  assert.equal(owned.owners.get('mixed'), undefined, 'a box holding a free card is nobody\'s');
  const hidden = hiddenByFolds(owned, ['r1']);
  assert.ok(hidden.has('g') && hidden.has('out') && hidden.has('ink') && hidden.has('out2'));
  assert.ok(!hidden.has('mixed') && !hidden.has('other'));
});

test('slots belong to their turn; a running turn folds with its results and slots', () => {
  const owned = cardOwnership(area([task('r1'), art('out', 'a1')], ['r1']), [run('r1', ['a1'], [], {}, 'running')], [], [{ id: 'row-slot:r1:1', runId: 'r1' }]);
  assert.deepEqual([...hiddenByFolds(owned, ['r1'])], ['task-r1', 'out', 'row-slot:r1:1']);
  assert.deepEqual(hiddenByFolds(owned, []).size, 0);
});

test('lifting replaces a card inside a box or on a card by its outermost container', () => {
  const placements = [place('g', { kind: 'group', resourceId: 'g' }), art('a', 'a', { parentPlacementId: 'g' }), art('ink', 'i', { parentPlacementId: 'a' }), art('b', 'b')];
  assert.deepEqual(liftToCanvas(placements, ['a', 'ink', 'b', 'row-slot:r:0']), ['g', 'b', 'row-slot:r:0']);
});

test('an input card takes its owners\' highest attention level; free cards keep theirs', async () => {
  const { inputAttention } = await import('../src/design-canvas/ownership.js');
  const resources = [{ resourceId: 'u', kind: 'image' }] as unknown as DesignResource[];
  const owned = cardOwnership(area([task('r1'), task('r2'), place('photo', { kind: 'resource', resourceId: 'u' }), art('free', 'z')], ['r1', 'r2']),
    [run('r1', [], [], { inputResourceIds: ['u'] }), run('r2', [], [], { inputResourceIds: ['u'] })], resources);
  const rank = { focus: 3, near: 2, far: 1, archive: 0 } as const;
  const levels = inputAttention(new Map<string, keyof typeof rank>([['task-r1', 'far'], ['task-r2', 'near'], ['free', 'archive']]), owned, runId => `task-${runId}`, rank);
  assert.equal(levels.get('photo'), 'near');
  assert.equal(levels.get('free'), 'archive');
  assert.equal(inputAttention(new Map(), owned, runId => `task-${runId}`, rank).has('photo'), false, 'no level is invented when attention assigned none');
});

test('grouping names chosen cards it cannot take instead of dropping them silently', async () => {
  const { placementGroupSelection } = await import('../src/design-canvas/group-model.js');
  const value = { ...area([art('a', 'a'), art('b', 'b')], []), areaId: 'x' } as unknown as CanvasTaskArea;
  assert.deepEqual(placementGroupSelection(value, ['a', 'row-slot:r:0', 'b', 'upload-1']), { ids: ['a', 'b'], skipped: ['row-slot:r:0', 'upload-1'] });
  assert.deepEqual(placementGroupSelection(value, ['a', 'b']), { ids: ['a', 'b'] });
});

test('a local draft a turn read is an input card like any other, shared, in a box or not', () => {
  const placements = [task('r1'), task('r2'), place('box', { kind: 'group', resourceId: 'box' })];
  const device = { deviceId: 'd', fileId: 'f', version: 1 };
  const runs = [run('r1', [], ['synced']), run('r2', [], ['synced'], { inputDeviceFileRefs: [{ ...device, contentHash: 'sha256:x', size: 1 }] } as never)];
  const owned = cardOwnership(area(placements, ['r1', 'r2']), runs, [], [], [
    { id: 'local-a', artifactRef: ref('synced') }, { id: 'local-b', deviceFileRef: device, parentId: 'box' }, { id: 'local-free' }]);
  assert.deepEqual(owned.owners.get('local-a'), ['r1', 'r2']);
  assert.deepEqual(owned.owners.get('local-b'), ['r2']);
  assert.equal(owned.owners.get('local-free'), undefined);
  assert.deepEqual(owned.owners.get('box'), ['r2'], 'a box holding only that draft goes with its turn');
  assert.ok(!hiddenByFolds(owned, ['r1']).has('local-a'));
  assert.deepEqual([...hiddenByFolds(owned, ['r2'])].sort(), ['box', 'local-b', 'task-r2']);
  assert.ok(wrapMembers(owned, ['r1', 'r2']).includes('local-a'));
});

test('a sketch attached to an intent card (draw-anywhere) is owned by that card\'s turn and folds with it', () => {
  const placements = [task('r1'), art('attached', 'ink-1', { parentPlacementId: 'task-r1' }), art('free-ink', 'ink-2')];
  const owned = cardOwnership(area(placements, ['r1']), [run('r1')], []);
  assert.deepEqual(owned.owners.get('attached'), ['r1']);
  assert.equal(owned.owners.get('free-ink'), undefined, 'a sketch on empty canvas stays free');
  assert.ok(hiddenByFolds(owned, ['r1']).has('attached'));
});

test('folding one owner never hides a group whose shared input card another unfolded turn still reads', () => {
  const box = place('box', { kind: 'group', resourceId: 'g' });
  const placements = [box, task('r1', { parentPlacementId: 'box' }), art('shared', 's', { parentPlacementId: 'box' }), task('r2')];
  const owned = cardOwnership(area(placements, ['r1', 'r2']), [run('r1', [], ['s']), run('r2', [], ['s'])], []);
  assert.deepEqual(owned.owners.get('box'), ['r1']);
  const hidden = hiddenByFolds(owned, ['r1']);
  assert.ok(!hidden.has('box') && !hidden.has('shared'), 'r2 still reads the shared card');
  assert.ok(hidden.has('task-r1'));
  const both = hiddenByFolds(owned, ['r1', 'r2']);
  assert.ok(both.has('box') && both.has('shared'));
});

test('a shared input whose owners sit in different attention segments hides once the union of all folds covers them', () => {
  const placements = [task('a'), task('b'), task('c'), art('photo', 'p')];
  const owned = cardOwnership(area(placements, ['a', 'b', 'c']), [run('a', [], ['p']), run('b'), run('c', [], ['p'])], []);
  // Archived a and c are split into two segments by unarchived b; neither segment alone takes the photo.
  assert.ok(!hiddenByFolds(owned, ['a']).has('photo') && !hiddenByFolds(owned, ['c']).has('photo'));
  assert.ok(hiddenByFolds(owned, ['a', 'c']).has('photo'));
});

test('grouping entry points and the group action share one resolver that counts a materialisable slot', async () => {
  const { placementGroupSelection, resolveGrouping } = await import('../src/design-canvas/group-model.js');
  const value = { ...area([art('a', 'a'), art('b', 'b')], []), areaId: 'x' } as unknown as CanvasTaskArea;
  const isCard = (id: string) => value.placements.some(placement => placement.placementId === id);
  const select = (ids: readonly string[]) => placementGroupSelection(value, ids);
  const ready = resolveGrouping(['a', 'row-slot:r:0'], isCard, id => id === 'row-slot:r:0' ? { ref: 'out' } : undefined, select);
  assert.equal(ready.disabledReason, undefined, 'one card plus a slot whose result exists can be grouped');
  assert.deepEqual([ready.kept, ready.slotCards, ready.notReady], [['a'], [{ ref: 'out' }], 0]);
  const waiting = resolveGrouping(['a', 'row-slot:r:1'], isCard, () => undefined, select);
  assert.ok(waiting.disabledReason, 'a slot still waiting does not count');
  assert.equal(resolveGrouping(['a', 'b'], isCard, () => undefined, select).disabledReason, undefined);
});
