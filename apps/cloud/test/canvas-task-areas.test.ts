// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CanvasTaskArea, CanvasTaskAreaUpdate, CanvasVisualAction, ArtifactRef } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { CloudError, id } from '../src/store.js';
import type { RunRecord } from '../src/records.js';

const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;

test('adopting exact results records baseline lineage without dispatching or rewriting artifacts', t => {
  const f = fixture(t), first = { artifactId: 'first', version: 1 }, second = { artifactId: 'second', version: 2 };
  for (const ref of [first, second]) f.service.store.put('artifact', `${ref.artifactId}:${ref.version}`, { ...ref, projectId: f.project.projectId, parentRefs: ref === second ? [first] : [], sourceRunId: 'source-run' });
  const initial = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), adoptedRefs: [first] });
  const adopted = f.areas.update(f.actor, initial.areaId, { ...changes(initial), adoptedRefs: [second] });
  const records = f.service.store.all<{ previousRefs: ArtifactRef[]; adoptedRefs: ArtifactRef[]; sources: unknown[] }>('canvas_adoption');
  assert.equal(records.length, 2); assert.deepEqual(records[1]!.previousRefs, [first]); assert.deepEqual(records[1]!.adoptedRefs, [second]);
  assert.deepEqual(records[1]!.sources, [{ artifactRef: second, parentRefs: [first], sourceRunId: 'source-run' }]);
  f.areas.update(f.actor, adopted.areaId, { ...changes(adopted), title: 'Rename only' });
  assert.equal(f.service.store.all('canvas_adoption').length, 2);
  assert.equal(f.service.store.all('execution').length, 0);
  assert.deepEqual(f.service.store.require<{ parentRefs: ArtifactRef[] }>('artifact', 'second:2').parentRefs, [first]);
});

test('failed adoption history write rolls back both board revision and chosen baseline', t => {
  const f = fixture(t), ref = { artifactId: 'result', version: 1 };
  f.service.store.put('artifact', 'result:1', { ...ref, projectId: f.project.projectId, parentRefs: [] });
  const before = f.service.board(f.actor, f.area.boardId), put = f.service.store.put.bind(f.service.store);
  f.service.store.put = (bucket, key, value) => { if (bucket === 'canvas_adoption') throw new Error('adoption storage unavailable'); put(bucket, key, value); };
  try { assert.throws(() => f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), adoptedRefs: [ref] }), /adoption storage unavailable/); }
  finally { f.service.store.put = put; }
  assert.deepEqual(f.areas.read(f.actor, f.area.areaId).adoptedRefs, []);
  assert.deepEqual(f.service.board(f.actor, f.area.boardId), before);
});

test('background delivery stays in its originating area and leaves viewports and intermediate files alone', t => {
  const f = fixture(t);
  const conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Origin' });
  const receipt = f.service.submit(f.actor, conversation.conversationId, { clientRequestId: id(), intent: 'Explain', boardId: f.area.boardId, expectedBoardRevision: f.area.boardRevision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  const origin = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), runRefs: [receipt.runId], discussionRefs: [conversation.conversationId], viewport: { x: -123, y: 456, zoom: .7 } });
  const other = f.areas.create(f.actor, f.project.projectId, { boardId: f.area.boardId, title: 'Other', expectedBoardRevision: origin.boardRevision, clientRequestId: 'other' });
  const refs = ['delivery', 'process'].map(artifactId => ({ artifactId, version: 1 }));
  for (const ref of refs) f.service.store.put('artifact', `${ref.artifactId}:1`, { ...ref, projectId: f.project.projectId, name: ref.artifactId, availability: 'available', sourceRunId: receipt.runId });
  const record = f.service.store.require<RunRecord>('run', receipt.runId);
  record.run.artifactRefs = refs; record.run.deliverableRefs = [refs[0]!]; f.service.store.put('run', receipt.runId, record);
  for (let i = 0; i < 3; i++) f.service.store.events.emit(conversation.conversationId, { type: 'artifact.available', runId: receipt.runId });
  const delivered = f.areas.read(f.actor, origin.areaId);
  assert.deepEqual(delivered.viewport, origin.viewport);
  assert.deepEqual(delivered.placements.map(value => value.resourceRef.resourceId), ['delivery']);
  assert.deepEqual(f.areas.read(f.actor, other.areaId), other);
  assert.deepEqual(f.areas.read(f.actor, origin.areaId), delivered);
});

