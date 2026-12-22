// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { captureFromHtml, decodeCaptureRecord, MAX_CAPTURE_RECORD } from '../src/design-canvas/clipboard-capture.js';
import { pasteCapture } from '../src/design-canvas/clipboard-capture.js';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { uploadQueueFor } from '../src/design-canvas/upload-queue.js';
import { UploadCard, uploadNodes } from '../src/design-canvas/upload-card.js';
import { renderToStaticMarkup } from 'react-dom/server';
import { captureHttp } from '../src/design-canvas/host-capture.js';
import type { Artifact, AuthSession, CanvasTaskArea, CapturePasteResponse } from '@aimo/contracts/web';
const record = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-rhino-full.json', import.meta.url), 'utf8'));
delete record.imageRef; record.trigger = 'hotkey';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const png = 'iVBORw0KGgo=';
const parse = (encoded = encode(record), src = `data:image/png;base64,${png}`) => () => ({ querySelector: () => ({ getAttribute: (name: string) => name === 'src' ? src : encoded }) }) as unknown as Document;
test('clipboard UTF-8 base64url record retains camera, screen boxes and hotkey trigger', () => {
  const value = { ...record, viewportName: '透视 🏠' };
  assert.deepEqual(decodeCaptureRecord(encode(value)), value);
  for (const bad of ['not html', encode({}), encode({ ...record, imageRef: { artifactId: 'foreign', version: 1 } }), encode({ ...record, schemaVersion: 'aimo/view-capture/v1' }), 'a'.repeat(MAX_CAPTURE_RECORD * 2)]) assert.equal(decodeCaptureRecord(bad), undefined);
});
test('clipboard prefers PNG files and falls back to embedded data URI without fetching external URLs', async () => {
  const file = new File(['png'], 'clipboard.png', { type: 'image/png' });
  assert.equal(captureFromHtml('<img>', [file], parse())?.image, file);
  const embedded = captureFromHtml('<img>', [], parse());
  assert.equal(Buffer.from(await embedded!.image.arrayBuffer()).toString('base64'), png);
  assert.equal(captureFromHtml('<img>', [], parse(encode(record), 'https://example.com/private.png')), undefined);
  assert.equal(captureFromHtml('<img>', [], parse('invalid')), undefined);
  assert.equal(captureFromHtml('', [file], parse()), undefined);
});

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const receipt: CapturePasteResponse = { captureId: record.captureId, recordRef: { artifactId: 'record', version: 1 }, imageRef: { artifactId: 'image', version: 1 }, deviceId: 'matched-device', projectId: 'p', areaId: 'a', restoreUnavailable: true };
const position = { x: 100, y: 200 };
const capture = () => ({ record, image: new Blob([Buffer.from(png, 'base64')], { type: 'image/png' }) });
function canvas() {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'csrf' } as AuthSession;
  const controller = new DesignCanvasController(api, 'p', 'b');
  const area = { areaId: 'a', projectId: 'p', boardId: 'b', title: 'Area', revision: 1, boardRevision: 1, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', placements: [], discussionRefs: [], runRefs: [], draft: { intent: 'local text', references: [{ cardId: 'other', artifactRef: { artifactId: 'other', version: 1 } }] } } as unknown as CanvasTaskArea;
  controller.state.areas = [area]; controller.state.activeAreaId = 'a';
  const storedArea = { ...area, revision: 2, boardRevision: 2, placements: [{ placementId: 'image-card', resourceRef: { kind: 'artifact', resourceId: 'image', version: 1 }, position }],
    draft: { intent: 'server text', references: [{ cardId: 'image-card', artifactRef: receipt.imageRef! }, { cardId: 'record-card', artifactRef: receipt.recordRef }] } } as CanvasTaskArea;
  const artifacts = [ { ...receipt.recordRef, mediaType: 'application/vnd.aimo.view-capture+json', parentRefs: [receipt.imageRef], name: 'view-capture.json', kind: 'json' }, { ...receipt.imageRef, mediaType: 'image/png', parentRefs: [], name: 'capture.png', kind: 'image' } ].map(value => ({ projectId: 'p', availability: 'available', source: 'host_capture', ...value })) as Artifact[];
  const queue = uploadQueueFor(controller);
  return { controller, queue, storedArea, artifacts, close() { queue.clear(); controller.dispose(); } };
}
function previewMarkup(f: ReturnType<typeof canvas>): string {
  const node = uploadNodes(f.queue.snapshot(), f.queue, new WeakMap())[0];
  return node ? renderToStaticMarkup(UploadCard({ data: node.data } as never)) : '';
}

