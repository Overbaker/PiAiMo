// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { assertContract, type CanvasPlacement, type CanvasTaskArea } from '@aimo/contracts/web';
import { applyCanvasEdit, recordCanvasEdit, stepCanvasHistory, type LocalEdit } from '../src/design-canvas/canvas-history.js';
import { collapsedOwners } from '../src/design-canvas/container-nodes.js';
import { groupCards, groupPlacements, placementGroupSelection, workflowGroupSelection, type LocalMember } from '../src/design-canvas/group-model.js';
import { ungroupWithRelations } from '../src/design-canvas/group-relations.js';
import { MultiSelectionPanel } from '../src/design-canvas/tool-rail.js';

const target = (targetKind: 'Rhino' | 'Grasshopper') => ({ kind: 'host_selector' as const, deviceId: 'device', hostInstanceId: '00000000-0000-4000-8000-000000000001', documentId: targetKind === 'Rhino' ? '00000000-0000-4000-8000-000000000002' : '00000000-0000-4000-8000-000000000003', targetKind, scope: targetKind === 'Rhino' ? 'RhinoDocument' as const : 'GhDocument' as const });
const card = (placementId: string, ref: CanvasPlacement['resourceRef']): CanvasPlacement => ({ placementId, resourceRef: ref, position: { x: placementId === 'a' ? 0 : 400, y: 0 }, width: 340, height: 250, collapsed: false, locked: false });
const area = (placements: CanvasPlacement[]): CanvasTaskArea => ({ areaId: 'area', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: '画布', placements, workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-10-08T00:00:00Z', updatedAt: '2026-10-08T00:00:00Z' });
const cases: Array<[string, CanvasPlacement['resourceRef'], string]> = [
  ['resource', { kind: 'resource', resourceId: 'resource' }, 'resource'],
  ['Rhino target', { kind: 'document', resourceId: 'rhino', label: '模型.3dm', target: target('Rhino') }, 'target'],
  ['Grasshopper target', { kind: 'document', resourceId: 'gh', label: '方案.gh', target: target('Grasshopper') }, 'target'],
  ['source', { kind: 'artifact', resourceId: 'source', version: 1 }, 'source'],
  ['intent', { kind: 'resource', resourceId: 'intent' }, 'intent'],
  ['artifact', { kind: 'artifact', resourceId: 'artifact', version: 1 }, 'resource'],
  ['task', { kind: 'task', resourceId: 'run' }, 'resource'],
  ['workflow', { kind: 'workflow', resourceId: 'workflow' }, 'resource'],
  ['module', { kind: 'module', resourceId: 'module', version: 1 }, 'resource'],
  ['group', { kind: 'group', resourceId: 'existing-group', label: '原分组' }, 'group-box'],
];

for (const [name, ref, type] of cases) test(`${name} placements can be grouped regardless of their renderer`, () => {
  const value = area([card('a', ref), card('b', { kind: 'artifact', resourceId: 'image', version: 1 })]);
  const nodes = [{ id: 'a', type, data: { kind: name } }, { id: 'b', type: 'resource', data: { kind: 'artifact' } }];
  const selected = placementGroupSelection(value, nodes.map(node => node.id));
  assert.equal(selected.disabledReason, undefined); assert.deepEqual(selected.ids, ['a', 'b']);
  const grouped = applyCanvasEdit(value, groupPlacements(value, selected.ids, '方案组', 'new-group'), 'redo');
  assertContract('CanvasTaskArea', grouped);
  assert.deepEqual(grouped.placements.filter(placement => placement.parentPlacementId === 'new-group').map(placement => placement.placementId), ['a', 'b']);
});

const local = (draftId: string, x: number, groupPlacementId?: string): LocalMember => ({ id: `local-${draftId}`, draftId, position: { x, y: 300 }, width: 340, height: 250, ...(groupPlacementId ? { groupPlacementId } : {}) });

test('local drafts group with placed cards: the box on the service, their membership on this browser, one step', async () => {
  const value = area([card('a', cases[0]![1]), card('b', cases[3]![1])]), locals = [local('d1', 800), local('d2', 1200)];
  const selected = placementGroupSelection(value, ['a', 'local-d1', 'b'], locals);
  assert.deepEqual(selected.ids, ['a', 'local-d1', 'b']); assert.equal(selected.disabledReason, undefined);
  const edit = groupCards(value, selected.ids, '方案组', locals, 'g');
  assert.equal(edit.kind, 'batch'); if (edit.kind !== 'batch') return;
  const [patch, moved] = edit.edits;
  assert.equal(patch!.kind, 'patch'); assert.equal(moved!.kind, 'local');
  const box = patch!.kind === 'patch' ? patch.changes[0]!.after! : undefined;
  // The box surrounds the local draft too; the draft keeps its place on screen, now relative to the box.
  assert.ok(box!.position.x + box!.width >= 800 + 340);
  assert.deepEqual(moved!.kind === 'local' ? moved.changes : [], [{ draftId: 'd1', before: { position: { x: 800, y: 300 } }, after: { position: { x: 800 - box!.position.x, y: 300 - box!.position.y }, groupPlacementId: 'g', groupOrigin: box!.position } }]);
  // Undo replays the drafts first, then the box, so a draft never names a box that is not there.
  const calls: string[] = [], editor = {
    area: value,
    async edit(_areaId: string, mutate: (area: CanvasTaskArea) => CanvasTaskArea) { this.area = mutate(this.area); calls.push(this.area.placements.some(placement => placement.placementId === 'g') ? 'box' : 'no-box'); },
    async applyLocalEdit(change: LocalEdit, direction: 'undo' | 'redo') { calls.push(`local:${direction}:${change.changes.map(entry => (direction === 'undo' ? entry.before : entry.after).groupPlacementId ?? '-').join()}`); },
  };
  await recordCanvasEdit(editor, 'area', '建组', edit);
  await stepCanvasHistory(editor, 'area', 'undo');
  assert.deepEqual(calls, ['box', 'local:redo:g', 'local:undo:-', 'no-box']);
});

test('local drafts alone can be grouped; drafts in another box are a different level', () => {
  const value = area([card('a', cases[0]![1]), { ...card('frame', { kind: 'group', resourceId: 'frame', label: '框' }), position: { x: 0, y: 0 } }]);
  const locals = [local('d1', 0), local('d2', 400), local('inside', 20, 'frame')];
  const edit = groupCards(value, ['local-d1', 'local-d2'], '本机', locals, 'g');
  assert.equal(edit.kind, 'batch');
  const grouped = applyCanvasEdit(value, edit, 'redo');
  assertContract('CanvasTaskArea', grouped);
  assert.equal(grouped.placements.at(-1)!.placementId, 'g');
  assert.match(placementGroupSelection(value, ['local-d1', 'local-inside'], locals).disabledReason!, /同一层级/);
  assert.equal(placementGroupSelection(value, ['local-inside', 'local-d1'], locals.map(entry => ({ ...entry, groupPlacementId: undefined }))).disabledReason, undefined);
  // A draft naming a box that is no longer on the canvas stands on the canvas itself.
  assert.equal(placementGroupSelection(area([card('a', cases[0]![1])]), ['a', 'local-inside'], locals).disabledReason, undefined);
  assert.match(placementGroupSelection(value, ['local-d1'], locals).disabledReason!, /至少选择两张/);
  const html = renderToStaticMarkup(h(MultiSelectionPanel, { count: 1, group: () => { throw Error('must stay disabled'); }, groupReason: '至少选择两张可建组的卡片。', clear: () => undefined }));
  assert.match(html, /disabled=""[^>]*>建组…/); assert.match(html, /role="status"/);
});

test('ungrouping returns local drafts to the box container before the box goes; hidden local drafts follow collapsed boxes', () => {
  const box: CanvasPlacement = { ...card('g', { kind: 'group', resourceId: 'g', label: '组' }), position: { x: 100, y: 50 }, collapsed: true };
  const value = area([box, { ...card('a', cases[0]![1]), parentPlacementId: 'g' }]), locals = [local('d1', 10, 'g'), local('free', 900)];
  const edit = ungroupWithRelations(value, 'g', [], locals);
  assert.equal(edit.kind, 'batch'); if (edit.kind !== 'batch') return;
  assert.deepEqual(edit.edits.map(part => part.kind), ['local', 'patch']);
  assert.deepEqual(edit.edits[0]!.kind === 'local' ? edit.edits[0].changes : [], [{ draftId: 'd1', before: { position: { x: 10, y: 300 }, groupPlacementId: 'g' }, after: { position: { x: 110, y: 350 } } }]);
  assert.equal(ungroupWithRelations(value, 'g', [], [local('free', 900)]).kind, 'patch');
  assert.deepEqual([...collapsedOwners(value.placements, [{ id: 'local-d1', parentId: 'g' }, { id: 'local-free' }])], [['a', 'g'], ['local-d1', 'g']]);
});

test('locked cards, mixed containers and placement limits expose their existing restrictions', () => {
  const a = card('a', cases[0]![1]), b = card('b', cases[3]![1]);
  assert.match(placementGroupSelection(area([a, { ...b, locked: true }]), ['a', 'b']).disabledReason!, /锁定/);
  assert.match(placementGroupSelection(area([a, { ...b, parentPlacementId: 'parent' }]), ['a', 'b']).disabledReason!, /同一层级/);
  assert.match(placementGroupSelection(area(Array.from({ length: 2000 }, (_, i) => ({ ...a, placementId: String(i) }))), ['0', '1']).disabledReason!, /上限/);
});

test('workflow selections use saved graph node identities and expose missing or already grouped nodes', () => {
  assert.deepEqual(workflowGroupSelection(['source', 'target'], [], ['target', 'source']).ids, ['target', 'source']);
  assert.equal(workflowGroupSelection(['source', 'target'], [], ['target', 'source']).disabledReason, undefined);
  assert.match(workflowGroupSelection(['source'], [], ['source', 'temporary']).disabledReason!, /至少选择两个/);
  assert.match(workflowGroupSelection(['source', 'target'], [{ groupId: 'g', title: '组', instanceIds: ['source'] }], ['source', 'target']).disabledReason!, /另一个分组/);
});

test('removing a box keeps its members where they were drawn, also when a synchronized draft leaves it by undo', () => {
  const box: CanvasPlacement = { ...card('g', { kind: 'group', resourceId: 'g', label: '组' }), position: { x: 500, y: 40 } };
  const value = area([box, { ...card('local-d1', cases[3]![1]), parentPlacementId: 'g', position: { x: 24, y: 48 } }]);
  const removed = applyCanvasEdit(value, { kind: 'patch', changes: [{ placementId: 'g', index: 0, before: box }] }, 'redo');
  assert.deepEqual(removed.placements, [{ ...card('local-d1', cases[3]![1]), position: { x: 524, y: 88 } }]);
});

test('a local draft whose box is in another box records where its box is drawn on the canvas', () => {
  const outer: CanvasPlacement = { ...card('outer', { kind: 'group', resourceId: 'outer', label: '外' }), position: { x: 1000, y: 500 } };
  const value = area([outer]), locals = [local('d1', 10, 'outer'), local('d2', 400, 'outer')];
  const edit = groupCards(value, ['local-d1', 'local-d2'], '内', locals, 'inner');
  assert.equal(edit.kind, 'batch'); if (edit.kind !== 'batch') return;
  const inner = edit.edits[0]!.kind === 'patch' ? edit.edits[0].changes[0]!.after! : undefined;
  assert.equal(inner!.parentPlacementId, 'outer');
  const moved = edit.edits[1]!.kind === 'local' ? edit.edits[1].changes : [];
  assert.deepEqual(moved.map(change => change.after.groupOrigin), [{ x: 1000 + inner!.position.x, y: 500 + inner!.position.y }, { x: 1000 + inner!.position.x, y: 500 + inner!.position.y }]);
  const grouped = applyCanvasEdit(value, edit, 'redo');
  const back = ungroupWithRelations(grouped, 'inner', [], moved.map(change => ({ ...local(change.draftId, 0), ...change.after })));
  assert.equal(back.kind, 'batch'); if (back.kind !== 'batch') return;
  assert.deepEqual(back.edits[0]!.kind === 'local' ? back.edits[0].changes.map(change => change.after) : [], moved.map(change => ({ position: { x: change.after.position.x + inner!.position.x, y: change.after.position.y + inner!.position.y }, groupPlacementId: 'outer', groupOrigin: { x: 1000, y: 500 } })));
});
