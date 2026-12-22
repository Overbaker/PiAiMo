// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Annotation, Artifact, ArtifactRef, AuthSession, Board, CanvasDocumentActionReceipt, CanvasTaskArea, CanvasVisualAction, Device, RunIntent, TargetAddress, TargetList } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { addAnnotatedInputs, drawNumberedMarks, markDigest, markedPageName, markedPageRefs, markedPageRenderer, type MarkCanvas, type MarkedInputHost } from '../src/design-canvas/marked-inputs.js';
import { captureRecordOf, captureResult, captureRhinoView, captureSourceOf, captureSources, documentActionMessage, isReadyRhinoDocument, restoreMessage, restoreTarget, VIEW_CAPTURE_MEDIA_TYPE, viewCaptureMenuItems } from '../src/design-canvas/view-capture.js';

const base = { coordinateSpace: { kind: 'normalized' as const, width: 1, height: 1 }, color: '#b95736' }; // color-literal-ok: test data
const elevation: ArtifactRef = { artifactId: 'elevation', version: 2 };
const point: Annotation = { ...base, annotationId: 'mark:0000000001:a', artifactRef: elevation, pageId: 'page-1', kind: 'text', position: { x: .25, y: .5 }, text: '窗洞改成落地窗' };
const region: Annotation = { ...base, annotationId: 'mark:0000000002:b', artifactRef: elevation, pageId: 'page-1', kind: 'stroke', points: [{ x: .5, y: .2 }, { x: .9, y: .2 }, { x: .9, y: .6 }, { x: .5, y: .6 }, { x: .5, y: .2 }], width: .01, text: '柱子加粗' };
const artifact = (ref: ArtifactRef, extra: Partial<Artifact> = {}): Artifact => ({ artifactId: ref.artifactId, version: ref.version, projectId: 'project', name: `${ref.artifactId}.png`, mediaType: 'image/png', kind: 'image', size: 1, contentHash: 'sha256:' + '0'.repeat(64), availability: 'available', previewRefs: [], parentRefs: [], createdAt: '2026-10-06T00:00:00Z', ...extra } as Artifact);

test('flattened marks are drawn with the display transform at rotation 0 and numbered in order', () => {
  const calls: string[] = [];
  const context = new Proxy({} as MarkCanvas, { get: (_target, name) => (...args: number[]) => { calls.push(`${String(name)}(${args.join(',')})`); }, set: () => true });
  drawNumberedMarks(context, { width: 1000, height: 500 }, [point, region]);
  // Point (.25,.5) on a 1000×500 page → (250,250); the region outline runs through its own corners.
  assert.ok(calls.includes('arc(250,250,18,0,6.283185307179586)'), calls.join(' '));
  assert.deepEqual(calls.filter(call => /^(moveTo|lineTo)/.test(call)), ['moveTo(500,100)', 'lineTo(900,100)', 'lineTo(900,300)', 'lineTo(500,300)', 'lineTo(500,100)']);
  assert.deepEqual(calls.filter(call => call.startsWith('fillText')), ['fillText(1,250,250)', 'fillText(2,500,100)']);
});

function host(artifacts: Artifact[] = [artifact(elevation)]) {
  const uploads: Array<{ name: string; basedOn?: ArtifactRef }> = [];
  const value: MarkedInputHost & { uploads: typeof uploads } = {
    uploads, state: { artifacts },
    previewUrl: async ref => `/api/v1/artifact-content/${ref.artifactId}`,
    uploadSketch: async (_image, name, basedOn) => { uploads.push({ name, ...(basedOn ? { basedOn } : {}) }); return { artifactId: `marked-${uploads.length}`, version: 1 }; },
  };
  return value;
}