test('baseline b95fe429 paste performs nine requests including the full refresh and immutable record download', async t => {
  const f = canvas(), requests: string[] = [];
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://cloud.test' } });
  t.after(() => { if (location) Object.defineProperty(globalThis, 'location', location); else Reflect.deleteProperty(globalThis, 'location'); });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(options?.method === 'POST' ? 'POST' : 'recordBytes');
    return Response.json(options?.method === 'POST' ? receipt : { ...record, imageRef: receipt.imageRef });
  });
  f.controller.api.request = (async (operation, options) => {
    requests.push(operation);
    if (operation === 'getArtifact') return f.artifacts.find(artifact => artifact.artifactId === options?.params?.id);
    if (operation === 'listCanvasTaskAreas') return { areas: [f.storedArea] };
    if (operation === 'listArtifacts') return { artifacts: f.artifacts };
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] };
    if (operation === 'getBoard') return { boardId: 'b', revision: 2 };
    if (operation === 'createDownloadTicket') return { downloadUrl: '/api/v1/artifact-content/record-bytes' };
    throw Error(`Unexpected baseline request: ${operation}`);
  }) as ApiClient['request'];
  try {
    // Retain the old orchestration as the request-count baseline, using the real refresh/read methods.
    await f.controller.flush();
    const stored = await captureHttp<CapturePasteResponse>(f.controller.api, '/api/v1/projects/p/areas/a/captures', 'POST', {});
    for (const ref of [stored.recordRef, stored.imageRef!]) f.controller.acceptArtifact(await f.controller.api.request<Artifact>('getArtifact', { params: { id: ref.artifactId }, query: { version: ref.version } }));
    f.controller.notifyPastedCapture(stored, '');
    await f.controller.refreshCanvas();
    await f.controller.loadCaptureRecord(stored.recordRef);
    assert.equal(requests.length, 9);
    assert.deepEqual(requests, ['POST', 'getArtifact', 'getArtifact', 'listCanvasTaskAreas', 'listArtifacts', 'getDesignResourceGraph', 'getBoard', 'createDownloadTicket', 'recordBytes']);
    t.diagnostic(`measured baseline paste requests=${requests.length}`);
  } finally { f.close(); }
});

test('slow paste renders the Blob card before POST resolves, then replaces it with four requests and no record read', async t => {
  const f = canvas(), requests: string[] = [];
  let finishPost!: (response: Response) => void, finishArtifacts!: () => void;
  const artifactsGate = new Promise<void>(resolve => { finishArtifacts = resolve; });
  let flushes = 0;
  t.mock.method(f.controller, 'flush', async () => { flushes++; });
  t.mock.method(globalThis, 'fetch', (url, options) => {
    requests.push('POST');
    assert.equal(url, '/api/v1/projects/p/areas/a/captures');
    assert.equal(options?.method, 'POST');
    const input = JSON.parse(String(options?.body));
    assert.deepEqual(input.record, record); assert.deepEqual(input.position, position); assert.equal(input.imagePngBase64, png);
    return new Promise<Response>(resolve => { finishPost = resolve; });
  });
  f.controller.api.request = (async (operation, options) => {
    requests.push(operation);
    if (operation === 'getCanvasTaskArea') return f.storedArea;
    if (operation === 'getArtifact') {
      await artifactsGate;
      return f.artifacts.find(artifact => artifact.artifactId === options?.params?.id);
    }
    throw Error(`Unexpected request: ${operation}`);
  }) as ApiClient['request'];
  const revoked: string[] = [];
  t.mock.method(URL, 'revokeObjectURL', value => { revoked.push(value); });
  try {
    const started = performance.now(), pending = pasteCapture(f.controller, capture(), 'a', position);
    assert.equal(f.queue.snapshot().length, 1, 'local card exists before the first await');
    const entry = f.queue.snapshot()[0]!;
    assert.deepEqual(entry.position, position); assert.match(entry.previewUrl!, /^blob:/);
    assert.match(previewMarkup(f), /上传中/); assert.match(previewMarkup(f), /<img/);
    await tick();
    assert.deepEqual(requests, ['POST']); assert.equal(f.controller.active!.placements.length, 0);
    t.diagnostic(`local preview published in ${(performance.now() - started).toFixed(1)} ms while POST is unresolved`);
    finishPost(Response.json(receipt)); await tick();
    assert.deepEqual(requests, ['POST', 'getCanvasTaskArea', 'getArtifact', 'getArtifact'], 'both artifact reads start before either resolves');
    assert.equal(f.queue.snapshot().length, 1);
    finishArtifacts(); assert.deepEqual(await pending, receipt);
    assert.equal(flushes, 0); assert.equal(f.queue.snapshot().length, 0); assert.deepEqual(revoked, [entry.previewUrl]);
    assert.equal(f.controller.active!.placements[0]!.placementId, 'image-card');
    assert.equal(f.controller.active!.draft.intent, 'local text');
    assert.equal(f.controller.active!.draft.references.length, 3, 'keep local references and add both receipt refs');
    const cached = await f.controller.loadCaptureRecord(receipt.recordRef);
    assert.equal(cached.document.deviceId, 'matched-device'); assert.equal(cached.restoreUnavailable, true); assert.deepEqual(cached.imageRef, receipt.imageRef);
    assert.equal(requests.length, 4, 'no refreshCanvas, download ticket, or record download');
    t.diagnostic('paste requests: before=9 (POST + 2 metadata + 4 refresh + ticket + record), after=4; post-response reads run in parallel');
  } finally { f.close(); }
});

