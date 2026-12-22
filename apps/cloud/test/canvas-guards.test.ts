// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 7.1 guard coverage: each canvas-relevant admission guard is exercised with an accepted and a rejected
// variant, and every rejection asserts that no run, working-set change or area revision leaked through.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArtifactRef, BoardCard, CanvasTaskArea, CanvasTaskAreaUpdate, CanvasVisualAction, InputRequest, Run } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash, type Actor } from '../src/auth.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { CloudError, id, now } from '../src/store.js';
import type { RunRecord } from '../src/records.js';

const denied = (code: string, status?: number) => (error: unknown) => error instanceof CloudError && error.error.code === code && (status === undefined || error.status === status);

function changes(area: CanvasTaskArea): CanvasTaskAreaUpdate {
  const { areaId: _id, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  return { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision };
}

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-canvas-guards-'));
  let opened = 0;
  const account = (principalId: string) => ({ principalId, accountName: principalId, displayName: principalId, credentialHash: credentialHash('fixture') });
  const service = new AiMoSessionService({ dataDirectory: directory, publicUrl: 'http://localhost', initialize: true, accounts: [account('owner'), account('teammate'), account('stranger')], piFactory: { history: () => [], open: async () => { opened++; throw new Error('No model in guard tests'); } } });
  const areas = new CanvasTaskAreas(service);
  const login = (name: string) => service.auth.authenticate('aimo_session=' + service.auth.login(name, 'fixture').sessionId, undefined);
  const actor = login('owner'), teammate = login('teammate'), stranger = login('stranger');
  const project = service.createProject(actor, 'Canvas');
  const area = areas.create(actor, project.projectId, { boardId: project.defaultBoardId, expectedBoardRevision: 0, title: 'Area', clientRequestId: 'initial', defaultArea: true });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const idle = async () => { await new Promise(resolve => setImmediate(resolve)); for (let i = 0; i < 200 && (service as unknown as { loops: Map<string, unknown> }).loops.size; i++) await new Promise(resolve => setTimeout(resolve, 5)); };
  const artifact = (projectId = project.projectId): ArtifactRef => {
    const ref = { artifactId: id(), version: 1 };
    service.store.put('artifact', `${ref.artifactId}:1`, { ...ref, projectId, name: 'sheet.png', mediaType: 'image/png', availability: 'available', parentRefs: [] });
    writeFileSync(service.artifacts.path(ref), 'fixture');
    return ref;
  };
  const card = (ref: ArtifactRef): BoardCard => ({ cardId: id(), artifactRef: ref, pageId: 'page-1', position: { x: 0, y: 0 }, width: 300, height: 200, rotation: 0 });
  const action = (current: CanvasTaskArea, conversationId: string, extra: Partial<CanvasVisualAction> = {}): CanvasVisualAction => {
    const clientRequestId = extra.clientRequestId ?? id();
    const set = service.getWorkingSet(actor, conversationId);
    return { clientRequestId, expectedAreaRevision: current.revision, expectedWorkingSetRevision: set.revision, conversationId, intent: { clientRequestId, intent: 'Revise the facade', boardId: current.boardId, expectedBoardRevision: service.board(actor, current.boardId).revision, inputArtifactRefs: current.draft.references.map(value => value.artifactRef), selectionRefs: [], annotations: [] }, ...extra };
  };
  return { service, areas, actor, teammate, stranger, project, area, idle, artifact, card, action, get opened() { return opened; } };
}

type Fixture = ReturnType<typeof fixture>;
const runs = (f: Fixture) => f.service.store.all<RunRecord>('run').length;

