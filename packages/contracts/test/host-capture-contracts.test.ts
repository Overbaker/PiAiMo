// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { assertContract, assertResponse } from '../src/index.js';
import type { SchemaName, ViewCaptureRecord } from '../src/index.js';
import * as web from '../src/web.js';

const fixture = async (name: string): Promise<ViewCaptureRecord> => JSON.parse(await readFile(new URL(`../fixtures/view-capture/${name}.json`, import.meta.url), 'utf8'));
const [v1, full, noImage, realistic] = await Promise.all(['v1-min', 'v2-rhino-full', 'v2-no-image', 'v2-rhino-realistic'].map(fixture));
const legacy = JSON.parse(await readFile(new URL('../protocol/fixtures.json', import.meta.url), 'utf8'));
const target = { kind: 'host_selector', ...full!.document, scope: 'RhinoDocument' };
const time = '2026-10-16T08:00:00Z';
function accepts(name: SchemaName, value: unknown): void {
  for (const validate of [assertContract, assertResponse, web.assertContract, web.assertResponse]) assert.equal(validate(name, value), value);
}
function rejects(name: SchemaName, value: unknown): void {
  for (const validate of [assertContract, web.assertContract]) assert.throws(() => validate(name, value));
}

test('v1, complete Rhino v2 and selection-only v2 use the same capture contract', () => {
  for (const record of [v1, full, noImage, realistic]) accepts('ViewCaptureRecord', record);
  for (const item of legacy.valid.filter((item: { schema: string }) => item.schema === 'ViewCaptureRecord')) accepts('ViewCaptureRecord', item.value);
  assert.equal(noImage!.imageRef, undefined);
  assert.equal(full!.selection.objects.length, 3);
  assert.equal(full!.selection.objects[0]!.tags!['IFC.Class'], 'IfcColumn');
  const { host, units, view, captureId, trigger, ...base } = v1!;
  accepts('ViewCaptureRecord', { ...base, schemaVersion: 'aimo/view-capture/v2' });
  rejects('ViewCaptureRecord', { ...full, schemaVersion: 'aimo/view-capture/v3' });
  rejects('ViewCaptureRecord', { ...full, captureId: 'not-a-uuid' });
  for (const screenBox of [{ x: -0.1, y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 1.1, h: 1 }, { x: 0, y: 0, w: 1 }]) {
    rejects('ViewCaptureRecord', { ...full, selection: { ...full!.selection, objects: [{ ...full!.selection.objects[0], screenBox }] } });
  }
  rejects('ViewCaptureRecord', { ...full, selection: { ...full!.selection, subObjects: -1 } });
});

test('host capture handshake fields are optional and capture envelopes carry bounded payloads', () => {
  for (const name of ['ConnectorHello', 'ConnectorWelcome'] as const) {
    const original = legacy.valid.find((item: { schema: string }) => item.schema === name).value;
    assertContract(name, original);
    assertContract(name, name === 'ConnectorHello' ? { ...original, capabilities: { ...original.capabilities, supportsHostCapture: true } } : { ...original, acceptsHostCaptures: true });
  }
  const payloads = {
    'capture.push': { captureId: noImage!.captureId, record: noImage },
    'capture.upload_required': { captureId: full!.captureId, uploadTicket: { uploadId: 'upload', maxBytes: 8388608, expiresAt: time, uploadUrl: '/upload', uploadToken: 'token' } },
    'capture.stored': { captureId: full!.captureId, recordRef: { artifactId: 'record', version: 1 }, projectId: 'project', areaId: 'area' },
    'capture.deferred': { captureId: full!.captureId, reason: 'no_destination' },
    'capture.resume': {},
  };
  const envelope = (kind: string, payload: unknown) => ({ schemaVersion: 'aimo/v1', commandId: 'command', connectionEpoch: 'epoch', sentAt: time, kind, payload });
  for (const [kind, payload] of Object.entries(payloads)) {
    assertContract('DeviceEnvelope', envelope(kind, payload));
    assertResponse('DeviceEnvelope', envelope(kind, payload));
  }
  const image = { sha256: 'sha256:' + 'a'.repeat(64), size: 3, pngBase64: 'AQID' };
  assertContract('DeviceEnvelope', envelope('capture.push', { ...payloads['capture.push'], image }));
  assertContract('DeviceEnvelope', envelope('capture.push', { ...payloads['capture.push'], image: { sha256: image.sha256, size: 3000000, uploadId: 'upload' } }));
  assert.throws(() => assertContract('DeviceEnvelope', envelope('capture.push', { ...payloads['capture.push'], image: { ...image, uploadId: 'upload' } })));
  assert.throws(() => assertContract('DeviceEnvelope', envelope('capture.push', { ...payloads['capture.push'], image: { ...image, size: 8388609 } })));
  assert.throws(() => assertContract('DeviceEnvelope', envelope('capture.deferred', { captureId: full!.captureId, reason: 'other' })));
  assert.throws(() => assertContract('DeviceEnvelope', envelope('capture.resume', { captureId: full!.captureId })));
});

