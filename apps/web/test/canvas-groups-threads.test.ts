// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AuthSession, CanvasPlacement, CanvasTaskArea, CanvasVisualAction, ConversationWorkingSet, Device, Run, WorkingSetUpdate } from '@aimo/contracts/web';
import { assertContract } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { applyCanvasEdit, isEmptyEdit } from '../src/design-canvas/canvas-history.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { GROUP_PADDING, groupPlacements, groupWorkflowNodes, moveWorkflowGroup, parentsFirst, renameGroupPlacement, renameWorkflowGroup, ungroupPlacement, ungroupWorkflow, workflowGroupBox } from '../src/design-canvas/group-model.js';
import { editWorkflowLayout } from '../src/design-canvas/layout.js';
import { pathOpenBlocked, pathSourceReasons, type PathResource } from '../src/design-canvas/path-resource.js';
import { threadRunOf } from '../src/design-canvas/run-status.js';

const card = (placementId: string, x: number, y: number, parentPlacementId?: string): CanvasPlacement => ({ placementId, resourceRef: { kind: 'artifact', resourceId: `artifact-${placementId}`, version: 1 }, position: { x, y }, width: 340, height: 250, collapsed: false, locked: false, ...(parentPlacementId ? { parentPlacementId } : {}) });
const baseArea = (placements: CanvasPlacement[] = [], extra: Partial<CanvasTaskArea> = {}): CanvasTaskArea => ({ areaId: 'area-1', projectId: 'project', boardId: 'board', revision: 3, boardRevision: 3, title: 'A', workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], placements, viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-09-25T00:00:00Z', updatedAt: '2026-09-25T00:00:00Z', ...extra });
/** Where a card is drawn on the canvas, adding up its containers' positions. */
const absolute = (area: CanvasTaskArea, placementId: string): { x: number; y: number } => {
  const placement = area.placements.find(value => value.placementId === placementId)!;
  const parent = placement.parentPlacementId ? absolute(area, placement.parentPlacementId) : { x: 0, y: 0 };
  return { x: parent.x + placement.position.x, y: parent.y + placement.position.y };
};

test('grouping cards adds a named box, keeps every member where it was drawn, and undo/redo/ungroup are exact', () => {
  const before = baseArea([card('a', 100, 100), card('b', 600, 300), card('c', 2000, 0)]);
  const edit = groupPlacements(before, ['a', 'b'], '  立面方案  ', 'group-1');
  const grouped = applyCanvasEdit(before, edit, 'redo');
  assertContract('CanvasTaskArea', grouped);
  const box = grouped.placements.find(value => value.placementId === 'group-1')!;
  assert.deepEqual(box.resourceRef, { kind: 'group', resourceId: 'group-1', label: '立面方案' });
  assert.deepEqual(box.position, { x: 100 - GROUP_PADDING.side, y: 100 - GROUP_PADDING.top });
  assert.deepEqual([box.width, box.height], [840 + 2 * GROUP_PADDING.side, 450 + GROUP_PADDING.top + GROUP_PADDING.side]);
  assert.deepEqual(grouped.placements.map(value => value.placementId), ['group-1', 'a', 'b', 'c'], 'the box is stored before its first member');
  for (const id of ['a', 'b', 'c']) assert.deepEqual(absolute(grouped, id), absolute(before, id), `${id} stays where it was drawn`);
  assert.deepEqual(grouped.placements.filter(value => value.parentPlacementId === 'group-1').map(value => value.placementId), ['a', 'b']);
  // Undo removes the box and restores the members exactly; redo is idempotent.
  assert.deepEqual(applyCanvasEdit(grouped, edit, 'undo').placements, before.placements);
  assert.deepEqual(applyCanvasEdit(grouped, edit, 'redo'), grouped);
  // Moving the box moves the members with it (their positions are relative to it).
  const moved = { ...grouped, placements: grouped.placements.map(value => value.placementId === 'group-1' ? { ...value, position: { x: value.position.x + 50, y: value.position.y + 20 } } : value) };
  assert.deepEqual(absolute(moved, 'b'), { x: 650, y: 320 });
  // Rename and ungroup are their own steps.
  const renamed = applyCanvasEdit(moved, renameGroupPlacement(moved, 'group-1', '立面 B'), 'redo');
  assert.equal(renamed.placements.find(value => value.placementId === 'group-1')!.resourceRef.label, '立面 B');
  const ungroup = ungroupPlacement(renamed, 'group-1'), loose = applyCanvasEdit(renamed, ungroup, 'redo');
  assert.deepEqual(loose.placements.map(value => value.placementId), ['a', 'b', 'c']);
  assert.deepEqual(absolute(loose, 'b'), { x: 650, y: 320 });
  assert.equal(loose.placements.some(value => value.parentPlacementId), false);
  assert.deepEqual(applyCanvasEdit(loose, ungroup, 'undo'), renamed);
  assert.equal(isEmptyEdit(renameGroupPlacement(renamed, 'group-1', '立面 B')), true);
});

test('grouping refuses mixed containers, locked cards, blank names and single cards', () => {
  const area = baseArea([card('frame', 0, 0), card('inside', 10, 10, 'frame'), card('outside', 500, 0), { ...card('locked', 900, 0), locked: true }]);
  assert.throws(() => groupPlacements(area, ['inside', 'outside'], 'x'), /同一层级/);
  assert.throws(() => groupPlacements(area, ['outside', 'locked'], 'x'), /锁定/);
  assert.throws(() => groupPlacements(area, ['outside'], 'x'), /至少选择两张/);
  assert.throws(() => groupPlacements(area, ['frame', 'outside'], '   '), /名称/);
  const grouped = applyCanvasEdit(area, groupPlacements(area, ['frame', 'outside'], 'x', 'g'), 'redo');
  assert.throws(() => groupPlacements(grouped, ['g', 'locked'], 'y'), /锁定/);
  // Cards inside a container are grouped inside that container.
  const inner = baseArea([card('frame', 0, 0), card('x', 10, 60, 'frame'), card('y', 400, 60, 'frame')]);
  const nested = applyCanvasEdit(inner, groupPlacements(inner, ['x', 'y'], 'inner', 'inner-group'), 'redo');
  assert.equal(nested.placements.find(value => value.placementId === 'inner-group')!.parentPlacementId, 'frame');
  assert.deepEqual(absolute(nested, 'y'), absolute(inner, 'y'));
});

test('containers are drawn before their contents whatever the stored order', () => {
  const ordered = parentsFirst([{ id: 'child', parentId: 'box' }, { id: 'free' }, { id: 'box', parentId: 'outer' }, { id: 'outer' }]);
  assert.deepEqual(ordered.map(value => value.id), ['outer', 'box', 'child', 'free']);
});

test('workflow groups save unplaced members, move members with the box and undo in reverse', () => {
  const address = { workflowId: 'flow', instancePath: ['card'] as [string, ...string[]] };
  const area = editWorkflowLayout(baseArea(), address, { node: { instanceId: 'a', position: { x: 0, y: 0 } }, viewport: { x: 1, y: 2, zoom: .5 } });
  const shown = new Map([['a', { x: 0, y: 0, width: 320, height: 210 }], ['b', { x: 380, y: 0, width: 320, height: 210 }]]);
  const saved = new Map([['a', { x: 0, y: 0 }]]);
  const edit = groupWorkflowNodes(address, [], saved, shown, ['a', 'b'], '结构', 'g');
  const grouped = applyCanvasEdit(area, edit, 'redo'), layout = grouped.workflowLayouts![0]!;
  assertContract('CanvasTaskArea', grouped);
  assert.deepEqual(layout.nodes.map(node => node.instanceId).sort(), ['a', 'b'], 'the unplaced member is saved where it was shown');
  assert.deepEqual(layout.viewport, { x: 1, y: 2, zoom: .5 }, 'the view keeps its viewport');
  assert.deepEqual(layout.groups, [{ groupId: 'g', title: '结构', instanceIds: ['a', 'b'], position: { x: -24, y: -48 }, size: { width: 748, height: 282 } }]);
  assert.deepEqual(workflowGroupBox(layout.groups![0]!, shown), { x: -24, y: -48, width: 748, height: 282 });
  // Undo removes the group first, then returns b to automatic placement.
  assert.deepEqual(applyCanvasEdit(grouped, edit, 'undo').workflowLayouts, area.workflowLayouts);
  assert.throws(() => groupWorkflowNodes(address, layout.groups!, saved, shown, ['a', 'b'], 'again'), /另一个分组/);
  // Dragging the box moves both members by the same amount in one step.
  const move = moveWorkflowGroup(address, layout.groups![0]!, { x: -24, y: -48, width: 748, height: 282 }, { x: 76, y: -8 }, new Map(layout.nodes.map(node => [node.instanceId, node.position])), shown);
  const moved = applyCanvasEdit(grouped, move, 'redo').workflowLayouts![0]!;
  assert.deepEqual(Object.fromEntries(moved.nodes.map(node => [node.instanceId, node.position])), { a: { x: 100, y: 40 }, b: { x: 480, y: 40 } });
  assert.deepEqual(moved.groups![0]!.position, { x: 76, y: -8 });
  assert.deepEqual(applyCanvasEdit(applyCanvasEdit(grouped, move, 'redo'), move, 'undo').workflowLayouts, grouped.workflowLayouts);
  // Rename and ungroup.
  const renamed = applyCanvasEdit(grouped, renameWorkflowGroup(address, layout.groups![0]!, '结构 B'), 'redo');
  assert.equal(renamed.workflowLayouts![0]!.groups![0]!.title, '结构 B');
  const ungrouped = applyCanvasEdit(renamed, ungroupWorkflow(address, renamed.workflowLayouts![0]!.groups![0]!), 'redo');
  assert.equal(ungrouped.workflowLayouts![0]!.groups, undefined);
  // Returning a node to automatic placement also takes it out of its group.
  const undoPlacement = applyCanvasEdit(grouped, { kind: 'layout', address, moves: [{ instanceId: 'b', after: { x: 380, y: 0 } }] }, 'undo');
  assert.deepEqual(undoPlacement.workflowLayouts![0]!.groups![0]!.instanceIds, ['a']);
});

test('the dock follows one thread: its busy state and a parallel send use that thread only', () => {
  const run = (runId: string, conversationId: string, phase: Run['phase']): Run => ({ runId, conversationId, phase, outcome: phase === 'terminal' ? 'succeeded' : null } as unknown as Run);
  const runs = [run('r1', 'c1', 'running'), run('r2', 'c2', 'terminal')];
  const area = baseArea([], { runRefs: ['r1', 'r2'], discussionRefs: ['c1', 'c2'] });
  assert.equal(threadRunOf(area, runs, 'c1')?.runId, 'r1');
  assert.equal(threadRunOf(area, runs, 'c2')?.phase, 'terminal', 'the other thread is idle while c1 works');
  assert.equal(threadRunOf(area, runs, undefined)?.runId, 'r1');
});

test('a parallel send opens a Durable thread of the same area without legacy scope writes and continues there', async () => {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  let area = baseArea([], { discussionRefs: ['thread-1'], runRefs: ['run-1'], revision: 1 });
  const document = { entryId: 'doc', provenance: 'user', target: { kind: 'router_local', deviceId: 'device' }, label: 'Facade.gh', role: 'read' };
  const scopes: Record<string, ConversationWorkingSet> = { 'thread-1': { conversationId: 'thread-1', revision: 4, routingMode: 'auto', entries: [document] } as unknown as ConversationWorkingSet, 'thread-2': { conversationId: 'thread-2', revision: 0, routingMode: 'auto', entries: [] } as unknown as ConversationWorkingSet };
  const updates: Array<[string, WorkingSetUpdate]> = [], actions: CanvasVisualAction[] = [];
  api.request = async <T>(operation: string, options?: { params?: Record<string, string>; body?: unknown }): Promise<T> => {
    if (operation === 'createConversation') return { conversationId: 'thread-2', projectId: 'project', title: 'A', runtime: 'durable-1' } as T;
    if (operation === 'getWorkingSet') return structuredClone(scopes[options!.params!.id!]!) as T;
    if (operation === 'updateWorkingSet') { updates.push([options!.params!.id!, options!.body as WorkingSetUpdate]); return { ...scopes[options!.params!.id!], revision: 1 } as T; }
    if (operation === 'updateCanvasTaskArea') { const body = options!.body as CanvasTaskArea; area = { ...area, draft: body.draft, revision: area.revision + 1 }; return structuredClone(area) as T; }
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 3, annotations: [], cards: [] } as T;
    if (operation === 'submitCanvasVisualAction') { const action = options!.body as CanvasVisualAction; actions.push(action); area = { ...area, revision: area.revision + 1, discussionRefs: [...area.discussionRefs, action.conversationId], runRefs: [...area.runRefs, 'run-2'] }; return { area: structuredClone(area), receipt: { runId: 'run-2', conversationId: action.conversationId } } as T; }
    if (operation === 'getRun') return { runId: options!.params!.id, conversationId: options!.params!.id === 'run-2' ? 'thread-2' : 'thread-1', phase: 'running' } as T;
    if (operation === 'listCanvasTaskAreas') return { areas: [structuredClone(area)] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    throw Error('unexpected ' + operation);
  };
  const stored = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); }, removeItem: (key: string) => { stored.delete(key); } };
  const controller = new DesignCanvasController(api, 'project', 'board');
  controller.state.areas = [area]; controller.selectArea('area-1');
  assert.equal(controller.threadOf('area-1'), 'thread-1');
  await controller.submitParallel('第二个方向');
  assert.equal(actions.length, 1); assert.equal(actions[0]!.conversationId, 'thread-2'); assert.equal(actions[0]!.intent.intent, '第二个方向');
  assert.deepEqual(updates, [], 'Durable scope is admitted by the runtime without a legacy working-set write');
  assert.equal(actions[0]!.expectedWorkingSetRevision, 0);
  assert.deepEqual(controller.active?.discussionRefs, ['thread-1', 'thread-2']);
  assert.equal(controller.threadOf('area-1'), 'thread-2', 'the dock follows the new thread');
  controller.selectThread('area-1', 'thread-1');
  assert.equal(controller.threadOf('area-1'), 'thread-1', 'an older thread is continued from its task card');
  controller.selectThread('area-1', 'foreign');
  assert.equal(controller.threadOf('area-1'), 'thread-1', 'only threads of this area can be followed');
  assert.equal(await controller.ensureDiscussion('area-1'), 'thread-1');
  controller.dispose();
});