/** Puts a submitted run into a waiting decision state, as a model's aimo_request_input would. */
async function waitingRun(f: Fixture): Promise<{ runId: string; input: InputRequest; conversationId: string }> {
  const conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Decision' });
  const receipt = f.service.submit(f.actor, conversation.conversationId, { clientRequestId: id(), intent: 'Choose a massing option', boardId: f.area.boardId, expectedBoardRevision: f.service.board(f.actor, f.area.boardId).revision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  await f.idle();
  const record = f.service.store.require<RunRecord>('run', receipt.runId);
  const input: InputRequest = { inputRequestId: id(), runId: receipt.runId, inputRevision: 0, createdAt: now(), status: 'open', questions: [{ questionId: 'option', kind: 'choice', prompt: 'Which option?', required: true, options: [{ optionId: 'a', label: 'A' }, { optionId: 'b', label: 'B' }] }] };
  record.run = { ...record.run, phase: 'waiting_input', outcome: null, inputRequest: structuredClone(input) } as Run;
  delete record.run.error; record.modelState = 'stopped';
  f.service.store.put('run', receipt.runId, record);
  return { runId: receipt.runId, input, conversationId: conversation.conversationId };
}

// ---- Task-area isolation -------------------------------------------------------------------------------------

test('isolation: a visual action runs only in a discussion of this area, project and board', async t => {
  const f = fixture(t), foreign = f.service.createProject(f.actor, 'Foreign');
  const own = f.service.createConversation(f.actor, f.project.projectId, { title: 'Own' });
  const sibling = f.service.createConversation(f.actor, f.project.projectId, { title: 'Sibling area discussion' });
  const outside = f.service.createConversation(f.actor, foreign.projectId, { title: 'Foreign' });
  const bound = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), discussionRefs: [own.conversationId] });
  const siblingArea = f.areas.create(f.actor, f.project.projectId, { boardId: f.area.boardId, expectedBoardRevision: bound.boardRevision, title: 'Sibling', clientRequestId: 'sibling' });
  f.areas.update(f.actor, siblingArea.areaId, { ...changes(siblingArea), discussionRefs: [sibling.conversationId] });
  const rejected: Array<[CanvasVisualAction, string]> = [
    [f.action(f.areas.read(f.actor, bound.areaId), sibling.conversationId), 'a discussion of another area of the same project'],
    [f.action(bound, outside.conversationId), 'a discussion of another project'],
    [(() => { const value = f.action(bound, own.conversationId); value.intent.boardId = foreign.defaultBoardId; return value; })(), 'another board'],
    [(() => { const value = f.action(bound, own.conversationId); value.intent.clientRequestId = id(); return value; })(), 'a different request identity'],
  ];
  for (const [value, why] of rejected) assert.throws(() => f.areas.submit(f.actor, bound.areaId, value), denied('canvas_action_forbidden', 403), why);
  assert.equal(runs(f), 0);
  const current = f.areas.read(f.actor, bound.areaId);
  const accepted = f.areas.submit(f.actor, bound.areaId, f.action(current, own.conversationId));
  assert.equal(accepted.receipt.conversationId, own.conversationId);
  assert.deepEqual(accepted.area.discussionRefs, [own.conversationId]);
  assert.deepEqual(accepted.area.runRefs, [accepted.receipt.runId]);
});

test('concurrent threads: a new discussion of this user joins the area on its first visual action; used, foreign or legacy ones do not', async t => {
  const f = fixture(t);
  const first = f.service.createConversation(f.actor, f.project.projectId, { title: 'First thread' });
  const bound = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), discussionRefs: [first.conversationId] });
  const started = f.areas.submit(f.actor, bound.areaId, f.action(bound, first.conversationId));
  await f.idle();
  // A thread that already ran elsewhere, a legacy record without a creator and another user's thread are refused.
  const used = f.service.createConversation(f.actor, f.project.projectId, { title: 'Used' });
  f.service.submit(f.actor, used.conversationId, { clientRequestId: id(), intent: 'Elsewhere', boardId: f.area.boardId, expectedBoardRevision: f.service.board(f.actor, f.area.boardId).revision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  await f.idle();
  const legacy = f.service.createConversation(f.actor, f.project.projectId, { title: 'Legacy' });
  const record = f.service.store.require<{ principalId?: string }>('conversation', legacy.conversationId); delete record.principalId; f.service.store.put('conversation', legacy.conversationId, record);
  const before = runs(f);
  let current = f.areas.read(f.actor, bound.areaId);
  assert.throws(() => f.areas.submit(f.actor, bound.areaId, f.action(current, used.conversationId)), denied('canvas_discussion_not_new', 409));
  assert.throws(() => f.areas.submit(f.actor, bound.areaId, f.action(current, legacy.conversationId)), denied('canvas_action_forbidden', 403));
  assert.equal(runs(f), before); assert.equal(f.areas.read(f.actor, bound.areaId).revision, current.revision);
  // A fresh thread runs next to the first one in the same area.
  const second = f.service.createConversation(f.actor, f.project.projectId, { title: 'Second thread' });
  const parallel = f.areas.submit(f.actor, bound.areaId, f.action(current, second.conversationId));
  assert.deepEqual(parallel.area.discussionRefs, [first.conversationId, second.conversationId]);
  assert.deepEqual(parallel.area.runRefs, [started.receipt.runId, parallel.receipt.runId]);
  assert.equal(parallel.area.placements.filter(value => value.resourceRef.kind === 'task').length, 2);
  // Once associated, the thread belongs to this area only.
  const otherArea = f.areas.create(f.actor, f.project.projectId, { boardId: f.area.boardId, expectedBoardRevision: f.service.board(f.actor, f.area.boardId).revision, title: 'Other', clientRequestId: 'other' });
  const otherBound = f.areas.update(f.actor, otherArea.areaId, { ...changes(otherArea), discussionRefs: [used.conversationId] });
  assert.throws(() => f.areas.submit(f.actor, otherBound.areaId, f.action(otherBound, second.conversationId)), denied('canvas_action_forbidden', 403));
  // The area holds at most 128 threads.
  await f.idle(); current = f.areas.read(f.actor, bound.areaId);
  const many = Array.from({ length: 126 }, (_value, index) => f.service.createConversation(f.actor, f.project.projectId, { title: `Thread ${index}` }).conversationId);
  const full = f.areas.update(f.actor, current.areaId, { ...changes(current), discussionRefs: [...current.discussionRefs, ...many] });
  const overflow = f.service.createConversation(f.actor, f.project.projectId, { title: 'Overflow' });
  assert.throws(() => f.areas.submit(f.actor, full.areaId, f.action(full, overflow.conversationId)), denied('canvas_discussion_limit', 409));
});