test('canvas events are valid outside a run and host artifact provenance is additive', () => {
  const base = { schemaVersion: 'aimo/events/v1', eventId: 'event', conversationId: 'conversation', sequence: 1, occurredAt: time };
  for (const event of [
    { ...base, type: 'canvas.capture_received', payload: { projectId: 'project', areaId: 'area', deviceId: full!.document.deviceId, captureId: full!.captureId, recordRef: { artifactId: 'record', version: 1 } } },
    { ...base, type: 'canvas.ifc_suggestions_changed', payload: { projectId: 'project', areaId: 'area', suggestionRefs: [{ artifactId: 'suggestion', version: 1 }] } },
  ]) accepts('ProductEvent', event);
  const artifact = { artifactId: 'record', version: 1, projectId: 'project', name: 'capture', origin: 'uploaded', mediaType: 'application/vnd.aimo.view-capture+json', kind: 'json', size: 100, contentHash: 'sha256:' + 'a'.repeat(64), availability: 'available', previewRefs: [], uploadedBy: 'device', parentRefs: [], createdAt: time };
  accepts('Artifact', artifact);
  accepts('Artifact', { ...artifact, source: 'host_capture' });
  rejects('Artifact', { ...artifact, source: 'other' });
});

test('object annotations preserve old fixtures, accept 50 references and reject 51', () => {
  const old = legacy.valid.flatMap((item: { schema: string; value: unknown }) => item.schema === 'Annotation' ? [item.value] : []);
  assert.ok(old.length > 0);
  for (const annotation of old) {
    accepts('Annotation', annotation);
    accepts('Annotation', { ...annotation, objectRefs: Array.from({ length: 50 }, (_, index) => ({ id: `object-${index}`, name: 'Column', layer: 'Structure' })) });
    rejects('Annotation', { ...annotation, objectRefs: Array.from({ length: 51 }, () => ({ id: 'object' })) });
  }
  const restore = { clientRequestId: 'restore', action: 'view_restore', target, artifactRef: { artifactId: 'record', version: 1 }, objectIds: [full!.selection.objects[0]!.id], selectionOnly: true };
  accepts('CanvasDocumentAction', restore);
  rejects('CanvasDocumentAction', { ...restore, action: 'snapshot' });
});