test('each annotated page uploads one marked image derived from the original, and an unchanged page is not uploaded again', async t => {
  const rendered: Array<{ url: string; marks: readonly Annotation[] }> = [], original = { ...markedPageRenderer };
  markedPageRenderer.render = async page => { rendered.push(page); return new Blob(['png']); };
  markedPageRenderer.pageUrl = async (_host, ref, _artifact, page) => `page:${ref.artifactId}#${page}`;
  t.after(() => Object.assign(markedPageRenderer, original));
  const world = host();
  // The board stores an edit as remove-and-append; the marks are still drawn in creation order.
  const first = await markedPageRefs(world, { annotations: [region, point] });
  assert.deepEqual(first, [{ artifactId: 'marked-1', version: 1 }]);
  assert.deepEqual(rendered.map(page => [page.url, page.marks.map(mark => mark.annotationId)]), [['page:elevation#1', [point.annotationId, region.annotationId]]]);
  assert.deepEqual(world.uploads, [{ name: markedPageName('page-1', await markDigest([point, region])), basedOn: elevation }]);
  assert.deepEqual(await markedPageRefs(world, { annotations: [point, region] }), first, 'same marks: cached');
  assert.equal(world.uploads.length, 1);
  await markedPageRefs(world, { annotations: [point, { ...region, text: '柱子再加粗' }] });
  assert.equal(world.uploads.length, 2, 'changed text: a new marked image');
  // After a reload the earlier marked image is found by its name and lineage.
  const reloaded = host([artifact(elevation), artifact({ artifactId: 'earlier', version: 1 }, { name: markedPageName('page-1', await markDigest([point, region])), parentRefs: [elevation] })]);
  assert.deepEqual(await markedPageRefs(reloaded, { annotations: [point, region] }), [{ artifactId: 'earlier', version: 1 }]);
  assert.equal(reloaded.uploads.length, 0);
});

test('an unannotated input submits exactly as before; a capture image brings its view record', async () => {
  const intent = (): RunIntent => ({ clientRequestId: 'r', intent: '按标注修改', boardId: 'board', expectedBoardRevision: 1, inputArtifactRefs: [elevation], selectionRefs: [], annotations: [] });
  const plain = intent(), before = JSON.stringify(plain);
  await addAnnotatedInputs(host(), plain); assert.equal(JSON.stringify(plain), before);
  const capture = { artifactId: 'capture', version: 1 }, record = artifact({ artifactId: 'record', version: 1 }, { mediaType: VIEW_CAPTURE_MEDIA_TYPE, kind: 'json', parentRefs: [capture] });
  const withCapture = { ...intent(), inputArtifactRefs: [capture] };
  await addAnnotatedInputs(host([artifact(capture), record]), withCapture);
  assert.deepEqual(withCapture.inputArtifactRefs, [capture, { artifactId: 'record', version: 1 }]);
});

const rhino = (documentId: string, hostInstanceId = '11111111-1111-4111-8111-111111111111'): TargetAddress => ({ kind: 'host_selector', deviceId: 'pc', hostInstanceId, targetKind: 'Rhino', scope: 'RhinoDocument', documentId, displayName: 'tower.3dm' } as TargetAddress);
const docA = rhino('22222222-2222-4222-8222-222222222222'), docB = rhino('33333333-3333-4333-8333-333333333333');
const devices = [{ deviceId: 'pc', connectionState: 'online' }] as Device[];
const lists = (ready: TargetAddress[], busy: TargetAddress[] = []): TargetList[] => [{ deviceId: 'pc', observedAt: null, completeness: 'complete', targets: [...ready.map(target => ({ target, availability: 'Ready' })), ...busy.map(target => ({ target, availability: 'Busy' }))] } as TargetList];
const docArea = (targets: TargetAddress[]): CanvasTaskArea => ({ areaId: 'a', placements: targets.map((target, index) => ({ placementId: `doc-${index}`, resourceRef: { kind: 'document', resourceId: `document:${index}`, target, label: `文档 ${index}` }, position: { x: 0, y: 0 }, width: 340, height: 220, collapsed: false, locked: false })) } as unknown as CanvasTaskArea);

