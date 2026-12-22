// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import type { CaptureStored, UploadRequest } from '@aimo/contracts';
import { bytesHash, CloudError, id } from '../src/store.js';
import { readViewCapture } from '../src/canvas/view-capture.js';
import { captureFixture } from './capture-support.js';
import { capturePng } from './capture-png-support.js';
import { CaptureInbox as ConnectorCaptureInbox } from '../../connector/src/capture-inbox.js';
import { DeviceSession } from '../../connector/src/channel.js';
import { harness } from '../../connector/test/helpers.js';

const png = capturePng();
test('43 KiB PNG travels Connector channel → Cloud storage in one push, with no upload ticket or PUT', async t => {
  const f = captureFixture(t), connector = harness(), timing: string[] = [];
  t.mock.method(console, 'info', (line: string) => { timing.push(line); });
  f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'one' });
  const inbox = new ConnectorCaptureInbox({ journal: connector.journal, deviceId: f.deviceId, cloudUrl: 'https://cloud.test',
    fetch: (async () => { assert.fail('Small capture must not PUT'); }) as typeof fetch });
  const sent: string[] = [], replies: string[] = [];
  const session = new DeviceSession({ cloudUrl: 'https://cloud.test', credentials: { deviceId: f.deviceId, deviceCredential: 'secret', channelUrl: '/connector/v1/channel' }, connectorInstanceId: id(), engine: connector.engine, captures: inbox }, text => {
    sent.push(text);
    const envelope = JSON.parse(text), reply = f.inbox.push(f.deviceId, envelope.payload);
    replies.push(reply.kind);
    queueMicrotask(() => { void inbox.receive(reply.kind, reply.payload); });
  });
  try {
    session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: f.deviceId, protocolVersion: 'aimo/v1', serverTime: new Date().toISOString(), connectionEpoch: 'epoch-one', heartbeatIntervalMs: 15000, maxMessageBytes: 4 * 1024 * 1024, acceptsHostCaptures: true });
    const bytes = capturePng(Buffer.alloc(43 * 1024, 65)), pushed = f.push();
    const started = performance.now();
    assert.equal(inbox.admit(JSON.stringify({ kind: 'capture.push', record: pushed.record, imagePngBase64: bytes.toString('base64') })).ok, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(replies, ['capture.stored']); assert.equal(sent.length, 1);
    assert.equal(JSON.parse(sent[0]!).payload.image.pngBase64, bytes.toString('base64'));
    assert.equal(f.service.artifacts.list(f.project.projectId).length, 2);
    assert.equal(f.areas.read(f.actor, f.area.areaId).placements.length, 1);
    assert.equal(connector.journal.db.prepare('SELECT COUNT(*) AS n FROM captures').get()!.n, 0);
    assert.equal(timing.length, 1);
    assert.match(timing[0]!, /^capture_timing captureId=[a-f0-9-]+ receive→stored ms=\d+\.\d$/);
    t.diagnostic(`single-push storage: ${bytes.length} PNG bytes, ${Buffer.byteLength(sent[0]!)} envelope bytes, ${(performance.now() - started).toFixed(1)} ms; pushes=1, PUTs=0`);
  } finally { session.close(); await inbox.close(); connector.close(); }
});