test('isolation: runs from another board or project cannot be attached to an area', async t => {
  const f = fixture(t), board = f.service.createBoard(f.actor, f.project.projectId, 'Second board');
  const conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Other board' });
  const elsewhere = f.service.submit(f.actor, conversation.conversationId, { clientRequestId: id(), intent: 'Elsewhere', boardId: board.boardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  await f.idle();
  assert.throws(() => f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), runRefs: [elsewhere.runId] }), denied('canvas_run_forbidden', 403));
  const here = f.service.createConversation(f.actor, f.project.projectId, { title: 'Here' });
  const local = f.service.submit(f.actor, here.conversationId, { clientRequestId: id(), intent: 'Here', boardId: f.area.boardId, expectedBoardRevision: f.service.board(f.actor, f.area.boardId).revision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  await f.idle();
  const current = f.areas.read(f.actor, f.area.areaId);
  assert.deepEqual(f.areas.update(f.actor, current.areaId, { ...changes(current), runRefs: [local.runId] }).runRefs, [local.runId]);
});

// ---- Permissions ---------------------------------------------------------------------------------------------

test('permissions: other users and devices cannot read, edit, create or act on an area; foreign inputs are refused', t => {
  const f = fixture(t), device: Actor = { kind: 'device', deviceId: 'device' };
  const conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Owner' });
  for (const who of [f.stranger]) {
    assert.throws(() => f.areas.read(who, f.area.areaId), denied('project_forbidden', 403));
    assert.throws(() => f.areas.list(who, f.project.projectId), denied('project_forbidden', 403));
    assert.throws(() => f.areas.update(who, f.area.areaId, { ...changes(f.area), title: 'Taken' }), denied('project_forbidden', 403));
    assert.throws(() => f.areas.create(who, f.project.projectId, { boardId: f.area.boardId, expectedBoardRevision: f.area.boardRevision, title: 'Mine', clientRequestId: 'mine' }), denied('project_forbidden', 403));
    assert.throws(() => f.areas.submit(who, f.area.areaId, f.action(f.area, conversation.conversationId)), denied('project_forbidden', 403));
  }
  assert.throws(() => f.areas.read(device, f.area.areaId), denied('canvas_user_required', 403));
  assert.throws(() => f.areas.update(device, f.area.areaId, changes(f.area)), denied('canvas_user_required', 403));
  const foreign = f.service.createProject(f.actor, 'Foreign'), foreignRef = f.artifact(foreign.projectId);
  // A project without areas must not answer an empty list to a non-member either.
  assert.throws(() => f.areas.list(f.stranger, foreign.projectId), denied('project_forbidden', 403));
  assert.throws(() => f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), draft: { intent: '', references: [f.card(foreignRef)] } }), denied('canvas_resource_forbidden', 403));
  assert.throws(() => f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), adoptedRefs: [foreignRef] }), denied('canvas_resource_forbidden', 403));
  assert.equal(f.areas.read(f.actor, f.area.areaId).revision, f.area.revision);
  assert.equal(runs(f), 0);
  // Granting membership is what makes the same read succeed.
  f.service.auth.grant('stranger', f.project.projectId);
  assert.equal(f.areas.read(f.stranger, f.area.areaId).areaId, f.area.areaId);
});