test('「截取 Rhino 视图」 is offered only for ready Rhino documents on the canvas, with labels on by default', () => {
  const gh = { ...docA, targetKind: 'Grasshopper', scope: 'GhDocument' } as unknown as TargetAddress;
  assert.equal(isReadyRhinoDocument({ devices, targetLists: lists([docA]) }, docA), true);
  assert.equal(isReadyRhinoDocument({ devices: [{ deviceId: 'pc', connectionState: 'offline' }] as Device[], targetLists: lists([docA]) }, docA), false);
  assert.equal(isReadyRhinoDocument({ devices, targetLists: lists([], [docA]) }, docA), false, 'not Ready');
  assert.equal(isReadyRhinoDocument({ devices, targetLists: lists([gh]) }, gh), false, 'not Rhino');
  const sources = captureSources({ devices, targetLists: lists([docA], [docB]) }, docArea([docA, docB, docA]));
  assert.deepEqual(sources.map(source => source.placementId), ['doc-0']);
  assert.deepEqual(captureSources({ devices, targetLists: lists([]) }, docArea([docA])), [], 'no ready document: no item');
  const chosen: boolean[] = [], items = viewCaptureMenuItems(sources, (_source, labels) => chosen.push(labels));
  assert.deepEqual(items.map(item => item.label), ['截取 Rhino 视图（在截图上标出选中对象）', '截取 Rhino 视图（不标出选中对象）']);
  items.forEach(item => item.action()); assert.deepEqual(chosen, [true, false]);
  assert.match(viewCaptureMenuItems(captureSources({ devices, targetLists: lists([docA, docB]) }, docArea([docA, docB])), () => undefined)[2]!.label, /· 文档 1$/);
});

test('a capture receipt names its image and record; the record stays attached to the image through artifact lineage', () => {
  const receipt = { action: 'view_capture', artifactRefs: [{ artifactId: 'png', version: 1 }, { artifactId: 'rec', version: 1 }], viewCaptureRef: { artifactId: 'rec', version: 1 }, message: 'ok' } as CanvasDocumentActionReceipt;
  assert.deepEqual(captureResult(receipt), { image: { artifactId: 'png', version: 1 }, record: { artifactId: 'rec', version: 1 } });
  assert.throws(() => captureResult({ ...receipt, artifactRefs: [{ artifactId: 'rec', version: 1 }] }), /不完整/);
  const record = artifact({ artifactId: 'rec', version: 1 }, { mediaType: VIEW_CAPTURE_MEDIA_TYPE, kind: 'json', parentRefs: [{ artifactId: 'png', version: 1 }] });
  assert.deepEqual(captureRecordOf([record], { artifactId: 'png', version: 1 }), { artifactId: 'rec', version: 1 });
  assert.equal(captureRecordOf([record], { artifactId: 'other', version: 1 }), undefined);
});