test('three delivered results stay on their intention row and saved positions survive later delivery', t => {
  const f = fixture(t), conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Row' });
  const receipt = f.service.submit(f.actor, conversation.conversationId, { clientRequestId: id(), intent: 'Three results', boardId: f.area.boardId, expectedBoardRevision: f.area.boardRevision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  const task = { placementId: 'intention', resourceRef: { kind: 'task' as const, resourceId: receipt.runId }, position: { x: 80, y: 90 }, width: 340, height: 250, collapsed: false, locked: false };
  const area = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), runRefs: [receipt.runId], discussionRefs: [conversation.conversationId], placements: [task] });
  const refs = ['one', 'two', 'three', 'four'].map(artifactId => ({ artifactId, version: 1 }));
  for (const ref of refs) f.service.store.put('artifact', `${ref.artifactId}:1`, { ...ref, projectId: f.project.projectId, availability: 'available', sourceRunId: receipt.runId });
  const record = f.service.store.require<RunRecord>('run', receipt.runId);
  record.run.deliverableRefs = refs.slice(0, 3); f.service.store.put('run', receipt.runId, record);
  const delivered = f.areas.read(f.actor, area.areaId);
  assert.deepEqual(delivered.placements.slice(1).map(p => p.position), [{ x: 450, y: 90 }, { x: 840, y: 90 }, { x: 1230, y: 90 }]);
  assert.deepEqual(delivered.placements[0], task);
  const moved = f.areas.update(f.actor, area.areaId, { ...changes(delivered), placements: delivered.placements.map((p, index) => index === 1 ? { ...p, position: { x: -500, y: -200 } } : p) });
  record.run.deliverableRefs = refs; f.service.store.put('run', receipt.runId, record);
  const later = f.areas.read(f.actor, area.areaId);
  assert.deepEqual(later.placements.slice(0, 4), moved.placements);
  assert.deepEqual(later.placements.at(-1)!.position, { x: 1620, y: 90 });
});

test('saved model views survive restart and reject another model version or degenerate camera', async t => {
  const f = fixture(t), ref = { artifactId: id(), version: 1 };
  f.service.store.put('artifact', `${ref.artifactId}:1`, { ...ref, projectId: f.project.projectId, name: 'model.glb', mediaType: 'model/gltf-binary', availability: 'available' });
  writeFileSync(f.service.artifacts.path(ref), 'fixture');
  const camera = { position: [3, 2, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 40, near: .01, far: 1000 };
  const placement = { placementId: 'model', resourceRef: { kind: 'artifact' as const, resourceId: ref.artifactId, version: 1 }, position: { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false, modelView: { artifactRef: ref, camera, meaning: 'visual_reference' as const, note: 'Review this elevation' } };
  const saved = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), placements: [placement] });
  await f.reopen();
  assert.deepEqual(f.areas.read(f.actor, saved.areaId).placements[0]!.modelView, placement.modelView);
  assert.throws(() => f.areas.update(f.actor, saved.areaId, { ...changes(saved), placements: [{ ...placement, modelView: { ...placement.modelView, artifactRef: { ...ref, version: 2 } } }] }), denied('canvas_model_view_mismatch'));
  assert.throws(() => f.areas.update(f.actor, saved.areaId, { ...changes(saved), placements: [{ ...placement, modelView: { ...placement.modelView, camera: { ...camera, far: .001 } } }] }), denied('canvas_model_camera_invalid'));
});