test('capture destination is the latest focused tab/project; stale tab delete cannot clear it', t => {
  const f = captureFixture(t), other = f.service.createProject(f.actor, 'Other'), area = f.createArea(other.projectId);
  let resumes = 0; t.mock.method(f.service.devices, 'resumeCaptures', () => { resumes++; });
  const deferred = f.inbox.push(f.deviceId, f.push()); assert.equal(deferred.kind, 'capture.deferred');
  f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'tab-1' });
  f.inbox.setDestination(f.actor, f.deviceId, { projectId: other.projectId, areaId: area.areaId, tabId: 'tab-2' });
  f.inbox.deleteDestination(f.actor, f.deviceId, 'tab-1'); assert.equal(resumes, 2);
  const pushed = f.push(), result = f.inbox.push(f.deviceId, pushed); assert.equal(result.kind, 'capture.stored');
  const receipt = result.payload as CaptureStored; assert.equal(receipt.projectId, other.projectId); assert.equal(receipt.areaId, area.areaId);
  assert.deepEqual(f.inbox.push(f.deviceId, pushed), result);
  assert.equal(f.service.artifacts.list(other.projectId).length, 1);
  const storedArea = f.areas.read(f.actor, area.areaId); assert.equal(storedArea.placements.length, 0); assert.equal(storedArea.draft.references.length, 1);
  assert.equal(readViewCapture(f.service.artifacts, f.actor, other.projectId, receipt.recordRef).imageRef, undefined);
  f.inbox.deleteDestination(f.actor, f.deviceId, 'tab-2'); assert.equal(f.inbox.push(f.deviceId, f.push()).kind, 'capture.deferred');
});

test('capture stores one pair, places one image, references record, and sends session event', t => {
  const f = captureFixture(t), conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Capture' });
  const area = f.areas.read(f.actor, f.area.areaId); area.discussionRefs.push(conversation.conversationId); f.service.store.put('canvas_task_area', area.areaId, area);
  f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: area.areaId, tabId: 'one' });
  const push = { ...f.push(), image: { sha256: bytesHash(png), size: png.length, pngBase64: png.toString('base64') } };
  const result = f.inbox.push(f.deviceId, push); assert.equal(result.kind, 'capture.stored');
  assert.deepEqual(f.inbox.push(f.deviceId, push), result);
  const receipt = result.payload as CaptureStored, next = f.areas.read(f.actor, area.areaId);
  assert.equal(next.placements.length, 1); assert.equal(next.draft.references.length, 2);
  assert.deepEqual(f.service.artifacts.get(receipt.recordRef).parentRefs, [receipt.imageRef]);
  assert.equal(f.service.artifacts.get(receipt.imageRef!).source, 'host_capture');
  assert.equal(f.service.store.replay(conversation.conversationId, 0).filter(event => event.type === 'canvas.capture_received').length, 1);
});

test('capture while draft is submitting places only the image', t => {
  const f = captureFixture(t), conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Sending' }), area = f.areas.read(f.actor, f.area.areaId); area.discussionRefs = [conversation.conversationId]; f.service.store.put('canvas_task_area', area.areaId, area);
  f.service.store.put('canvas_durable_action', 'pending', { conversationId: conversation.conversationId });
  f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: area.areaId, tabId: 'one' });
  f.inbox.push(f.deviceId, { ...f.push(), image: { sha256: bytesHash(png), size: png.length, pngBase64: png.toString('base64') } });
  const next = f.areas.read(f.actor, area.areaId); assert.equal(next.placements.length, 1); assert.equal(next.draft.references.length, 0);
});

test('capture refuses foreign device identities, revoked devices and unadmitted device uploads', t => {
  const f = captureFixture(t), push = f.push();
  push.record.document.deviceId = 'foreign';
  assert.throws(() => f.inbox.push(f.deviceId, push), error => error instanceof CloudError && error.error.code === 'capture_record_invalid');
  const request: UploadRequest = { clientRequestId: id(), name: 'capture.png', mediaType: 'image/png', size: png.length, purpose: 'reference', kind: 'image', parentRefs: [], expectedContentHash: bytesHash(png) };
  assert.throws(() => f.service.artifacts.create({ kind: 'device', deviceId: f.deviceId }, f.project.projectId, request), error => error instanceof CloudError && error.error.code === 'execution_required');
  f.service.devices.revoke(f.deviceId); const revoked = f.push(); assert.deepEqual(f.inbox.push(f.deviceId, revoked).payload, { captureId: revoked.captureId, reason: 'device_unauthorized' });
});

