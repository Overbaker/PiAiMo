// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { CanvasTaskArea, CanvasTaskAreaUpdate } from '@aimo/contracts';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { actor, ManagedPiFactory, serviceAt, waitForAbort } from './support/round2.js';
import type { RunRecord } from '../src/records.js';
import { id } from '../src/store.js';
import { CanvasAgentEdits, translate, validateCanvasEdit, type CanvasEditMessage, type CanvasEditOperation } from '../src/canvas/agent-edits.js';
import { createDurableCanvasPort } from '../src/durable/canvas-tools.js';
import type { HostContext } from '@aimo/host-api';
import { canonicalJson } from '@aimo/contracts';
import { absolutePosition } from '../src/canvas/task-areas.js';

function update(area: CanvasTaskArea): CanvasTaskAreaUpdate {
  const { areaId: _id, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  return { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision };
}

function fixture(t: TestContext, mode: 'ask' | 'yolo' = 'yolo', intent = 'Edit the canvas') {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-agent-edits-'));
  const service = serviceAt(directory, new ManagedPiFactory(async (_manager, _callbacks, _context, signal) => waitForAbort(signal)), true, { experience: false });
  const areas = new CanvasTaskAreas(service), project = service.createProject(actor, 'Canvas edits');
  const conversation = service.createConversation(actor, project.projectId, { title: 'Edits' });
  const area = areas.create(actor, project.projectId, { boardId: project.defaultBoardId, expectedBoardRevision: 0, title: 'Area', clientRequestId: id() });
  const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent, boardId: area.boardId, expectedBoardRevision: area.boardRevision, inputArtifactRefs: [], selectionRefs: [], annotations: [], approvalMode: mode });
  const record = service.store.require<RunRecord>('run', receipt.runId);
  const refs = ['Facade A', 'Facade B', 'Facade C'].map(name => service.artifacts.createManaged(project.projectId, receipt.runId, name, '<svg/>', 'image', 'image/svg+xml'));
  record.run.deliverableRefs = refs;
  service.store.put('run', receipt.runId, record);
  areas.update(actor, area.areaId, { ...update(area), runRefs: [receipt.runId], discussionRefs: [conversation.conversationId] });
  const placed = areas.read(actor, area.areaId);
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  return { service, areas, record, refs, area: placed };
}

test('人工移出本轮成果卡后 read() 不把它放回 (including undo and later delivery)', t => {
  const f = fixture(t), removed = f.area.placements[0]!;
  const saved = f.areas.update(actor, f.area.areaId, { ...update(f.area), placements: f.area.placements.slice(1) });
  assert.deepEqual(f.areas.read(actor, saved.areaId).placements, saved.placements);
  f.service.store.events.emit(f.record.run.conversationId, { type: 'artifact.available', runId: f.record.run.runId });
  assert.deepEqual(f.areas.read(actor, saved.areaId).placements, saved.placements);
  const restored = f.areas.update(actor, saved.areaId, { ...update(saved), placements: [removed, ...saved.placements] });
  assert.deepEqual(f.areas.read(actor, saved.areaId).placements, restored.placements);
});

test('list bounds names and rows, exposes turns and all protection evidence in only this area', t => {
  const f = fixture(t), edits = new CanvasAgentEdits(f.service), store = f.service.store;
  const area = structuredClone(f.area);
  area.placements = Array.from({ length: 151 }, (_, i) => ({ ...area.placements[0]!, placementId: `p${i}`, position: { x: i * 400, y: 0 } }));
  area.placements[0]!.locked = true;
  area.placements[1]!.sizing = 'manual';
  area.placements[2]!.resourceRef = { kind: 'group', resourceId: 'human', label: '界'.repeat(70) };
  store.put('canvas_area_edit', 'history', { areaId: area.areaId, author: { kind: 'human' }, placementIds: ['p3'] });
  area.placements[4]!.resourceRef = { kind: 'task', resourceId: f.record.run.runId };
  store.put('canvas_row_interaction', canonicalJson([area.areaId, f.record.run.runId]), { author: { kind: 'human' } });
  store.put('canvas_task_area', area.areaId, area);
  const listed = edits.list(f.record) as { placements: Array<{ name: string; protected: boolean; turn: number }>; truncated: boolean };
  assert.equal(listed.placements.length, 150); assert.equal(listed.truncated, true);
  assert.ok(listed.placements.slice(0, 5).every(p => p.protected));
  assert.equal(listed.placements[5]!.protected, false);
  assert.equal(listed.placements[0]!.turn, 1); assert.equal(Array.from(listed.placements[2]!.name).length, 60);
  store.put('canvas_task_area', 'ambiguous', { ...area, areaId: 'ambiguous' });
  assert.throws(() => edits.list(f.record), /exactly one/);
});

