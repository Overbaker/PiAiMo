// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { captureFixture } from './capture-support.js';
import { bytesHash, CloudError } from '../src/store.js';
import { readViewCapture } from '../src/canvas/view-capture.js';
import type { CapturePasteRequest, CaptureStored } from '@aimo/contracts';
import { CloudHttp } from '../src/http.js';
import { capturePng } from './capture-png-support.js';

const png = capturePng();
const input = (f: ReturnType<typeof captureFixture>): CapturePasteRequest => ({ record: f.push().record, imagePngBase64: png.toString('base64'), position: { x: 123, y: 456 } });
function discover(f: ReturnType<typeof captureFixture>) {
  f.service.store.put('discovery', f.deviceId, { targets: { targets: [{ target: { deviceId: f.deviceId, kind: 'host_selector', hostInstanceId: f.record.document.hostInstanceId, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: f.record.document.documentId }, availability: 'Ready' }] } });
}

test('clipboard paste stores an unavailable source, reuses one pair and places once per area', t => {
  const f = captureFixture(t), request = input(f);
  const receipt = f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request);
  assert.equal(receipt.restoreUnavailable, true);
  const record = readViewCapture(f.service.artifacts, f.actor, f.project.projectId, receipt.recordRef);
  assert.equal(record.restoreUnavailable, true);
  assert.deepEqual(f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request), receipt);
  const area = f.areas.read(f.actor, f.area.areaId);
  assert.equal(area.placements.length, 1); assert.equal(area.draft.references.length, 2);
  assert.deepEqual(area.placements[0]!.position, request.position);
  const second = f.createArea();
  const next = f.inbox.paste(f.actor, f.project.projectId, second.areaId, request);
  assert.deepEqual(next.recordRef, receipt.recordRef);
  assert.equal(f.areas.read(f.actor, second.areaId).placements.length, 1);
  assert.equal(f.service.artifacts.list(f.project.projectId).length, 2);
});

test('push then paste and paste then push share captureId and references', t => {
  for (const pushFirst of [true, false]) {
    const f = captureFixture(t); discover(f);
    f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'tab' });
    const request = input(f), push = { captureId: request.record.captureId!, record: request.record, image: { size: png.length, sha256: bytesHash(png), pngBase64: request.imagePngBase64 } };
    const first = pushFirst ? f.inbox.push(f.deviceId, push).payload as CaptureStored : f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request);
    const second = pushFirst ? f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request) : f.inbox.push(f.deviceId, push).payload as CaptureStored;
    assert.deepEqual(first.recordRef, second.recordRef);
    assert.equal(f.areas.read(f.actor, f.area.areaId).placements.length, 1);
  }
});

test('paste rejects identity reuse, foreign projects, page views and oversized content', t => {
  const f = captureFixture(t), request = input(f);
  f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request);
  assert.throws(() => f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, { ...request, record: { ...request.record, viewportName: 'different' } }), /identity|content/i);
  assert.throws(() => f.inbox.paste(f.actor, 'foreign', f.area.areaId, input(f)));
  assert.throws(() => f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, { ...input(f), record: { ...f.push().record, view: { kind: 'page' } } }));
  assert.throws(() => f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, { ...input(f), imagePngBase64: Buffer.concat([png, Buffer.alloc(8 * 1024 * 1024)]).toString('base64') }));
  const large = input(f); large.record.selection.objects = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), name: 'n'.repeat(1000) }));
  assert.throws(() => f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, large));
});

test('paste HTTP requires a browser session and CSRF and accepts PNG above the ordinary JSON limit', async t => {
  const f = captureFixture(t), http = new CloudHttp(f.service, { publicUrl: 'http://localhost', designWorkflows: true });
  await http.listen(0); const address = http.server.address(); if (!address || typeof address === 'string') throw Error('address');
  const url = `http://127.0.0.1:${address.port}/api/v1/projects/${f.project.projectId}/areas/${f.area.areaId}/captures`;
  const request = input(f); request.imagePngBase64 = capturePng(Buffer.alloc(4 * 1024 * 1024, 65)).toString('base64');
  try {
    const headers = { 'content-type': 'application/json', cookie: 'aimo_session=' + f.actor.sessionId, 'x-csrf-token': f.actor.csrfToken };
    assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, 'x-csrf-token': '' }, body: '{}' })).status, 403);
    const result = await fetch(url, { method: 'POST', headers, body: JSON.stringify(request) });
    assert.equal(result.status, 200, await result.text());
  } finally { http.server.closeAllConnections(); await new Promise<void>(resolve => http.server.close(() => resolve())); }
});