// ---- Atomic scope acceptance ---------------------------------------------------------------------------------

test('atomic scope: a stale working-set revision refuses the whole action; a current one commits scope, run and area together', async t => {
  const f = fixture(t), conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Scope' });
  const ref = f.artifact();
  const drafted = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), draft: { intent: 'Revise', references: [f.card(ref)] } });
  const base = f.service.getWorkingSet(f.actor, conversation.conversationId);
  const scope = { expectedRevision: base.revision, routingMode: 'auto' as const, entries: [{ entryId: id(), artifactRef: ref, role: 'reference' as const, label: 'Sheet', provenance: 'user' as const }] };
  // Someone changes the scope after the browser read it.
  f.service.updateWorkingSet(f.actor, conversation.conversationId, { expectedRevision: base.revision, routingMode: 'auto', entries: [] });
  const moved = f.service.getWorkingSet(f.actor, conversation.conversationId);
  const stale = { ...f.action(drafted, conversation.conversationId), expectedWorkingSetRevision: base.revision };
  assert.throws(() => f.areas.submit(f.actor, drafted.areaId, stale), denied('working_set_stale', 409));
  const staleScope = { ...f.action(drafted, conversation.conversationId), scope };
  assert.throws(() => f.areas.submit(f.actor, drafted.areaId, staleScope), denied('working_set_stale', 409));
  assert.equal(runs(f), 0);
  assert.equal(f.service.getWorkingSet(f.actor, conversation.conversationId).revision, moved.revision);
  assert.equal(f.areas.read(f.actor, drafted.areaId).revision, drafted.revision);
  const accepted = f.areas.submit(f.actor, drafted.areaId, { ...f.action(drafted, conversation.conversationId), scope: { ...scope, expectedRevision: moved.revision } });
  const committed = f.service.getWorkingSet(f.actor, conversation.conversationId);
  assert.equal(committed.revision, moved.revision + 1);
  assert.deepEqual(committed.entries.map(entry => entry.artifactRef), [ref]);
  assert.equal(runs(f), 1);
  assert.deepEqual(f.service.getRun(f.actor, accepted.receipt.runId).run.frozenInputRefs, [ref]);
  assert.equal(accepted.area.revision, drafted.revision + 1);
});

test('atomic scope: submitted inputs must equal the saved draft exactly — no added, dropped, re-paged or unsaved model inputs', t => {
  const f = fixture(t), conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Inputs' });
  const saved = f.artifact(), extra = f.artifact();
  const drafted = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), draft: { intent: 'Revise', references: [f.card(saved)] } });
  const variant = (edit: (value: CanvasVisualAction) => void) => { const value = f.action(drafted, conversation.conversationId); edit(value); return value; };
  assert.throws(() => f.areas.submit(f.actor, drafted.areaId, variant(value => { value.intent.inputArtifactRefs = [saved, extra]; })), denied('canvas_inputs_changed', 409));
  assert.throws(() => f.areas.submit(f.actor, drafted.areaId, variant(value => { value.intent.inputArtifactRefs = []; })), denied('canvas_inputs_changed', 409));
  assert.throws(() => f.areas.submit(f.actor, drafted.areaId, variant(value => { value.intent.selectionRefs = [{ artifactRef: saved, pageId: 'page-2', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, region: { x: 0, y: 0, width: 0.5, height: 0.5 } }]; })), denied('canvas_inputs_changed', 409));
  assert.throws(() => f.areas.submit(f.actor, drafted.areaId, variant(value => { value.intent.modelViews = [{ artifactRef: saved, camera: { position: [3, 2, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 40, near: .01, far: 1000 }, meaning: 'visual_reference' }] as never; })), denied('canvas_model_inputs_changed', 409));
  assert.equal(runs(f), 0);
  // Duplicate references of the same saved input collapse to the one saved input and are accepted.
  const accepted = f.areas.submit(f.actor, drafted.areaId, variant(value => { value.intent.inputArtifactRefs = [saved, saved]; }));
  assert.deepEqual(f.service.getRun(f.actor, accepted.receipt.runId).run.frozenInputRefs, [saved]);
});