test('restore goes only to the exact captured document and reports missing objects', () => {
  const state = { devices, targetLists: lists([docA, docB]) };
  const document = { deviceId: 'pc', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino' as const, documentId: '33333333-3333-4333-8333-333333333333' };
  assert.deepEqual(restoreTarget(state, { document }), docB);
  assert.equal(restoreTarget(state, { document: { ...document, hostInstanceId: '44444444-4444-4444-8444-444444444444' } }), undefined, 'same path in another Rhino is not it');
  assert.equal(restoreMessage({ restore: { selected: 2, missing: ['55555555-5555-4555-8555-555555555555'] }, message: 'x' } as CanvasDocumentActionReceipt), '已在 Rhino 中恢复此视角，选中 2 个对象；1 个拍摄时选中的对象已不存在');
});

test('submitting an annotated reference sends the original, its marked image and the marks in creation order', async t => {
  const values = new Map<string, string>(), descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } } });
  const original = { ...markedPageRenderer };
  markedPageRenderer.render = async () => new Blob(['png']); markedPageRenderer.pageUrl = async () => 'page';
  t.after(() => { Object.assign(markedPageRenderer, original); if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  let area: CanvasTaskArea = { areaId: 'a', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: ['discussion'], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, collapsed: false, createdAt: '2026-10-06T00:00:00Z', updatedAt: '2026-10-06T00:00:00Z',
    draft: { intent: '', references: [{ cardId: 'card', artifactRef: elevation, pageId: 'page-1', position: { x: 0, y: 0 }, width: 340, height: 250, rotation: 0 }] } };
  const board: Board = { boardId: 'board', projectId: 'project', name: 'B', revision: 3, cards: [], annotations: [region, point], updatedAt: '2026-10-06T00:00:00Z' };
  const submitted: CanvasVisualAction[] = [], uploads: string[] = [];
  api.request = async <T>(operation: string, options?: { body?: unknown }) => {
    if (operation === 'getBoard') return structuredClone(board) as T;
    if (operation === 'updateCanvasTaskArea') { area = { ...area, ...(options!.body as Partial<CanvasTaskArea>), revision: area.revision + 1 }; return area as T; }
    if (operation === 'getWorkingSet') return { conversationId: 'discussion', revision: 0, entries: [] } as T;
    if (operation === 'createDownloadTicket') return { downloadUrl: '/api/v1/artifact-content/x' } as T;
    if (operation === 'submitCanvasVisualAction') { submitted.push(options!.body as CanvasVisualAction); area = { ...area, revision: area.revision + 1, runRefs: ['run'] }; return { area, receipt: { runId: 'run', phase: 'accepted', outcome: null, acceptedAt: '2026-10-06T00:00:00Z' } } as T; }
    if (operation === 'getRun') throw Error('not needed');
    if (operation === 'listCanvasTaskAreas') return { areas: [area] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    throw Error('unexpected ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board');
  controller.uploadSketch = async (_image, name, basedOn) => { uploads.push(`${name} ← ${basedOn?.artifactId}@${basedOn?.version}`); return { artifactId: 'marked', version: 1 }; };
  controller.state.areas = [area]; controller.state.artifacts = [artifact(elevation)]; controller.selectArea('a');
  await controller.submit('按标注修改');
  const intent = submitted[0]!.intent;
  assert.deepEqual(intent.inputArtifactRefs, [elevation, { artifactId: 'marked', version: 1 }]);
  assert.deepEqual(intent.annotations.map(mark => mark.text), ['窗洞改成落地窗', '柱子加粗']);
  assert.equal(uploads.length, 1); assert.match(uploads[0]!, /^标注-page-1-[0-9a-f]{16}\.png ← elevation@2$/);
});

test('a second card of the same document has its own capture command, and past four documents none is dropped', () => {
  const state = { devices, targetLists: lists([docA, docB]) }, area = docArea([docA, docB, docA]);
  assert.equal(captureSourceOf(state, area.placements[2])?.placementId, 'doc-2', 'the duplicate card of document A');
  assert.equal(captureSourceOf({ devices, targetLists: lists([], [docA]) }, area.placements[0]), undefined, 'not ready');
  const five = ['44444444-4444-4444-8444-444444444441', '44444444-4444-4444-8444-444444444442', '44444444-4444-4444-8444-444444444443', '44444444-4444-4444-8444-444444444444', '44444444-4444-4444-8444-444444444445'].map(id => rhino(id));
  const sources = captureSources({ devices, targetLists: lists(five) }, docArea(five)), rest: string[][] = [];
  const items = viewCaptureMenuItems(sources, () => undefined, more => rest.push(more.map(source => source.placementId)));
  assert.equal(items.length, 9); assert.equal(items.at(-1)!.label, '截取其他 Rhino 视图…');
  items.at(-1)!.action(); assert.deepEqual(rest, [['doc-4']]);
  // The 「截取其他 Rhino 视图…」 menu names its document even when only one is left there.
  assert.deepEqual(viewCaptureMenuItems(sources.slice(4), () => undefined, undefined, true).map(item => item.label), ['截取 Rhino 视图（在截图上标出选中对象） · 文档 4', '截取 Rhino 视图（不标出选中对象） · 文档 4']);
  assert.equal(viewCaptureMenuItems(sources, () => undefined).length, 10, 'without a picker every document is listed');
});

test('a capture whose image was not placed stays recoverable, and recovery places it where it was asked for', async t => {
  const values = new Map<string, string>(), descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  let area: CanvasTaskArea = { ...docArea([docA]), projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], viewport: { x: 0, y: 0, zoom: 1 }, collapsed: false, createdAt: '2026-10-06T00:00:00Z', updatedAt: '2026-10-06T00:00:00Z', draft: { intent: '', references: [] } };
  const image = { artifactId: 'png', version: 1 }, record = { artifactId: 'rec', version: 1 };
  const receipt = { action: 'view_capture', executionId: 'e', observation: lists([docA])[0], artifactRefs: [image, record], viewCaptureRef: record, message: 'ok' } as unknown as CanvasDocumentActionReceipt;
  const calls: string[] = []; let failures = new Set(['executeCanvasDocumentAction']);
  api.request = async <T>(operation: string, options?: { body?: unknown; params?: { id: string } }) => {
    calls.push(operation);
    if (failures.delete(operation)) throw new Error('网络中断');
    if (operation === 'executeCanvasDocumentAction') return structuredClone(receipt) as T;
    if (operation === 'getArtifact') return artifact({ artifactId: options!.params!.id, version: 1 }, options!.params!.id === 'rec' ? { mediaType: VIEW_CAPTURE_MEDIA_TYPE, kind: 'json', parentRefs: [image] } : {}) as T;
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', name: 'B', revision: 0, cards: [], annotations: [], updatedAt: '2026-10-06T00:00:00Z' } as T;
    if (operation === 'updateCanvasTaskArea') { area = { ...area, ...(options!.body as Partial<CanvasTaskArea>), revision: area.revision + 1 }; return structuredClone(area) as T; }
    throw Error('unexpected ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board'); t.after(() => controller.dispose());
  controller.state.areas = [area]; controller.state.devices = devices; controller.state.targetLists = lists([docA]); controller.selectArea('a');
  // An ambiguous response: the action stays pending with where its image goes.
  await assert.rejects(captureRhinoView(controller, 'a', docA, true, { x: 500, y: 40 }), /网络中断/);
  const [pending] = controller.pendingDocumentActions('a');
  assert.equal(pending?.request.action, 'view_capture'); assert.deepEqual(pending?.placement, { x: 500, y: 40 });
  // Recovery receives the stored receipt, but reading the image fails: still pending, nothing placed.
  failures = new Set(['getArtifact']);
  await assert.rejects(controller.retryDocumentAction(pending!.request.clientRequestId), /网络中断/);
  assert.equal(controller.pendingDocumentActions('a').length, 1, 'a receipt alone does not complete a capture');
  // The next recovery completes it like a first attempt: the image card is placed at the asked position.
  const done = await controller.retryDocumentAction(pending!.request.clientRequestId);
  assert.equal(documentActionMessage(done), '已放置 Rhino 视图截图；可标注后作为输入');
  const placed = controller.active!.placements.filter(value => value.resourceRef.kind === 'artifact' && value.resourceRef.resourceId === 'png');
  assert.equal(placed.length, 1); assert.deepEqual(placed[0]!.position, { x: 500, y: 40 });
  assert.equal(controller.pendingDocumentActions('a').length, 0);
  assert.deepEqual(captureRecordOf(controller.state.artifacts, image), record);
  assert.equal(calls.filter(value => value === 'executeCanvasDocumentAction').length, 3, 'every attempt reused the one action identity');
  assert.equal(documentActionMessage({ action: 'view_restore', restore: { selected: 1, missing: [] }, message: 'x' } as unknown as CanvasDocumentActionReceipt), '已在 Rhino 中恢复此视角，选中 1 个对象');
});

test('a capture placed by a save whose response was lost completes on recovery, keeping unrelated unsaved edits', async t => {
  const values = new Map<string, string>(), descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  const image = { artifactId: 'png', version: 1 }, record = { artifactId: 'rec', version: 1 };
  const receipt = { action: 'view_capture', executionId: 'e', observation: lists([docA])[0], artifactRefs: [image, record], viewCaptureRef: record, message: 'ok' } as unknown as CanvasDocumentActionReceipt;
  /** An area service with CAS; `lose` lets the next update commit and then drops its response, `refuse` fails it before the service. */
  const world = (move: boolean) => {
    const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
    const state = { area: { ...docArea([docA]), projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], viewport: { x: 0, y: 0, zoom: 1 }, collapsed: false, createdAt: '2026-10-06T00:00:00Z', updatedAt: '2026-10-06T00:00:00Z', draft: { intent: '', references: [] } } as CanvasTaskArea, updates: 0, next: 'lose' as 'lose' | 'refuse' | undefined };
    api.request = async <T>(operation: string, options?: { body?: unknown; params?: { id: string } }) => {
      if (operation === 'executeCanvasDocumentAction') return structuredClone(receipt) as T;
      if (operation === 'getArtifact') return artifact({ artifactId: options!.params!.id, version: 1 }, options!.params!.id === 'rec' ? { mediaType: VIEW_CAPTURE_MEDIA_TYPE, kind: 'json', parentRefs: [image] } : {}) as T;
      if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', name: 'B', revision: 0, cards: [], annotations: [], updatedAt: '2026-10-06T00:00:00Z' } as T;
      if (operation === 'getCanvasTaskArea') return structuredClone(state.area) as T;
      if (operation === 'updateCanvasTaskArea') {
        state.updates++;
        const { expectedRevision, expectedBoardRevision: _board, ...fields } = options!.body as CanvasTaskArea & { expectedRevision: number; expectedBoardRevision: number };
        const mode = state.next; state.next = undefined;
        if (mode === 'refuse') throw new Error('网络中断');
        if (expectedRevision !== state.area.revision) throw new ApiFailure(409, { code: 'canvas_area_stale', category: 'conflict', message: 'Area changed.' } as never);
        state.area = { ...state.area, ...fields, revision: state.area.revision + 1 };
        if (mode === 'lose') throw new Error('网络中断');
        return structuredClone(state.area) as T;
      }
      throw Error('unexpected ' + operation);
    };
    const controller = new DesignCanvasController(api, 'project', 'board'); t.after(() => controller.dispose());
    controller.state.areas = [structuredClone(state.area)]; controller.state.devices = devices; controller.state.targetLists = lists([docA]); controller.selectArea('a');
    return { controller, state, move };
  };
  for (const move of [false, true]) {
    const { controller, state } = world(move);
    await assert.rejects(captureRhinoView(controller, 'a', docA, true, { x: 500, y: 40 }), /网络中断/);
    assert.equal(state.area.placements.filter(value => value.resourceRef.kind === 'artifact').length, 1, 'the placement did commit');
    if (move) {
      // A later unrelated edit also fails to save; it stays on screen as an unsaved change.
      state.next = 'refuse';
      await assert.rejects(controller.edit('a', area => ({ ...area, placements: area.placements.map(value => value.placementId === 'doc-0' ? { ...value, position: { x: 90, y: 90 } } : value) })), /网络中断/);
    }
    const [pending] = controller.pendingDocumentActions('a'), updates = state.updates;
    await controller.retryDocumentAction(pending!.request.clientRequestId);
    assert.equal(controller.pendingDocumentActions('a').length, 0, 'recovery completes instead of stalling on canvas_area_stale');
    assert.equal(state.updates, updates, 'no stale save is resent');
    assert.equal(state.area.placements.filter(value => value.resourceRef.kind === 'artifact').length, 1, 'still one image card');
    const local = controller.active!;
    assert.equal(local.placements.filter(value => value.resourceRef.kind === 'artifact').length, 1);
    if (move) {
      assert.deepEqual(local.placements.find(value => value.placementId === 'doc-0')!.position, { x: 90, y: 90 }, 'the unrelated unsaved move is kept');
      assert.equal(controller.hasUnsavedChanges, true);
    } else {
      assert.equal(local.revision, state.area.revision, 'the service copy is accepted');
      assert.equal(controller.hasUnsavedChanges, false);
    }
  }
});