test('workflow view layouts retain instance and version identity across restart and reject foreign resources', async t => {
  const f = fixture(t), foreign = f.service.createProject(f.actor, 'Foreign');
  f.service.store.put('design_workflow', 'flow', { workflowId: 'flow', projectId: f.project.projectId });
  f.service.store.put('design_workflow_version', 'flow:1', { workflowId: 'flow', projectId: f.project.projectId, version: 1 });
  f.service.store.put('design_workflow', 'foreign', { workflowId: 'foreign', projectId: foreign.projectId });
  const layout = { workflowId: 'flow', instancePath: ['card', 'instance-a'] as [string, ...string[]], nodes: [{ instanceId: 'node', position: { x: 812, y: -60 } }], viewport: { x: -500, y: 80, zoom: 0.65 } };
  const workflowLayouts = [layout, { ...layout, instancePath: ['card', 'instance-b'] as [string, ...string[]] }, { ...layout, version: 1 }];
  const saved = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), workflowLayouts });
  await f.reopen();
  assert.deepEqual(f.areas.read(f.actor, saved.areaId).workflowLayouts, workflowLayouts);
  assert.throws(() => f.areas.update(f.actor, saved.areaId, { ...changes(saved), workflowLayouts: [{ ...layout, workflowId: 'foreign' }] }), denied('canvas_resource_forbidden'));
  assert.throws(() => f.areas.update(f.actor, saved.areaId, { ...changes(saved), workflowLayouts: [layout, layout] }), denied('canvas_layout_duplicate'));
  assert.throws(() => f.areas.update(f.actor, saved.areaId, { ...changes(saved), workflowLayouts: [{ ...layout, nodes: [...layout.nodes, ...layout.nodes] }] }), denied('canvas_layout_duplicate'));
  assert.deepEqual(f.areas.read(f.actor, saved.areaId).workflowLayouts, workflowLayouts);
  // A client that predates layout support must preserve the optional field.
  const { workflowLayouts: _layouts, ...legacyUpdate } = changes(saved);
  assert.deepEqual(f.areas.update(f.actor, saved.areaId, legacyUpdate).workflowLayouts, workflowLayouts);
});
function changes(area: CanvasTaskArea): CanvasTaskAreaUpdate {
  const { areaId: _id, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  return { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision };
}
function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-canvas-areas-'));
  let opened = 0;
  const options = { dataDirectory: directory, publicUrl: 'http://localhost', accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('fixture') }], piFactory: { history: () => [], open: async () => { opened++; throw new Error('No model in admission tests'); } } };
  let service = new AiMoSessionService({ ...options, initialize: true }), areas = new CanvasTaskAreas(service);
  const login = service.auth.login('owner', 'fixture'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const project = service.createProject(actor, 'Canvas');
  const area = areas.create(actor, project.projectId, { boardId: project.defaultBoardId, expectedBoardRevision: 0, title: 'Area', clientRequestId: 'initial', defaultArea: true });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const reopen = async () => { await service.close(); service = new AiMoSessionService(options); areas = new CanvasTaskAreas(service); return { service, areas }; };
  return { get service() { return service; }, get areas() { return areas; }, get opened() { return opened; }, actor, project, area, reopen };
}

test('task areas create idempotently, commit board and area together and survive restart', async t => {
  const f = fixture(t);
  assert.equal(f.areas.create(f.actor, f.project.projectId, { boardId: f.project.defaultBoardId, expectedBoardRevision: 0, title: 'Area', clientRequestId: 'initial', defaultArea: true }).areaId, f.area.areaId);
  const saved = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), title: 'Facade', draft: { intent: 'Preserve this draft', references: [] } });
  assert.equal(saved.revision, 1); assert.equal(f.service.board(f.actor, f.area.boardId).revision, 2);
  assert.throws(() => f.areas.update(f.actor, saved.areaId, changes(f.area)), denied('canvas_area_stale'));
  await f.reopen();
  assert.equal(f.areas.read(f.actor, saved.areaId).draft.intent, 'Preserve this draft');
  assert.equal(f.areas.read(f.actor, saved.areaId).title, 'Facade');
  const put = f.service.store.put.bind(f.service.store);
  f.service.store.put = (bucket, key, value) => { if (bucket === 'canvas_task_area') throw new Error('area write failure'); put(bucket, key, value); };
  try { assert.throws(() => f.areas.update(f.actor, saved.areaId, { ...changes(saved), title: 'Lost' }), /area write failure/); }
  finally { f.service.store.put = put; }
  assert.equal(f.service.board(f.actor, saved.boardId).revision, 2);
  assert.equal(f.areas.read(f.actor, saved.areaId).title, 'Facade');
});

