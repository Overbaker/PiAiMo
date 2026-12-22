// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CanvasModelGenerationJob, CanvasTaskArea, CanvasTaskAreaUpdate, DesignGraphRelation } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { DesignResourceGraph } from '../src/design-workflows/resource-graph.js';
import { CANVAS_FACE_LIMIT, createManagedBytes, type CanvasGenerationRecord } from '../src/hybrid-modeling/bridge.js';
import { generationPlacementId, generationRelationId } from '../src/canvas/model-generation-placement.js';
import { FAKE_TRIPO_KEY, FakeTripo } from '../../../packages/hybrid-modeling/test/support/fake-tripo.js';
import { account, actor, ManagedPiFactory } from './support/round2.js';

/** Canvas 11.8: the service places a finished generation beside its source card and links it back, once. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const changes = (area: CanvasTaskArea, patch: Partial<CanvasTaskArea> = {}): CanvasTaskAreaUpdate => {
  const { areaId: _a, projectId: _p, boardId: _b, revision, boardRevision, createdAt: _c, updatedAt: _u, ...fields } = { ...area, ...patch };
  return { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision };
};

async function fixture(t: test.TestContext, fakeOptions: ConstructorParameters<typeof FakeTripo>[0] = { pollsBeforeDone: 1 }) {
  const root = resolve(import.meta.dirname, '../../../tmp'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(root + '/canvas-generation-placement-'), fake = await new FakeTripo(fakeOptions).start();
  const open = (initialize: boolean) => new AiMoSessionService({ dataDirectory: directory, initialize, publicUrl: 'http://127.0.0.1:3000', accounts: [account], piFactory: new ManagedPiFactory(),
    hybridModeling: { maxConcurrent: 1, tripo: { apiKey: () => FAKE_TRIPO_KEY, baseUrl: fake.baseUrl, sleep: async () => {}, config: { maxPolls: 3, pollIntervalMs: 1, maxPollIntervalMs: 1 } } } });
  const state = { service: open(true) };
  t.after(async () => { await state.service.close(); await fake.close(); rmSync(directory, { recursive: true, force: true }); });
  const project = state.service.createProject(actor, 'Canvas placement'), board = state.service.createBoard(actor, project.projectId, 'Board');
  const image = (bytes = PNG) => createManagedBytes(state.service.artifacts, project.projectId, { principalId: 'round2' }, '立面照片.png', bytes, 'image', 'image/png', []);
  const areas = () => new CanvasTaskAreas(state.service);
  const area = (areaId: string) => state.service.store.require<CanvasTaskArea>('canvas_task_area', areaId);
  /** An area with the source image card at (100, 60). */
  const areaWith = (sourceRef: { artifactId: string; version: number }, placementId = 'source-card') => {
    const created = areas().create(actor, project.projectId, { boardId: board.boardId, expectedBoardRevision: state.service.board(actor, board.boardId).revision, title: 'Area', clientRequestId: `area-${placementId}` });
    return areas().update(actor, created.areaId, changes(created, { placements: [{ placementId, resourceRef: { kind: 'artifact', resourceId: sourceRef.artifactId, version: sourceRef.version, pageId: 'page-1' }, position: { x: 100, y: 60 }, width: 340, height: 250, collapsed: false, locked: false }] }));
  };
  const hybrid = () => state.service.hybrid!;
  const settled = async (jobId: string): Promise<CanvasModelGenerationJob> => {
    await hybrid().settle(jobId);
    return hybrid().listCanvasGenerations('round2', project.projectId).jobs.find(job => job.jobId === jobId)!;
  };
  const relations = () => state.service.store.all<DesignGraphRelation & { projectId: string }>('design_graph_relation').filter(value => value.projectId === project.projectId);
  const reopen = async () => { await state.service.close(); state.service = open(false); };
  return { fake, state, project, board, image, areas, area, areaWith, hybrid, settled, relations, reopen, directory };
}