test('large PNG uses a capture-bound upload ticket and keeps its admitted destination across focus changes', async t => {
  const f = captureFixture(t); f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'one' });
  const bytes = capturePng(Buffer.alloc(4 * 1024 * 1024, 65)), push = { ...f.push(), image: { size: bytes.length, sha256: bytesHash(bytes) } };
  const required = f.inbox.push(f.deviceId, push); assert.equal(required.kind, 'capture.upload_required'); if (required.kind !== 'capture.upload_required') throw Error('ticket');
  const ticket = required.payload.uploadTicket, other = f.createArea();
  f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: other.areaId, tabId: 'two' });
  await f.service.artifacts.receive(ticket.uploadId, ticket.uploadToken, Readable.from([bytes]) as IncomingMessage);
  const stored = f.inbox.push(f.deviceId, { ...push, image: { ...push.image, uploadId: ticket.uploadId } });
  assert.equal(stored.kind, 'capture.stored'); assert.equal((stored.payload as CaptureStored).areaId, f.area.areaId);
  assert.equal(f.areas.read(f.actor, other.areaId).placements.length, 0);
});

import { CloudHttp } from '../src/http.js';
test('capture destination and IFC list HTTP routes enforce browser auth and project membership', async t => {
  const f = captureFixture(t), http = new CloudHttp(f.service, { publicUrl: 'http://localhost', designWorkflows: true });
  await http.listen(0);
  const address = http.server.address(); if (!address || typeof address === 'string') throw Error('address');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const path = `/api/v1/devices/${f.deviceId}/capture-destination`, input = { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'tab' };
    const headers = { cookie: 'aimo_session=' + f.actor.sessionId, 'x-csrf-token': f.actor.csrfToken, 'content-type': 'application/json' };
    assert.equal((await fetch(base + path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) })).status, 401);
    assert.equal((await fetch(base + path, { method: 'PUT', headers, body: JSON.stringify(input) })).status, 200);
    assert.equal((await fetch(base + `/api/v1/projects/${f.project.projectId}/ifc-suggestions?areaId=${f.area.areaId}`, { headers })).status, 200);
    assert.equal((await fetch(base + path + '?tabId=tab', { method: 'DELETE', headers })).status, 204);
  } finally { http.server.closeAllConnections(); await new Promise<void>(resolve => http.server.close(() => resolve())); }
});