test('failed visual admission rolls scope, run and area back and cancels the queued model start', async t => {
  const f = fixture(t), conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Study' });
  const original = f.service.getWorkingSet(f.actor, conversation.conversationId);
  const action: CanvasVisualAction = { clientRequestId: 'action', expectedAreaRevision: f.area.revision, expectedWorkingSetRevision: original.revision, conversationId: conversation.conversationId, intent: { clientRequestId: 'action', intent: 'Explain this design', boardId: f.area.boardId, expectedBoardRevision: f.area.boardRevision, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, scope: { expectedRevision: original.revision, routingMode: 'auto', entries: [] } };
  const put = f.service.store.put.bind(f.service.store);
  f.service.store.put = (bucket, key, value) => { if (bucket === 'canvas_visual_action') throw new Error('receipt failure'); put(bucket, key, value); };
  try { assert.throws(() => f.areas.submit(f.actor, f.area.areaId, action), /receipt failure/); }
  finally { f.service.store.put = put; }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.opened, 0); assert.equal(f.service.store.all('run').length, 0);
  assert.equal(f.service.getWorkingSet(f.actor, conversation.conversationId).revision, original.revision);
  assert.equal(f.areas.read(f.actor, f.area.areaId).runRefs.length, 0);
  const accepted = f.areas.submit(f.actor, f.area.areaId, action);
  assert.deepEqual(f.areas.submit(f.actor, f.area.areaId, action), accepted);
  assert.equal(f.service.store.all('run').length, 1);
});

test('foreign references and hierarchy cycles are rejected before changing board state', t => {
  const f = fixture(t), foreign = f.service.createProject(f.actor, 'Other');
  assert.throws(() => f.areas.create(f.actor, f.project.projectId, { boardId: foreign.defaultBoardId, title: 'Wrong', clientRequestId: 'other', expectedBoardRevision: 0 }), denied('canvas_board_forbidden'));
  const conversation = f.service.createConversation(f.actor, foreign.projectId, { title: 'Private' });
  assert.throws(() => f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), discussionRefs: [conversation.conversationId] }), denied('canvas_discussion_forbidden'));
  for (const resourceId of ['a', 'b']) f.service.store.put('design_resource', resourceId, { resourceId, projectId: f.project.projectId });
  const placements = ['a', 'b'].map((placementId, index) => ({ placementId, parentPlacementId: index ? 'a' : 'b', resourceRef: { kind: 'resource' as const, resourceId: placementId }, position: { x: 0, y: 0 }, width: 300, height: 200, collapsed: false, locked: false }));
  assert.throws(() => f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), placements }), denied('canvas_containment_cycle'));
  assert.equal(f.service.board(f.actor, f.area.boardId).revision, 1);
});