test('paste into another project copies project-scoped artifacts and preserves the push destination', t => {
  const f = captureFixture(t); discover(f);
  const destination = f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'tab' });
  const request = input(f), first = f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request);
  const other = f.service.createProject(f.actor, 'Other'), area = f.createArea(other.projectId);
  const second = f.inbox.paste(f.actor, other.projectId, area.areaId, request);
  assert.notDeepEqual(first.recordRef, second.recordRef);
  assert.equal(f.service.artifacts.get(second.recordRef).projectId, other.projectId);
  assert.deepEqual(f.service.store.get('capture_destination', f.deviceId), destination);
  assert.equal(second.restoreUnavailable, false);
  assert.equal(second.deviceId, f.deviceId);
});

test('device placeholder is never trusted for restore and failed placement cannot change capture identity', t => {
  const f = captureFixture(t), request = input(f);
  request.record.document = { ...request.record.document, deviceId: 'someone-elses-device' };
  request.record.restoreUnavailable = false;
  const receive = t.mock.method(f.areas, 'receiveCapture', () => { throw Error('placement failed'); });
  assert.throws(() => f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request), /placement failed/);
  receive.mock.restore();
  assert.throws(() => f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, { ...request, record: { ...request.record, viewportName: 'changed' } }), /content/i);
  assert.equal(f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request).restoreUnavailable, true);
});

test('pasting Image=No delivery promotes selection-only capture to one image card and one current record', t => {
  const f = captureFixture(t); discover(f);
  f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'tab' });
  const request = input(f), push = { captureId: request.record.captureId!, record: request.record };
  const selection = f.inbox.push(f.deviceId, push).payload as CaptureStored;
  assert.equal(f.areas.read(f.actor, f.area.areaId).draft.references.length, 1);
  const pasted = f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request);
  assert.ok(pasted.imageRef); assert.notDeepEqual(pasted.recordRef, selection.recordRef);
  f.inbox.push(f.deviceId, push);
  f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request);
  const area = f.areas.read(f.actor, f.area.areaId);
  assert.equal(area.placements.length, 1); assert.equal(area.draft.references.length, 2);
  assert.ok(!area.draft.references.some(ref => ref.artifactRef.artifactId === selection.recordRef.artifactId));
});

test('clipboard PNG re-encoding reuses the first immutable pair in either delivery order', t => {
  for (const pushFirst of [true, false]) {
    const f = captureFixture(t); discover(f);
    f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'tab' });
    const request = input(f), converted = capturePng(Buffer.from('clipboard re-encoding'));
    const push = { captureId: request.record.captureId!, record: request.record, image: { size: png.length, sha256: bytesHash(png), pngBase64: png.toString('base64') } };
    request.imagePngBase64 = converted.toString('base64');
    const first = pushFirst ? f.inbox.push(f.deviceId, push).payload as CaptureStored : f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request);
    const next = pushFirst ? f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request) : f.inbox.push(f.deviceId, push).payload as CaptureStored;
    assert.deepEqual(next.recordRef, first.recordRef); assert.deepEqual(next.imageRef, first.imageRef);
    assert.equal(f.areas.read(f.actor, f.area.areaId).placements.length, 1);
  }
});

test('paste completes an admitted upload before the device retries, including PNG re-encoding', t => {
  const f = captureFixture(t); discover(f);
  f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'tab' });
  const request = input(f), push = { captureId: request.record.captureId!, record: request.record, image: { size: png.length, sha256: bytesHash(png) } };
  assert.equal(f.inbox.push(f.deviceId, push).kind, 'capture.upload_required');
  request.imagePngBase64 = capturePng(Buffer.from('clipboard')).toString('base64');
  const pasted = f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request);
  const retried = f.inbox.push(f.deviceId, push);
  assert.equal(retried.kind, 'capture.stored');
  assert.deepEqual((retried.payload as CaptureStored).recordRef, pasted.recordRef);
  assert.equal(f.areas.read(f.actor, f.area.areaId).placements.length, 1);
});