test('atomic scope: a marked copy or view-capture record derived from a saved input may ride along; an unrelated derivative may not', async t => {
  const f = fixture(t), conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Derived' });
  const saved = f.artifact(), other = f.artifact();
  const derive = (parent: ArtifactRef, mediaType: string): ArtifactRef => { const ref = f.artifact(); f.service.store.put('artifact', `${ref.artifactId}:1`, { ...f.service.artifacts.get(ref), mediaType, parentRefs: [parent] }); return ref; };
  const marked = derive(saved, 'image/png'), record = derive(saved, 'application/vnd.aimo.view-capture+json'), stray = derive(other, 'image/png'), wrongKind = derive(saved, 'text/plain');
  const uuid = '5a0f3b7e-1c2d-4e5f-8a9b-0c1d2e3f4a5b', point = { x: 0, y: 0, z: 0 };
  writeFileSync(f.service.artifacts.path(record), JSON.stringify({ schemaVersion: 'aimo/view-capture/v1', document: { deviceId: 'device.one', hostInstanceId: uuid, targetKind: 'Rhino', documentId: uuid }, imageRef: saved, viewportId: uuid, viewportName: 'Perspective', displayMode: { name: 'Shaded' }, projection: 'Perspective', camera: { location: { x: 1, y: 1, z: 1 }, target: point, up: { x: 0, y: 0, z: 1 } }, size: { width: 10, height: 10 }, selection: { objects: [], total: 0, truncated: false }, labelled: 0, capturedAt: '2026-10-06T08:00:00Z' }));
  const drafted = f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), draft: { intent: 'Revise', references: [f.card(saved)] } });
  const send = (refs: ArtifactRef[]) => { const value = f.action(drafted, conversation.conversationId); value.intent.inputArtifactRefs = refs; return value; };
  assert.throws(() => f.areas.submit(f.actor, drafted.areaId, send([saved, stray])), denied('canvas_inputs_changed', 409));
  assert.throws(() => f.areas.submit(f.actor, drafted.areaId, send([saved, wrongKind])), denied('canvas_inputs_changed', 409));
  assert.throws(() => f.areas.submit(f.actor, drafted.areaId, send([marked, record])), denied('canvas_inputs_changed', 409));
  assert.equal(runs(f), 0);
  const accepted = f.areas.submit(f.actor, drafted.areaId, send([saved, marked, record]));
  assert.deepEqual(f.service.getRun(f.actor, accepted.receipt.runId).run.frozenInputRefs.map(ref => ref.artifactId).sort(), [saved, marked, record].map(ref => ref.artifactId).sort());
  await f.idle();
});

// ---- Versions --------------------------------------------------------------------------------------------------