test('live document cards require an observed authorized selector and remain readable while offline', t => {
  const f = fixture(t), pairing = f.service.devices.pairing('owner', 'Studio');
  const device = f.service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, deviceIdentity: 'studio', connectorInstanceId: id(), connectorVersion: 'test' });
  const target = { kind: 'host_selector' as const, deviceId: device.deviceId, hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: '22222222-2222-4222-8222-222222222222' };
  f.service.store.put('discovery', device.deviceId, { targets: { deviceId: device.deviceId, observedAt: new Date().toISOString(), completeness: 'complete', targets: [{ target, availability: 'Ready', displayName: 'Massing', observation: { state: 'available', observedAt: new Date().toISOString() } }] }, capabilities: { deviceId: device.deviceId, catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: new Date().toISOString(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: [], supportsHostContinuation: false } });
  const placement = { placementId: 'live-card', resourceRef: { kind: 'document' as const, resourceId: 'document.one', target, label: 'Massing · Studio' }, position: { x: 0, y: 0 }, width: 340, height: 220, collapsed: false, locked: false };
  const saved = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), placements: [placement] });
  assert.deepEqual(saved.placements[0]!.resourceRef.target, target);
  f.service.store.delete('discovery', device.deviceId);
  const offline = f.areas.update(f.actor, saved.areaId, { ...changes(saved), title: 'Offline retained' });
  assert.deepEqual(offline.placements[0], placement);
  const unknown = structuredClone(placement); unknown.resourceRef.target.documentId = '33333333-3333-4333-8333-333333333333'; unknown.resourceRef.resourceId = 'document.unknown';
  assert.throws(() => f.areas.update(f.actor, offline.areaId, { ...changes(offline), placements: [unknown] }), denied('canvas_document_unobserved'));
  const handle = { ...structuredClone(placement), resourceRef: { ...placement.resourceRef, target: { kind: 'host_handle' as const, deviceId: device.deviceId, opaqueHandle: 'opaque', metadata: { ...target, kind: undefined } } } };
  delete (handle.resourceRef.target.metadata as { kind?: unknown }).kind;
  assert.throws(() => f.areas.update(f.actor, offline.areaId, { ...changes(offline), placements: [handle] as never }), denied('workflow_invalid_contract'));
});

test('deliveries are reconciled once into their originating area without moving user placements', t => {
  const f = fixture(t), conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Origin' });
  const receipt = f.service.submit(f.actor, conversation.conversationId, { clientRequestId: id(), intent: 'Explain the design', boardId: f.area.boardId, expectedBoardRevision: f.area.boardRevision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  const runId = receipt.runId, ref: ArtifactRef = { artifactId: id(), version: 1 };
  f.service.store.put('artifact', `${ref.artifactId}:1`, { ...ref, projectId: f.project.projectId, name: 'Result.png', availability: 'available', sourceRunId: runId });
  const record = f.service.store.require<RunRecord>('run', runId);
  record.run.phase = 'terminal'; record.run.outcome = 'succeeded'; record.run.deliverableRefs = [ref];
  f.service.store.put('run', runId, record);
  const area = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), runRefs: [runId], discussionRefs: [conversation.conversationId] });
  const put = f.service.store.put.bind(f.service.store);
  f.service.store.put = (bucket, key, value) => { if (['canvas_task_area', 'canvas_projection_error'].includes(bucket)) throw new Error('projection storage failure'); put(bucket, key, value); };
  try {
    assert.doesNotThrow(() => f.service.store.events.emit(conversation.conversationId));
    assert.doesNotThrow(() => f.service.store.events.emit(conversation.conversationId, { type: 'run.finished', runId }));
  }
  finally { f.service.store.put = put; }
  assert.equal(f.service.store.require<RunRecord>('run', runId).run.outcome, 'succeeded');
  const projected = f.areas.read(f.actor, area.areaId);
  assert.equal(projected.placements.length, 1);
  assert.equal(projected.placements[0]!.resourceRef.resourceId, ref.artifactId);
  assert.deepEqual(f.areas.read(f.actor, area.areaId), projected);
  f.service.store.put('design_resource', 'renamed-result', { resourceId: 'renamed-result', projectId: f.project.projectId, artifactRef: ref });
  const converted = f.areas.update(f.actor, area.areaId, { ...changes(projected), placements: projected.placements.map(value => ({ ...value, resourceRef: { kind: 'resource', resourceId: 'renamed-result' } })) });
  assert.equal(f.areas.read(f.actor, area.areaId).placements.length, 1, 'renaming a delivery through project metadata must not resurrect a duplicate artifact card');
  assert.equal(f.areas.create(f.actor, f.project.projectId, { boardId: f.area.boardId, title: 'Other area', expectedBoardRevision: converted.boardRevision, clientRequestId: 'other-area' }).placements.length, 0);
});