test('tag_objects limits writes and deletion keys to the whitelist; previous nulls support undo', () => {
  const tag = { objectId: full!.selection.objects[0]!.id, set: { 'IFC.Class': 'IfcColumn', 'IFC.Name': 'C-01', 'AiMo.Function': 'Column', 'AiMo.Tag.Source': 'human', 'AiMo.Tag.Fingerprint': 'fingerprint', 'Pset_ColumnCommon.LoadBearing': 'true' }, delete: ['IFC.PredefinedType'] };
  const action = { clientRequestId: 'tag', action: 'tag_objects', target, tags: [tag] };
  accepts('CanvasDocumentAction', action);
  accepts('CanvasDocumentAction', { ...action, tags: Array.from({ length: 200 }, () => tag) });
  rejects('CanvasDocumentAction', { ...action, tags: Array.from({ length: 201 }, () => tag) });
  rejects('CanvasDocumentAction', { ...action, tags: [] });
  for (const set of [{ Password: 'secret' }, { 'IFC.Class': '' }, { 'AiMo.Function': '   ' }, { 'IFC.Class': null }, { 'Pset_WallCommon.bad-key': 'value' }]) {
    rejects('CanvasDocumentAction', { ...action, tags: [{ ...tag, set }] });
  }
  rejects('CanvasDocumentAction', { ...action, tags: [{ ...tag, delete: ['Other.Key'] }] });
  rejects('CanvasDocumentAction', { ...action, action: 'snapshot' });
  const receipt = { actionId: 'action', executionId: 'execution', action: 'tag_objects', operation: { name: 'update_object_attributes', version: '1.0.0' }, sourceTarget: target, observation: { deviceId: 'device', observedAt: time, completeness: 'complete', targets: [] }, artifactRefs: [], message: 'Written', written: 1, missing: [], previous: [{ objectId: tag.objectId, values: { 'IFC.Class': null, 'IFC.Name': 'Old name' } }] };
  accepts('CanvasDocumentActionReceipt', receipt);
  const { previous, ...incomplete } = receipt;
  rejects('CanvasDocumentActionReceipt', incomplete);
  rejects('CanvasDocumentActionReceipt', { ...receipt, previous: [{ objectId: tag.objectId, values: { Password: 'secret' } }] });
  rejects('ViewCaptureRecord', { ...full, selection: { ...full!.selection, objects: [{ ...full!.selection.objects[0], tags: { Password: 'secret' } }] } });
});

test('IFC suggestions bound class names, confidence, function, properties and evidence', () => {
  const object = { objectId: full!.selection.objects[0]!.id, fingerprint: 'sha256:' + 'a'.repeat(64), ifcClass: 'IfcColumn', predefinedType: 'COLUMN', name: 'C-01', function: 'Load-bearing column', psets: [{ pset: 'Pset_ColumnCommon', property: 'LoadBearing', value: 'true' }], confidence: 0.9, evidence: ['Structure::Columns'], by: 'luna' };
  const suggestion = { schemaVersion: 'aimo/ifc-suggestion/v1', document: full!.document, objects: [object] };
  accepts('IfcSuggestionV1', suggestion);
  for (const change of [{ ifcClass: 'IfcInvented' }, { function: 'x'.repeat(81) }, { confidence: 1.1 }, { evidence: ['a', 'b', 'c', 'd'] }, { psets: Array.from({ length: 7 }, () => object.psets[0]) }, { by: 'unknown' }]) rejects('IfcSuggestionV1', { ...suggestion, objects: [{ ...object, ...change }] });
});


test('realistic C# record omits optional nulls and keeps wide-viewport dimensions and boxes bounded', () => {
  accepts('ViewCaptureRecord', realistic);
  assert.doesNotMatch(JSON.stringify(realistic), /:null/);
  assert.deepEqual(realistic!.size, { width: 4096, height: 2304 });
  assert.equal(realistic!.displayMode.id, undefined);
  assert.equal(realistic!.camera.lensLengthMillimeters, undefined);
  assert.equal(realistic!.selection.objects[0]!.name, '');
  assert.deepEqual(realistic!.selection.objects[0]!.screenBox, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
  rejects('ViewCaptureRecord', { ...realistic, size: { width: 5120, height: 2880 } });
  rejects('ViewCaptureRecord', { ...realistic, displayMode: { name: 'Unknown', id: null } });
  rejects('ViewCaptureRecord', { ...realistic, camera: { ...realistic!.camera, lensLengthMillimeters: null } });
});