test('a finished generation is placed beside its source card and linked iterated_from once, without a browser', async t => {
  const f = await fixture(t), sourceRef = f.image(), before = f.areaWith(sourceRef);
  const boardRevision = f.state.service.board(actor, f.board.boardId).revision;
  const started = await f.hybrid().startCanvasGeneration('round2', f.project.projectId, { sourceRef, options: {}, origin: { areaId: before.areaId, placementId: 'source-card' } });
  assert.deepEqual(started.origin, { areaId: before.areaId, placementId: 'source-card' });
  assert.equal(started.placement, undefined, 'nothing is placed while the job runs');
  const done = await f.settled(started.jobId);
  assert.equal(done.state, 'succeeded');
  assert.equal(done.placement?.state, 'placed', JSON.stringify(done.placement));
  assert.equal(done.placement?.relationId, generationRelationId(done.jobId));
  // The card: beside the source (x + width + 40, same y), as the exact GLB version, one area revision, board untouched.
  const after = f.area(before.areaId), card = after.placements.find(value => value.placementId === generationPlacementId(done.jobId));
  assert.ok(card, 'the result card is placed');
  assert.deepEqual(card.position, { x: 100 + 340 + 40, y: 60 });
  assert.deepEqual(card.resourceRef, { kind: 'artifact', resourceId: done.resultRef!.artifactId, version: done.resultRef!.version, pageId: 'page-1' });
  assert.equal(after.revision, before.revision + 1);
  assert.equal(f.state.service.board(actor, f.board.boardId).revision, boardRevision, 'service projection does not advance the board revision');
  // The link: confirmed iterated_from from the result to its source, between the two cards' resources.
  const [relation] = f.relations();
  assert.equal(f.relations().length, 1);
  assert.deepEqual([relation!.relationId, relation!.purpose, relation!.provenance, relation!.sourceResourceId, relation!.targetResourceId],
    [generationRelationId(done.jobId), 'iterated_from', 'user', `artifact:${done.resultRef!.artifactId}:v1`, `artifact:${sourceRef.artifactId}:v1`]);
  assert.match(relation!.note ?? '', /Tripo 三维生成 · 20 credits/);
  // The provider was asked for a bounded mesh, and the result is named after its source card.
  const submitted = JSON.parse(f.fake.requests.find(r => r.path.endsWith('/image-to-model'))!.body.toString());
  assert.equal(submitted.face_limit, CANVAS_FACE_LIMIT);
  assert.equal(done.options.faceLimit, CANVAS_FACE_LIMIT);
  assert.equal(f.state.service.artifacts.get(done.resultRef!).name, '立面照片 · 三维模型.glb');
  assert.equal(f.state.service.artifacts.get(done.meshRef!).name, '立面照片 · 三维模型.mesh.json');
  // Asking again for the same card returns the placed job and changes nothing.
  const again = await f.hybrid().startCanvasGeneration('round2', f.project.projectId, { sourceRef, options: {}, origin: { areaId: before.areaId, placementId: 'source-card' } });
  assert.equal(again.jobId, done.jobId); assert.equal(f.fake.paidSubmissions(), 1);
  assert.equal(f.area(before.areaId).revision, after.revision); assert.equal(f.relations().length, 1);
});

test('placement is idempotent across a restart and a replay after a crash between placing and recording', async t => {
  const f = await fixture(t), sourceRef = f.image(), area = f.areaWith(sourceRef);
  const started = await f.hybrid().startCanvasGeneration('round2', f.project.projectId, { sourceRef, options: {}, origin: { areaId: area.areaId, placementId: 'source-card' } });
  const done = await f.settled(started.jobId); assert.equal(done.placement?.state, 'placed');
  const placed = f.area(area.areaId);
  // Restart: the replay sees a recorded placement and does nothing.
  await f.reopen();
  assert.equal(f.area(area.areaId).revision, placed.revision); assert.equal(f.relations().length, 1);
  // Crash after the area/link write but before the job recorded its placement: the replay adopts what is there.
  const record = f.state.service.store.require<CanvasGenerationRecord>('hybrid_canvas_generation', done.jobId);
  const { placement: _placement, ...unrecorded } = record; f.state.service.store.put('hybrid_canvas_generation', done.jobId, unrecorded);
  await f.reopen();
  const replayed = f.state.service.store.require<CanvasGenerationRecord>('hybrid_canvas_generation', done.jobId).placement;
  assert.equal(replayed?.state, 'placed'); assert.equal(replayed?.placementId, generationPlacementId(done.jobId));
  const current = f.area(area.areaId);
  assert.equal(current.placements.filter(value => value.resourceRef.resourceId === done.resultRef!.artifactId).length, 1, 'never a second card');
  assert.equal(current.revision, placed.revision, 'nothing was rewritten');
  assert.equal(f.relations().length, 1, 'never a second link');
  // A job that succeeded while nothing placed it (e.g. before this release) is placed on restart.
  const { placement: _again, ...legacy } = f.state.service.store.require<CanvasGenerationRecord>('hybrid_canvas_generation', done.jobId);
  f.state.service.store.put('hybrid_canvas_generation', done.jobId, legacy);
  f.state.service.store.put('canvas_task_area', area.areaId, { ...current, placements: current.placements.filter(value => value.placementId !== generationPlacementId(done.jobId)) });
  f.state.service.store.delete('design_graph_relation', generationRelationId(done.jobId));
  await f.reopen();
  assert.equal(f.area(area.areaId).placements.filter(value => value.placementId === generationPlacementId(done.jobId)).length, 1);
  assert.equal(f.relations().length, 1);
});