test('group, rename, fold/unfold, ungroup, move, place and remove use one patch and AI author', t => {
  const f = fixture(t), edits = new CanvasAgentEdits(f.service), ids = f.area.placements.map(p => p.placementId);
  const apply = (call: string, operations: CanvasEditOperation[]) => edits.invoke(f.record, call, { action: 'edit', operations, reason: call }) as CanvasEditMessage;
  const grouped = apply('group', [{ op: 'group', targets: ids.slice(0, 2), title: 'Comparison' }]);
  assert.equal(grouped.status, 'applied'); assert.equal(grouped.author.kind, 'agent');
  const group = grouped.patch.changes.find(change => !change.before)!.after!;
  assert.match(group.placementId, /^group:/); assert.equal(grouped.patch.changes.length, 3);
  const beforePoints = f.area.placements.map(p => absolutePosition(f.area.placements, p));
  const current = () => f.service.store.require<CanvasTaskArea>('canvas_task_area', f.area.areaId);
  for (const [i, p] of current().placements.slice(0, 3).entries()) assert.deepEqual(absolutePosition(current().placements, p), beforePoints[i]);
  apply('rename', [{ op: 'rename_group', targets: [group.placementId], title: 'Facades' }]);
  apply('fold', [{ op: 'fold', targets: [group.placementId] }]);
  assert.equal(current().placements.find(p => p.placementId === group.placementId)!.collapsed, true);
  apply('unfold', [{ op: 'unfold', targets: [group.placementId] }]);
  assert.equal(current().placements.find(p => p.placementId === group.placementId)!.collapsed, false);
  apply('move', [{ op: 'move', targets: [ids[0]!], relativeTo: ids[2]!, side: 'below', gap: 45 }]);
  const moved = current().placements.find(p => p.placementId === ids[0])!;
  const relative = current().placements.find(p => p.placementId === ids[2])!;
  assert.deepEqual(absolutePosition(current().placements, moved), { x: relative.position.x, y: relative.position.y + relative.height + 45 });
  const at = absolutePosition(current().placements, moved);
  apply('ungroup', [{ op: 'ungroup', targets: [group.placementId] }]);
  assert.deepEqual(current().placements.find(p => p.placementId === ids[0])!.position, at);
  assert.ok(!current().placements.some(p => p.resourceRef.kind === 'group'));
  apply('remove', [{ op: 'remove', targets: [ids[0]!] }]);
  assert.ok(!f.areas.read(actor, f.area.areaId).placements.some(p => p.placementId === ids[0]));
  assert.equal(f.service.store.all('canvas_row_removed').length, 1, 'AI removals use the same tombstone');
  const placed = apply('place', [{ op: 'place', artifactRef: f.refs[0]!, position: { x: -300, y: 50 } }]);
  assert.equal(placed.patch.changes.length, 1); assert.deepEqual(placed.patch.changes[0]!.after!.position, { x: -300, y: 50 });
  assert.equal(f.areas.read(actor, f.area.areaId).placements.length, 3);
  const ledger = f.service.store.all<{ author: { kind: string } }>('canvas_area_edit').at(-1)!;
  assert.equal(ledger.author.kind, 'agent');
  const message = f.service.store.all<{ message: { tool?: { name: string }; text: string } }>('stream_projection').find(entry => entry.message.tool?.name === 'aimo_canvas_edit')!;
  assert.ok(message); assert.deepEqual(Object.keys(JSON.parse(message.message.text)).sort(), ['areaId', 'areaRevision', 'author', 'operations', 'patch', 'protected', 'reason', 'status']);
});