test('group boxes are area-local cards: named, parent their members, never looked up, and carry no resource identity fields', async t => {
  const f = fixture(t), ref = { artifactId: id(), version: 1 };
  f.service.store.put('artifact', `${ref.artifactId}:1`, { ...ref, projectId: f.project.projectId, name: 'sheet.png', mediaType: 'image/png', availability: 'available', parentRefs: [] });
  const group: CanvasTaskArea['placements'][number] = { placementId: 'group-box', resourceRef: { kind: 'group', resourceId: 'group-1', label: '立面方案' }, position: { x: 0, y: 0 }, width: 600, height: 400, collapsed: false, locked: false };
  const member: CanvasTaskArea['placements'][number] = { placementId: 'member', parentPlacementId: 'group-box', resourceRef: { kind: 'artifact', resourceId: ref.artifactId, version: 1 }, position: { x: 24, y: 48 }, width: 340, height: 250, collapsed: false, locked: false };
  const saved = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), placements: [group, member] });
  await f.reopen();
  assert.deepEqual(f.areas.read(f.actor, saved.areaId).placements, [group, member]);
  for (const extra of [{ version: 1 }, { pageId: 'page-1' }])
    assert.throws(() => f.areas.update(f.actor, saved.areaId, { ...changes(saved), placements: [{ ...group, resourceRef: { ...group.resourceRef, ...extra } }, member] }), denied('canvas_group_ref_invalid'));
  assert.throws(() => f.areas.update(f.actor, saved.areaId, { ...changes(saved), placements: [group, { ...group, placementId: 'other-box' }] }), denied('canvas_group_duplicate'));
  // Ungrouping leaves the member standing on its own.
  const { parentPlacementId: _parent, ...standalone } = member;
  assert.deepEqual(f.areas.update(f.actor, saved.areaId, { ...changes(saved), placements: [standalone] }).placements, [standalone]);
});

test('workflow view groups name members of the same view only', t => {
  const f = fixture(t);
  f.service.store.put('design_workflow', 'flow', { workflowId: 'flow', projectId: f.project.projectId });
  const layout = { workflowId: 'flow', instancePath: ['card'] as [string, ...string[]], nodes: [{ instanceId: 'a', position: { x: 0, y: 0 } }, { instanceId: 'b', position: { x: 400, y: 0 } }], groups: [{ groupId: 'g', title: '结构', instanceIds: ['a', 'b'], position: { x: -20, y: -40 }, size: { width: 760, height: 300 } }] };
  const saved = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), workflowLayouts: [layout] });
  assert.deepEqual(saved.workflowLayouts?.[0]?.groups, layout.groups);
  assert.throws(() => f.areas.update(f.actor, saved.areaId, { ...changes(saved), workflowLayouts: [{ ...layout, groups: [{ groupId: 'g', title: '结构', instanceIds: ['a', 'missing'] }] }] }), denied('canvas_group_member_invalid'));
  assert.throws(() => f.areas.update(f.actor, saved.areaId, { ...changes(saved), workflowLayouts: [{ ...layout, groups: [...layout.groups, ...layout.groups] }] }), denied('canvas_group_duplicate'));
  assert.throws(() => f.areas.update(f.actor, saved.areaId, { ...changes(saved), workflowLayouts: [{ ...layout, groups: [{ groupId: 'g', title: '  ', instanceIds: ['a'] }] }] }), denied('canvas_group_title_invalid'));
  assert.throws(() => f.areas.update(f.actor, saved.areaId, { ...changes(saved), workflowLayouts: [{ ...layout, groups: Array.from({ length: 257 }, (_value, index) => ({ groupId: `g${index}`, title: 'x', instanceIds: ['a'] })) }] }));
  assert.deepEqual(f.areas.read(f.actor, saved.areaId).workflowLayouts?.[0]?.groups, layout.groups);
});