test('path resources show the service reasons and the device path-input capability', () => {
  const resource = { resourceId: 'r', projectId: 'p', kind: 'file', title: 'Facade.gh', revision: 0, createdAt: '', updatedAt: '', location: { deviceId: 'device', path: 'C:\\Projects\\Facade.gh' } } as PathResource;
  assert.deepEqual(pathSourceReasons({ ...resource, availabilityReasons: ['source_device_offline', 'source_read_deferred'] }), ['source_device_offline', 'source_read_deferred']);
  assert.deepEqual(pathSourceReasons(resource), ['source_read_deferred'], 'a resource not yet re-read shows only what holds for every device path');
  const device = (supportsDevicePathInput?: boolean) => ({ deviceId: 'device', connectionState: 'online', ...(supportsDevicePathInput === undefined ? {} : { supportsDevicePathInput }) } as Device);
  const target = { kind: 'router_local', deviceId: 'device' } as const;
  assert.match(pathOpenBlocked(resource, device(false), true, target)!, /不支持按路径打开/);
  assert.equal(pathOpenBlocked(resource, device(true), true, target), undefined);
  assert.equal(pathOpenBlocked(resource, device(), true, target), undefined, 'an older service that does not report the capability leaves the check to the open request');
  assert.equal(pathOpenBlocked(resource, device(true), false, target), '设备离线');
  assert.match(pathOpenBlocked(resource, device(true), true, undefined)!, /没有就绪的 Grasshopper/);
});