test('versions: area and board revisions guard every write and a replayed action returns the original receipt', async t => {
  const f = fixture(t), conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Versions' });
  // Area creation is conditional on the board revision and idempotent by request identity.
  assert.throws(() => f.areas.create(f.actor, f.project.projectId, { boardId: f.area.boardId, expectedBoardRevision: 0, title: 'Late', clientRequestId: 'late' }), denied('canvas_board_stale', 409));
  const second = f.areas.create(f.actor, f.project.projectId, { boardId: f.area.boardId, expectedBoardRevision: f.area.boardRevision, title: 'Second', clientRequestId: 'second' });
  assert.equal(f.areas.create(f.actor, f.project.projectId, { boardId: f.area.boardId, expectedBoardRevision: f.area.boardRevision, title: 'Second', clientRequestId: 'second' }).areaId, second.areaId);
  assert.throws(() => f.areas.create(f.actor, f.project.projectId, { boardId: f.area.boardId, expectedBoardRevision: f.area.boardRevision, title: 'Renamed', clientRequestId: 'second' }), denied('canvas_request_conflict', 409));
  assert.equal(f.service.store.all('canvas_task_area').length, 2);
  // The first area kept its own revision but the shared board moved: its next save must reload.
  const first = f.areas.read(f.actor, f.area.areaId);
  assert.equal(first.revision, f.area.revision);
  assert.throws(() => f.areas.update(f.actor, first.areaId, { ...changes(first), expectedBoardRevision: f.area.boardRevision, title: 'Stale board' }), denied('canvas_area_stale', 409));
  const renamed = f.areas.update(f.actor, first.areaId, { ...changes(first), title: 'Current board' });
  assert.equal(renamed.title, 'Current board');
  // A visual action carries the area revision it was drafted against.
  const stale = f.action(first, conversation.conversationId);
  assert.throws(() => f.areas.submit(f.actor, renamed.areaId, stale), denied('canvas_area_stale', 409));
  assert.equal(runs(f), 0);
  const value = f.action(renamed, conversation.conversationId), accepted = f.areas.submit(f.actor, renamed.areaId, value);
  await f.idle();
  // Replays (lost response, double click) return the same receipt; reusing the identity for other content is refused.
  assert.deepEqual(f.areas.submit(f.actor, renamed.areaId, value), accepted);
  assert.throws(() => f.areas.submit(f.actor, renamed.areaId, { ...value, intent: { ...value.intent, intent: 'Something else' } }), denied('canvas_request_conflict', 409));
  assert.equal(runs(f), 1);
  assert.equal(f.areas.read(f.actor, renamed.areaId).placements.filter(placement => placement.resourceRef.kind === 'task').length, 1);
});

test('versions: placements need exact artifact versions and unique identities', t => {
  const f = fixture(t), ref = f.artifact();
  const placement = { placementId: 'p', resourceRef: { kind: 'artifact' as const, resourceId: ref.artifactId, version: 1 }, position: { x: 0, y: 0 }, width: 300, height: 200, collapsed: false, locked: false };
  const { version: _version, ...unversioned } = placement.resourceRef;
  assert.throws(() => f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), placements: [{ ...placement, resourceRef: unversioned }] }), denied('canvas_version_required', 400));
  assert.throws(() => f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), placements: [placement, placement] }), denied('canvas_placement_duplicate', 400));
  assert.equal(f.areas.update(f.actor, f.area.areaId, { ...changes(f.area), placements: [placement] }).placements.length, 1);
});

// ---- Decisions -------------------------------------------------------------------------------------------------

test('decisions: a task action is answered once, at its revision, by its initiator; replays are idempotent', async t => {
  const f = fixture(t), { runId, input } = await waitingRun(f);
  f.service.auth.grant('teammate', f.project.projectId);
  const decision = { expectedRevision: input.inputRevision, clientRequestId: id(), answers: [{ questionId: 'option', kind: 'choice' as const, optionId: 'a' }] as [{ questionId: string; kind: 'choice'; optionId: string }] };
  assert.throws(() => f.service.decideTaskAction(f.actor, runId, id(), decision), denied('task_action_stale', 409));
  assert.throws(() => f.service.decideTaskAction(f.actor, runId, input.inputRequestId, { ...decision, expectedRevision: input.inputRevision + 1 }), denied('input_stale', 409));
  assert.throws(() => f.service.decideTaskAction(f.teammate, runId, input.inputRequestId, decision), denied('run_initiator_required', 403));
  assert.throws(() => f.service.decideTaskAction(f.stranger, runId, input.inputRequestId, decision), denied('project_forbidden', 403));
  assert.throws(() => f.service.decideTaskAction(f.actor, runId, input.inputRequestId, { ...decision, answers: [{ questionId: 'option', kind: 'choice', optionId: 'z' }] }), denied('input_option_invalid', 400));
  assert.equal(f.service.store.all('input_answer').length, 0);
  const receipt = f.service.decideTaskAction(f.actor, runId, input.inputRequestId, decision);
  assert.equal(f.service.getRun(f.actor, runId).run.inputRequest!.status, 'answered');
  // The card and the panel send the same identity: the replay returns without a second answer or start.
  assert.equal(f.service.decideTaskAction(f.actor, runId, input.inputRequestId, decision).runId, receipt.runId);
  assert.throws(() => f.service.decideTaskAction(f.actor, runId, input.inputRequestId, { ...decision, answers: [{ questionId: 'option', kind: 'choice', optionId: 'b' }] }), denied('request_conflict', 409));
  // A second, different answer to the already-answered decision is stale.
  assert.throws(() => f.service.decideTaskAction(f.actor, runId, input.inputRequestId, { ...decision, clientRequestId: id(), expectedRevision: input.inputRevision + 1 }), denied('input_stale', 409));
  const answers = f.service.store.all<{ answers: Array<{ optionId: string }> }>('input_answer');
  assert.equal(answers.length, 1); assert.equal(answers[0]!.answers[0]!.optionId, 'a');
});