test('protection downgrades the entire call; literal naming permits a direct edit and ask always suggests', t => {
  const f = fixture(t), store = f.service.store, edits = new CanvasAgentEdits(f.service), [first, second] = f.area.placements;
  const protectedArea = { ...f.area, placements: f.area.placements.map(p => p.placementId === first!.placementId ? { ...p, locked: true } : p) };
  store.put('canvas_task_area', f.area.areaId, protectedArea);
  const operations = [{ op: 'move', targets: [second!.placementId], position: { x: -500, y: 20 } }, { op: 'move', targets: [first!.placementId], position: { x: -900, y: 20 } }];
  const suggestion = edits.invoke(f.record, 'protected', { operations }) as CanvasEditMessage;
  assert.equal(suggestion.status, 'suggested'); assert.equal(suggestion.protected[0]!.why, 'locked');
  assert.deepEqual(store.require('canvas_task_area', f.area.areaId), protectedArea);
  f.record.run.frozenInput.intent = 'Move Facade A to the left';
  assert.equal((edits.invoke(f.record, 'named', { operations }) as CanvasEditMessage).status, 'applied');
  f.record.run.frozenInput.approvalMode = 'ask';
  assert.equal((edits.invoke(f.record, 'ask', { operations }) as CanvasEditMessage).status, 'suggested');
});

test('human ledger expands container ownership, protects descendants and survives undo', t => {
  const f = fixture(t), edits = new CanvasAgentEdits(f.service), ids = f.area.placements.map(p => p.placementId);
  const grouped = edits.invoke(f.record, 'group', { operations: [{ op: 'group', targets: ids.slice(0, 2), title: 'Box' }] }) as CanvasEditMessage;
  const groupId = grouped.patch.changes.find(c => !c.before)!.placementId;
  const before = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.area.areaId);
  const saved = f.areas.update(actor, before.areaId, { ...update(before), placements: before.placements.map(p => p.placementId === groupId ? { ...p, position: { x: 200, y: 250 } } : p) });
  const history = f.service.store.all<{ placementIds: string[] }>('canvas_area_edit').at(-1)!;
  assert.ok(ids.slice(0, 2).every(id => history.placementIds.includes(id)));
  f.areas.update(actor, saved.areaId, { ...update(saved), placements: before.placements });
  const result = edits.invoke(f.record, 'child', { operations: [{ op: 'move', targets: [ids[0]], position: { x: 3, y: 4 } }] }) as CanvasEditMessage;
  assert.equal(result.status, 'suggested'); assert.ok(result.protected.some(p => p.placementId === ids[0]));
});

test('turn interaction protects folding and literal turn numbers have digit boundaries', t => {
  const f = fixture(t), edits = new CanvasAgentEdits(f.service), store = f.service.store;
  const task = { ...f.area.placements[0]!, placementId: 'task', resourceRef: { kind: 'task' as const, resourceId: f.record.run.runId } };
  store.put('canvas_task_area', f.area.areaId, { ...f.area, placements: [...f.area.placements, task] });
  store.put('canvas_row_interaction', canonicalJson([f.area.areaId, f.record.run.runId]), { author: { kind: 'human' } });
  f.record.run.frozenInput.intent = 'Fold turn 10';
  const input = { operations: [{ op: 'fold', targets: ['task'] }] };
  assert.equal((edits.invoke(f.record, 'turn10', input) as CanvasEditMessage).status, 'suggested');
  f.record.run.frozenInput.intent = 'Fold 第1轮';
  assert.equal((edits.invoke(f.record, 'turn1', input) as CanvasEditMessage).status, 'applied');
  assert.throws(() => edits.invoke(f.record, 'remove-task', { operations: [{ op: 'remove', targets: ['task'] }] }), /Task cards cannot/);
});