test('without an origin the source card is found on the canvas; a card placed as a resource keeps its resource', async t => {
  const f = await fixture(t), sourceRef = f.image();
  const graph = new DesignResourceGraph(f.state.service.store, (a, p) => f.state.service.project(a, p), f.state.service.artifacts);
  graph.create(actor, f.project.projectId, 'artifact', 'Facade photo', 'facade-photo', sourceRef);
  const shown = f.areaWith(sourceRef, 'unused');
  const created = f.areas().update(actor, shown.areaId, changes(shown, { placements: [{ ...shown.placements[0]!, placementId: 'shown-as-resource', resourceRef: { kind: 'resource', resourceId: 'facade-photo' } }] }));
  const done = await f.settled((await f.hybrid().startCanvasGeneration('round2', f.project.projectId, { sourceRef, options: {} })).jobId);
  assert.equal(done.placement?.state, 'placed'); assert.equal(done.placement?.areaId, created.areaId);
  assert.deepEqual(f.area(created.areaId).placements.find(value => value.placementId === done.placement!.placementId)!.position, { x: 480, y: 60 });
  assert.equal(done.placement?.sourceResourceId, 'facade-photo');
  assert.equal(f.relations()[0]!.targetResourceId, 'facade-photo');
});

test('a result with no card to place beside fails visibly; retry places it once the card is back', async t => {
  const f = await fixture(t), sourceRef = f.image();
  const done = await f.settled((await f.hybrid().startCanvasGeneration('round2', f.project.projectId, { sourceRef, options: {} })).jobId);
  assert.deepEqual([done.state, done.placement?.state, done.placement?.errorCode], ['succeeded', 'failed', 'model_generation_area_missing']);
  assert.equal(f.relations().length, 0);
  // A failed placement is not retried by listings; the person's retry (starting again) places it without paying again.
  f.areaWith(sourceRef);
  assert.equal(f.hybrid().listCanvasGenerations('round2', f.project.projectId).jobs[0]!.placement?.state, 'failed');
  const retried = await f.hybrid().startCanvasGeneration('round2', f.project.projectId, { sourceRef, options: {} });
  assert.deepEqual([retried.jobId, retried.placement?.state], [done.jobId, 'placed']);
  assert.equal(f.fake.paidSubmissions(), 1); assert.equal(f.relations().length, 1);
});

test('failed generations can be removed from the canvas over HTTP; work in progress cannot', async t => {
  const f = await fixture(t, { pollsBeforeDone: 50 });
  f.fake.submitReplies.push({ status: 403, body: { code: 2010, message: 'Insufficient credits' } });
  const http = new CloudHttp(f.state.service, { publicUrl: 'http://127.0.0.1:3000' }); await http.listen(0); t.after(() => http.close());
  const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const session = f.state.service.auth.login('round2', 'round2-test-only');
  const headers = { Cookie: 'aimo_session=' + session.sessionId, Origin: 'http://127.0.0.1:3000', 'X-CSRF-Token': session.session.csrfToken };
  const dismiss = async (jobId: string) => { const r = await fetch(`http://127.0.0.1:${address.port}/api/v1/projects/${f.project.projectId}/model-generations/${jobId}/dismiss`, { method: 'POST', headers }); return { status: r.status, body: await r.json() as CanvasModelGenerationJob & { code?: string } }; };
  const poorRef = f.image(), poor = await f.settled((await f.hybrid().startCanvasGeneration('round2', f.project.projectId, { sourceRef: poorRef, options: {} })).jobId);
  assert.equal(poor.errorCode, 'tripo_insufficient_credits');
  const removed = await dismiss(poor.jobId); assert.equal(removed.status, 200); assert.equal(removed.body.dismissed, true);
  assert.equal(f.hybrid().listCanvasGenerations('round2', f.project.projectId).jobs.find(job => job.jobId === poor.jobId)!.dismissed, true);
  const busy = await f.hybrid().startCanvasGeneration('round2', f.project.projectId, { sourceRef: f.image(new Uint8Array([...PNG, 7])), options: {} });
  const refused = await dismiss(busy.jobId); assert.equal(refused.status, 409); assert.equal(refused.body.code, 'model_generation_active');
  assert.equal((await dismiss('00000000-0000-4000-8000-000000000000')).status, 404);
});
