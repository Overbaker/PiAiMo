// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { captureFixture } from './capture-support.js';
import { capturePng, pngChunk, pngData, pngEnd, pngHeader, pngSignature } from './capture-png-support.js';
import { bytesHash, CloudError } from '../src/store.js';

const png = capturePng();
const invalidImage = (error: unknown) => error instanceof CloudError && error.error.code === 'capture_image_invalid';
const snapshot = (f: ReturnType<typeof captureFixture>) => ['canvas_task_area', 'capture_admission', 'capture_identity', 'artifact'].map(bucket => f.service.store.all(bucket));

for (const role of ['viewer', 'unknown']) for (const reuse of [false, true]) {
  test(`paste rejects ${role} before area/admission access (${reuse ? 'reuse' : 'new'})`, t => {
    const f = captureFixture(t), request = { record: f.push().record, imagePngBase64: png.toString('base64') };
    if (reuse) f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request);
    f.service.store.put('membership', f.actor.principalId + ':' + f.project.projectId, { principalId: f.actor.principalId, projectId: f.project.projectId, role });
    const before = snapshot(f), read = t.mock.method(f.areas, 'read'), get = t.mock.method(f.service.store, 'get');
    assert.throws(() => f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request),
      error => error instanceof CloudError && error.status === 403 && error.error.code === 'project_write_forbidden');
    assert.equal(read.mock.callCount(), 0);
    assert.equal(get.mock.calls.filter(call => ['capture_admission', 'capture_identity'].includes(call.arguments[0])).length, 0);
    assert.deepEqual(snapshot(f), before);
  });
}

for (const role of ['owner', 'editor', undefined, 'configured']) {
  test(`paste preserves ${role ?? 'legacy membership'} write grants`, t => {
    const f = captureFixture(t);
    const key = f.actor.principalId + ':' + f.project.projectId;
    if (role === 'configured') {
      f.service.store.delete('membership', key);
      f.service.auth.accounts[0]!.projectIds = [f.project.projectId];
    } else f.service.store.put('membership', key, { principalId: f.actor.principalId, projectId: f.project.projectId, ...(role ? { role } : {}) });
    const request = { record: f.push().record, imagePngBase64: png.toString('base64') };
    const first = f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request);
    assert.deepEqual(f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, request).recordRef, first.recordRef);
  });
}

const corruptCrc = Buffer.from(png); corruptCrc[corruptCrc.length - 1] ^= 1;
const invalidPngs = [
  pngSignature,
  png.subarray(0, -1),
  png.subarray(0, -12),
  Buffer.concat([png, Buffer.from([0])]),
  Buffer.concat([pngSignature, pngData, pngHeader(), pngEnd]),
  Buffer.concat([pngSignature, pngHeader(), pngHeader(), pngData, pngEnd]),
  ...[[0, 1], [1, 0], [4097, 1], [1, 4097], [0xffffffff, 1]].map(([w, h]) => Buffer.concat([pngSignature, pngHeader(w, h), pngData, pngEnd])),
  Buffer.concat([pngSignature, pngHeader(), pngEnd]),
  Buffer.concat([pngSignature, pngHeader(), pngData, pngChunk('IEND', Buffer.from([0]))]),
  Buffer.concat([pngSignature, pngHeader(), Buffer.from('ffffffff49444154', 'hex'), pngEnd]),
  corruptCrc,
];

for (const path of ['paste', 'push']) {
  test(`${path} rejects structurally invalid PNGs before admissions or artifacts`, t => {
    const f = captureFixture(t);
    f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'tab' });
    const before = snapshot(f);
    for (const [index, bytes] of invalidPngs.entries()) {
      const push = f.push();
      assert.throws(() => path === 'paste'
        ? f.inbox.paste(f.actor, f.project.projectId, f.area.areaId, { record: push.record, imagePngBase64: bytes.toString('base64') })
        : f.inbox.push(f.deviceId, { ...push, image: { size: bytes.length, sha256: bytesHash(bytes), pngBase64: bytes.toString('base64') } }),
      invalidImage, `invalid PNG case ${index}`);
      assert.deepEqual(snapshot(f), before, `invalid PNG case ${index} changed state`);
    }
  });
}

test('uploaded captures reject invalid PNGs before artifact publication', async t => {
  const f = captureFixture(t);
  f.inbox.setDestination(f.actor, f.deviceId, { projectId: f.project.projectId, areaId: f.area.areaId, tabId: 'tab' });
  const push = { ...f.push(), image: { size: pngSignature.length, sha256: bytesHash(pngSignature) } };
  const reply = f.inbox.push(f.deviceId, push);
  assert.equal(reply.kind, 'capture.upload_required');
  if (reply.kind !== 'capture.upload_required') throw Error('ticket');
  const ticket = reply.payload.uploadTicket, before = snapshot(f);
  await f.service.artifacts.receive(ticket.uploadId, ticket.uploadToken, Readable.from([pngSignature]) as IncomingMessage);
  assert.throws(() => f.inbox.push(f.deviceId, { ...push, image: { ...push.image, uploadId: ticket.uploadId } }), invalidImage);
  assert.deepEqual(snapshot(f), before);
});