test('illegal edits and unknown ids are atomic, including unavailable/foreign artifacts and locked grouping', t => {
  const f = fixture(t), edits = new CanvasAgentEdits(f.service), first = f.area.placements[0]!;
  const before = f.service.store.require<CanvasTaskArea>('canvas_task_area', f.area.areaId);
  assert.throws(() => edits.invoke(f.record, 'unknown', { operations: [{ op: 'move', targets: [first.placementId], position: { x: -5, y: -5 } }, { op: 'remove', targets: ['absent'] }] }), /target_unknown/);
  assert.deepEqual(f.service.store.require('canvas_task_area', f.area.areaId), before);
  assert.equal(f.service.store.all('canvas_row_removed').length, 0);
  assert.throws(() => edits.invoke(f.record, 'bad-fold', { operations: [{ op: 'fold', targets: [first.placementId] }] }), /Only turns/);
  const foreign = f.service.createProject(actor, 'Foreign');
  const ref = f.service.artifacts.createManaged(foreign.projectId, undefined, 'Other', 'other', 'file', 'text/plain', [], actor.principalId);
  assert.throws(() => edits.invoke(f.record, 'foreign', { operations: [{ op: 'place', artifactRef: ref }] }), /project/);
  f.service.store.put('artifact', `${ref.artifactId}:${ref.version}`, { ...f.service.artifacts.get(ref), projectId: f.record.projectId, availability: 'missing' });
  assert.throws(() => edits.invoke(f.record, 'missing', { operations: [{ op: 'place', artifactRef: ref }] }));
  const locked = structuredClone(before); locked.placements[0]!.locked = true;
  assert.throws(() => translate(locked, [{ op: 'group', targets: locked.placements.slice(0, 2).map(p => p.placementId), title: 'Box' }], f.record.run.runId, 'group'), /unlocked/);
});

test('relative positions convert across nested containers, groups retain their parent and removal includes the subtree', t => {
  const f = fixture(t), original = structuredClone(f.area);
  const outer = { ...original.placements[0]!, placementId: 'group:outer', resourceRef: { kind: 'group' as const, resourceId: 'group:outer', label: 'Outer' }, position: { x: 1000, y: 2000 } };
  original.placements[0]!.parentPlacementId = outer.placementId;
  original.placements[1]!.parentPlacementId = outer.placementId;
  original.placements.push(outer);
  const ids = original.placements.slice(0, 2).map(p => p.placementId);
  const grouped = translate(original, [{ op: 'group', targets: ids, title: 'Inner' }], f.record.run.runId, 'nested');
  const group = grouped.patch.changes.find(c => !c.before)!.after!;
  assert.equal(group.parentPlacementId, outer.placementId);
  const nested = { ...original, placements: grouped.update.placements };
  for (const [side, expected] of [
    ['right', { x: 1000 + outer.width + 30, y: 2000 }], ['below', { x: 1000, y: 2000 + outer.height + 30 }],
    ['left', { x: 1000 - 360 - 30, y: 2000 }], ['above', { x: 1000, y: 2000 - 260 - 30 }],
  ] as const) {
    const moved = translate(nested, [{ op: 'move', targets: [nested.placements[2]!.placementId], relativeTo: outer.placementId, side }], f.record.run.runId, side);
    assert.deepEqual(moved.update.placements[2]!.position, expected);
  }
  const removed = translate(nested, [{ op: 'remove', targets: [group.placementId] }], f.record.run.runId, 'remove');
  assert.equal(removed.patch.changes.length, 3); assert.equal(removed.update.placements.length, 2);
  assert.throws(() => translate(nested, [{ op: 'move', targets: [outer.placementId], relativeTo: group.placementId, side: 'right' }], f.record.run.runId, 'cycle'), /descendant/);
  assert.throws(() => translate(original, [{ op: 'group', targets: [ids[0]!, original.placements[2]!.placementId], title: 'Invalid' }], f.record.run.runId, 'mixed'), /same container/);
});

test('message publication failure rolls back edit, tombstone and replay receipt together', async t => {
  const f = fixture(t), store = f.service.store;
  f.record.durable = true; store.put('run', f.record.run.runId, f.record); store.put('durable_task_run', 'task', f.record.run.runId);
  const context: HostContext = { tenant: 'tenant', principalId: f.record.principalId, projectId: f.record.projectId, conversationId: f.record.run.conversationId };
  const port = createDurableCanvasPort(f.service, { authorize() {}, async sync() {}, async answer(): Promise<never> { throw new Error('Unexpected answer'); } });
  const put = store.put.bind(store), before = store.require('canvas_task_area', f.area.areaId);
  store.put = (bucket, key, value) => { if (bucket === 'durable_message') throw new Error('message unavailable'); put(bucket, key, value); };
  try {
    const result = await port.invoke(context, { taskId: 'task', callId: 'failed' }, 'canvas_edit', { operations: [{ op: 'remove', targets: [f.area.placements[0]!.placementId] }] });
    assert.equal(result.ok, false);
    assert.deepEqual(store.require('canvas_task_area', f.area.areaId), before);
    assert.equal(store.all('canvas_row_removed').length, 0); assert.equal(store.all('durable_canvas_call').length, 0);
  } finally { store.put = put; }
});