test('decisions: a mark answer attaches an authorized project image that becomes readable input evidence of that run only', async t => {
  const f = fixture(t), { runId, input } = await waitingRun(f);
  const record = f.service.store.require<RunRecord>('run', runId);
  record.run.inputRequest!.questions = [{ questionId: 'where', kind: 'text', prompt: 'Where should the entrance move?', required: true }];
  f.service.store.put('run', runId, record);
  const image = (projectId = f.project.projectId, mediaType = 'image/png', kind = 'image'): ArtifactRef => {
    const ref = { artifactId: id(), version: 1 };
    f.service.store.put('artifact', `${ref.artifactId}:1`, { ...ref, projectId, name: 'mark.png', mediaType, kind, origin: 'uploaded', size: 7, availability: 'available', parentRefs: [], createdAt: now() });
    writeFileSync(f.service.artifacts.path(ref), 'fixture');
    return ref;
  };
  const other = f.service.createProject(f.actor, 'Other');
  const sheet = image(), sketch = image();
  const answer = (mark: Record<string, unknown>, clientRequestId = id()) => ({ expectedRevision: input.inputRevision, clientRequestId, answers: [{ questionId: 'where', kind: 'text' as const, text: '', contextLabel: 'Site plan', mark }] }) as never;
  assert.throws(() => f.service.decideTaskAction(f.actor, runId, input.inputRequestId, answer({ artifactRef: image(other.projectId) })), denied('artifact_forbidden', 403));
  assert.throws(() => f.service.decideTaskAction(f.actor, runId, input.inputRequestId, answer({ artifactRef: sketch, sourceArtifactRef: image(other.projectId) })), denied('artifact_forbidden', 403));
  assert.throws(() => f.service.decideTaskAction(f.actor, runId, input.inputRequestId, answer({ artifactRef: image(undefined, 'application/json', 'json') })), denied('input_mark_invalid', 400));
  assert.throws(() => f.service.decideTaskAction(f.actor, runId, input.inputRequestId, answer({ artifactRef: sketch, region: { x: 0.8, y: 0, width: 0.5, height: 0.5 } })), denied('input_mark_invalid', 400));
  assert.equal(f.service.store.all('input_answer').length, 0, 'refused marks leave no answer');
  const authorize = (ref: ArtifactRef) => (f.service as unknown as { authorizedRunArtifact(record: RunRecord, ref: ArtifactRef): void }).authorizedRunArtifact(f.service.store.require<RunRecord>('run', runId), ref);
  assert.throws(() => authorize(sketch), denied('artifact_forbidden', 403), 'an unattached sketch is not run evidence');
  const mark = { artifactRef: sketch, sourceArtifactRef: sheet, region: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } };
  const decision = answer(mark);
  f.service.decideTaskAction(f.actor, runId, input.inputRequestId, decision);
  assert.equal(f.service.decideTaskAction(f.actor, runId, input.inputRequestId, decision).runId, runId, 'replay is idempotent');
  const stored = f.service.store.all<{ answers: Array<{ mark?: unknown; contextLabel?: string }> }>('input_answer');
  assert.equal(stored.length, 1); assert.deepEqual(stored[0]!.answers[0]!.mark, mark); assert.equal(stored[0]!.answers[0]!.contextLabel, 'Site plan');
  authorize(sketch); authorize(sheet);
  assert.throws(() => authorize(image()), denied('artifact_forbidden', 403));
  await f.idle();
});