test('failed paste retains its local image and specific reason; retry uses the same capture and replaces the card', async t => {
  const f = canvas(); let posts = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    posts++; assert.equal(JSON.parse(String(options?.body)).record.captureId, record.captureId);
    if (posts === 1) return Response.json({ error: { code: 'capture_conflict', message: 'Capture identity was already used for different content.', category: 'conflict', retryPolicy: 'never', traceId: 'capture-test' } }, { status: 409 });
    return Response.json(receipt);
  });
  f.controller.api.request = (async (operation, options) => operation === 'getCanvasTaskArea' ? f.storedArea : f.artifacts.find(artifact => artifact.artifactId === options?.params?.id)) as ApiClient['request'];
  try {
    await assert.rejects(pasteCapture(f.controller, capture(), 'a', position), /Capture identity/);
    const entry = f.queue.snapshot()[0]!;
    assert.equal(entry.status, 'failed'); assert.match(entry.error!, /Capture identity/);
    assert.match(previewMarkup(f), /<img/); assert.match(previewMarkup(f), /重试/);
    f.queue.retry(entry.id); await tick(); await tick();
    assert.equal(posts, 2); assert.equal(f.queue.snapshot().length, 0); assert.equal(f.controller.active!.placements.length, 1);
  } finally { f.close(); }
});

test('artifact read retry keeps the receipt and does not POST the image twice', async t => {
  const f = canvas(); let posts = 0, failRead = true;
  t.mock.method(globalThis, 'fetch', async () => { posts++; return Response.json(receipt); });
  f.controller.api.request = (async (operation, options) => {
    if (operation === 'getCanvasTaskArea') return f.storedArea;
    if (failRead) throw Error('Artifact service temporarily unavailable');
    return f.artifacts.find(artifact => artifact.artifactId === options?.params?.id);
  }) as ApiClient['request'];
  try {
    await assert.rejects(pasteCapture(f.controller, capture(), 'a', position), /Artifact service/);
    assert.equal(f.queue.snapshot()[0]!.status, 'failed'); failRead = false;
    f.queue.retry(f.queue.snapshot()[0]!.id); await tick(); await tick();
    assert.equal(posts, 1); assert.equal(f.queue.snapshot().length, 0);
  } finally { f.close(); }
});

test('paste waits for queued edits in its own area and preserves a failed save instead of overwriting it', async t => {
  const f = canvas(); let posts = 0, flushes = 0;
  t.mock.method(globalThis, 'fetch', async () => { posts++; return Response.json(receipt); });
  f.controller.api.request = (async () => { throw Error('Save rejected: stale revision'); }) as ApiClient['request'];
  const flush = f.controller.flush.bind(f.controller);
  t.mock.method(f.controller, 'flush', async () => { flushes++; await flush(); });
  try {
    const edit = f.controller.edit('a', area => ({ ...area, title: 'unsaved title' }));
    assert.equal(f.controller.hasUnsavedAreaChanges('a'), true, 'queued edits count before operation starts');
    assert.equal(f.controller.hasUnsavedAreaChanges('another-area'), false);
    const paste = pasteCapture(f.controller, capture(), 'a', position);
    await assert.rejects(edit, /Save rejected/);
    await assert.rejects(paste, /Save rejected/);
    assert.equal(flushes, 1); assert.equal(posts, 0);
    assert.equal(f.controller.active!.title, 'unsaved title'); assert.equal(f.queue.snapshot()[0]!.status, 'failed');
  } finally { f.close(); }
});