import { WebSocket } from 'ws';
import { now } from '../src/store.js';
test('negotiated capture channel defers, resumes and stores without an execution', { timeout: 10_000 }, async t => {
  const f = captureFixture(t), http = new CloudHttp(f.service, { publicUrl: 'http://localhost', designWorkflows: true });
  await http.listen(0); const address = http.server.address(); if (!address || typeof address === 'string') throw Error('address');
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/connector/v1/channel`, { headers: { Authorization: 'Bearer ' + f.credentials.deviceCredential } });
  const messages: Array<{ kind: string; connectionEpoch?: string; acceptsHostCaptures?: boolean; payload?: unknown }> = [];
  socket.on('message', bytes => messages.push(JSON.parse(bytes.toString())));
  const wait = async (kind: string) => {
    const end = Date.now() + 4000;
    while (!messages.some(message => message.kind === kind)) { if (Date.now() >= end) throw Error('Missing ' + kind + ': ' + JSON.stringify(messages)); await new Promise(resolve => setTimeout(resolve, 10)); }
    return messages.find(message => message.kind === kind)!;
  };
  socket.on('open', () => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: f.deviceId, connectorInstanceId: id(), connectorVersion: 'test', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false, supportsHostCapture: true }, unsettledExecutions: [] })));
  try {
    const welcome = await wait('welcome'); assert.equal(welcome.acceptsHostCaptures, true);
    const push = f.push(), send = () => socket.send(JSON.stringify({ schemaVersion: 'aimo/v1', kind: 'capture.push', connectionEpoch: welcome.connectionEpoch, commandId: id(), sentAt: now(), payload: push }));
    send(); assert.equal(((await wait('capture.deferred')).payload as { reason: string }).reason, 'no_destination');
    http.captures!.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'tab' });
    await wait('capture.resume'); send();
    const stored = (await wait('capture.stored')).payload as CaptureStored; assert.equal(stored.captureId, push.captureId); assert.equal(stored.areaId, f.area.areaId);
    assert.equal(f.service.store.all('execution').length, 0);
  } finally { socket.terminate(); http.server.closeAllConnections(); await new Promise<void>(resolve => http.server.close(() => resolve())); }
});

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
test('failed capture placement cleans all newly written artifact bytes', t => {
  const f = captureFixture(t);
  f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'one' });
  const before = readdirSync(join(f.service.store.directory, 'artifacts')).sort();
  t.mock.method(f.areas, 'receiveCapture', () => { throw Error('placement failed after bytes'); });
  const push = { ...f.push(), image: { sha256: bytesHash(png), size: png.length, pngBase64: png.toString('base64') } };
  for (let i = 0; i < 2; i++) {
    assert.throws(() => f.inbox.push(f.deviceId, push), /placement failed/);
    assert.deepEqual(readdirSync(join(f.service.store.directory, 'artifacts')).sort(), before);
  }
});

test('destination renewals and late acquisitions cannot displace the newer focused tab', t => {
  const f = captureFixture(t), base = { projectId: f.project.projectId, areaId: f.area.areaId };
  f.inbox.setDestination(f.actor, f.deviceId, { ...base, tabId: 'b', focusedAt: '2026-10-16T06:00:02.000Z' } as never);
  for (const renewal of [false, true]) {
    assert.throws(() => f.inbox.setDestination(f.actor, f.deviceId, { ...base, tabId: 'a', focusedAt: '2026-10-16T06:00:01.000Z', renewal } as never), error => error instanceof CloudError && error.error.code === 'capture_destination_stale');
    assert.equal(f.service.store.get<{ tabId: string }>('capture_destination', f.deviceId)?.tabId, 'b');
  }
});

test('full area rejects before artifact writes and a completed upload is reused after placement failure', async t => {
  const f = captureFixture(t); f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'one' });
  const area = f.areas.read(f.actor, f.area.areaId);
  area.placements = Array.from({ length: 2000 }, (_, i) => ({ placementId: 'p' + i, resourceRef: { kind: 'artifact', resourceId: 'a' + i, version: 1, pageId: 'page-1' }, position: { x: i * 10, y: 0 }, width: 10, height: 10, collapsed: false, locked: false }));
  f.service.store.put('canvas_task_area', area.areaId, area);
  const create = t.mock.method(f.service.artifacts, 'createManaged');
  assert.throws(() => f.inbox.push(f.deviceId, { ...f.push(), image: { size: png.length, sha256: bytesHash(png), pngBase64: png.toString('base64') } }), error => error instanceof CloudError && error.error.code === 'capture_area_full');
  assert.equal(create.mock.callCount(), 0);
  area.placements = []; f.service.store.put('canvas_task_area', area.areaId, area);
  const push = { ...f.push(), image: { size: png.length, sha256: bytesHash(png) } };
  const ticketReply = f.inbox.push(f.deviceId, push); assert.equal(ticketReply.kind, 'capture.upload_required');
  if (ticketReply.kind !== 'capture.upload_required') throw Error('ticket');
  const ticket = ticketReply.payload.uploadTicket;
  await f.service.artifacts.receive(ticket.uploadId, ticket.uploadToken, Readable.from([png]) as IncomingMessage);
  const receive = t.mock.method(f.areas, 'receiveCapture', () => { throw Error('placement fails after upload completion'); });
  assert.throws(() => f.inbox.push(f.deviceId, { ...push, image: { ...push.image, uploadId: ticket.uploadId } }), /placement fails/);
  receive.mock.restore();
  assert.equal(f.inbox.push(f.deviceId, push).kind, 'capture.stored');
  assert.equal(f.service.artifacts.list(f.project.projectId).filter(artifact => artifact.mediaType === 'image/png').length, 1);
});