test('decisions: a cancelled or expired decision refuses answers without side effects', async t => {
  const f = fixture(t), { runId, input } = await waitingRun(f);
  const decision = { expectedRevision: input.inputRevision, clientRequestId: id(), answers: [{ questionId: 'option', kind: 'choice' as const, optionId: 'a' }] as [{ questionId: string; kind: 'choice'; optionId: string }] };
  const record = f.service.store.require<RunRecord>('run', runId);
  record.run.inputRequest!.expiresAt = new Date(0).toISOString(); f.service.store.put('run', runId, record);
  assert.throws(() => f.service.decideTaskAction(f.actor, runId, input.inputRequestId, decision), denied('input_stale', 409));
  delete record.run.inputRequest!.expiresAt; f.service.store.put('run', runId, record);
  // A decision that is still recorded open is refused once the task left its waiting state or a cancel was requested
  // (e.g. a crash between the cancel request and the input record update).
  for (const edit of [(value: RunRecord) => { value.run.phase = 'running'; }, (value: RunRecord) => { value.run = { ...value.run, phase: 'terminal', outcome: 'failed' } as Run; }, (value: RunRecord) => { value.run.cancelSummary.requested = true; }]) {
    const stale = structuredClone(record); edit(stale); f.service.store.put('run', runId, stale);
    assert.throws(() => f.service.decideTaskAction(f.actor, runId, input.inputRequestId, { ...decision, clientRequestId: id() }), denied('input_stale', 409));
  }
  f.service.store.put('run', runId, record);
  f.service.cancel(f.actor, runId, id());
  assert.throws(() => f.service.decideTaskAction(f.actor, runId, input.inputRequestId, decision), denied('input_stale', 409));
  assert.equal(f.service.store.all('input_answer').length, 0);
});

// ---- Recovery --------------------------------------------------------------------------------------------------

test('recovery: an interrupted task resumes once at its revision by its initiator and never while a decision is open', async t => {
  const f = fixture(t), { runId, input } = await waitingRun(f);
  f.service.auth.grant('teammate', f.project.projectId);
  const record = f.service.store.require<RunRecord>('run', runId);
  record.run.phase = 'interrupted'; f.service.store.put('run', runId, record);
  const revision = f.service.getRun(f.actor, runId).run.revision;
  assert.throws(() => f.service.resume(f.actor, runId, { resumeRequestId: id(), expectedRunRevision: revision }), denied('input_required', 409));
  // The open decision may still be answered from the interrupted state; answering continues the same run.
  f.service.answer(f.actor, runId, { clientRequestId: id(), inputRequestId: input.inputRequestId, inputRevision: input.inputRevision, answers: [{ questionId: 'option', kind: 'choice', optionId: 'b' }] });
  await f.idle();
  const interrupted = f.service.store.require<RunRecord>('run', runId);
  interrupted.run = { ...interrupted.run, phase: 'recovery_required', outcome: null } as Run; interrupted.modelState = 'stopped';
  f.service.store.put('run', runId, interrupted);
  const current = f.service.getRun(f.actor, runId).run.revision, opened = f.opened;
  assert.throws(() => f.service.resume(f.teammate, runId, { resumeRequestId: id(), expectedRunRevision: current }), denied('run_initiator_required', 403));
  assert.throws(() => f.service.resume(f.actor, runId, { resumeRequestId: id(), expectedRunRevision: current - 1 }), denied('resume_conflict', 409));
  const request = { resumeRequestId: id(), expectedRunRevision: current };
  const receipt = f.service.resume(f.actor, runId, request);
  assert.equal(receipt.runId, runId);
  assert.equal(f.service.resume(f.actor, runId, request).runId, runId, 'a replayed resume returns its receipt');
  assert.throws(() => f.service.resume(f.actor, runId, { ...request, expectedRunRevision: current + 5 }), denied('request_conflict', 409));
  await f.idle();
  assert.equal(f.opened, opened + 1, 'one resume starts the model once');
  assert.equal(runs(f), 1);
});

test('recovery: a finished task cannot be resumed and a resume never creates a second task', async t => {
  const f = fixture(t), { runId } = await waitingRun(f);
  const record = f.service.store.require<RunRecord>('run', runId);
  record.run = { ...record.run, phase: 'terminal', outcome: 'succeeded' } as Run; delete record.run.inputRequest;
  f.service.store.put('run', runId, record);
  const opened = f.opened;
  assert.throws(() => f.service.resume(f.actor, runId, { resumeRequestId: id(), expectedRunRevision: record.run.revision }), denied('resume_conflict', 409));
  await f.idle();
  assert.equal(f.opened, opened); assert.equal(runs(f), 1);
});