test('closed validation rejects unsupported verbs, malformed geometry, scope overrides, counts and long reasons', () => {
  const move = { op: 'move', targets: ['id'], position: { x: 0, y: 1 } };
  for (const raw of [null, { areaId: 'other' }, { action: 'list', operations: [] }, { action: 'edit' }, { operations: [] }, { operations: Array(21).fill(move) }, { operations: [move], reason: '界'.repeat(81) },
    ...['set_view', 'reference', 'unreference'].map(op => ({ operations: [{ op, targets: ['id'] }] })),
    { operations: [{ ...move, targets: ['id', 'id'] }] }, { operations: [{ ...move, position: { x: Infinity, y: 0 } }] }, { operations: [{ ...move, position: { x: 0 } }] }, { operations: [{ ...move, relativeTo: 'id', side: 'right' }] }, { operations: [{ op: 'move', targets: ['id'] }] }, { operations: [{ op: 'rename_group', targets: ['id'] }] }, { operations: [{ op: 'group', targets: ['id'], title: 'Box' }] }]) assert.throws(() => validateCanvasEdit(raw), JSON.stringify(raw));
  assert.equal(validateCanvasEdit({ operations: [move], reason: '界'.repeat(80) }).action, 'edit');
});

test('Durable dispatch is scoped and replay safe across port recreation for edits and suggestions', async t => {
  const f = fixture(t), store = f.service.store;
  f.record.durable = true; store.put('run', f.record.run.runId, f.record); store.put('durable_task_run', 'task', f.record.run.runId);
  const context: HostContext = { tenant: 'tenant', principalId: f.record.principalId, projectId: f.record.projectId, conversationId: f.record.run.conversationId };
  const hooks = { authorize() {}, async sync() {}, async answer(): Promise<never> { throw new Error('Unexpected answer'); } };
  let port = createDurableCanvasPort(f.service, hooks);
  const call = { taskId: 'task', callId: 'edit' }, args = { operations: [{ op: 'move', targets: [f.area.placements[0]!.placementId], position: { x: -100, y: 50 } }], reason: 'Arrange' };
  const [first, replay] = await Promise.all([port.invoke(context, call, 'canvas_edit', args), port.invoke(context, call, 'canvas_edit', args)]);
  assert.deepEqual(replay, first); assert.equal(first.ok, true);
  const revision = store.require<CanvasTaskArea>('canvas_task_area', f.area.areaId).revision;
  port = createDurableCanvasPort(f.service, hooks);
  assert.deepEqual(await port.invoke(context, call, 'canvas_edit', args), first);
  assert.equal(store.require<CanvasTaskArea>('canvas_task_area', f.area.areaId).revision, revision);
  assert.equal(store.all<{ tool?: { name: string } }>('durable_message').filter(m => m.tool?.name === 'aimo_canvas_edit').length, 1);
  const conflict = await port.invoke(context, call, 'canvas_edit', { ...args, reason: 'Different' });
  assert.equal(conflict.ok, false); if (!conflict.ok) assert.match(conflict.error.message, /identity was reused/);
  const denied = await port.invoke({ ...context, projectId: 'foreign' }, { ...call, callId: 'forbidden' }, 'canvas_edit', args);
  assert.equal(denied.ok, false);
  f.record.run.frozenInput.approvalMode = 'ask'; store.put('run', f.record.run.runId, f.record);
  const suggestion = await port.invoke(context, { ...call, callId: 'ask' }, 'canvas_edit', args);
  assert.equal(suggestion.ok && (suggestion.value as CanvasEditMessage).status, 'suggested');
  assert.equal(store.require<CanvasTaskArea>('canvas_task_area', f.area.areaId).revision, revision);
  const listed = await port.invoke(context, { ...call, callId: 'list' }, 'canvas_edit', { action: 'list' });
  assert.equal(listed.ok, true);
});
