// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 5.2 / H6: the upload request → transfer → complete lifecycle and authorized download over the
// real HTTP service. Covers expiry and renewal, authorization, limits, corruption and the
// "not available before verified completion" rule, including a crash between rename and commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertContract } from '@aimo/contracts';
import type { Artifact, Message } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { credentialHash } from '../src/auth.js';
import { projectTranscript } from '../src/pi.js';
import type { PiFactory, PiSession } from '../src/pi.js';
import { bytesHash } from '../src/store.js';

class IdlePi implements PiFactory {
  history(path: string): Message[] { return projectTranscript(path); }
  async open(): Promise<PiSession> { return { prompt: async () => undefined, abort: async () => undefined, dispose() {} }; }
}
type Auth = { cookie: string; csrf: string };
async function setup(limits: { maxFileBytes?: number; maxStorageBytes?: number } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-upload-lifecycle-'));
  const accounts = ['alice', 'bob'].map(name => ({ principalId: name, accountName: name, displayName: name, credentialHash: credentialHash(name + '-password') }));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts, piFactory: new IdlePi(), ...limits });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); await http.listen(0);
  const address = http.server.address(); if (!address || typeof address === 'string') throw new Error('No address');
  const base = 'http://127.0.0.1:' + address.port;
  const login = async (name: string): Promise<Auth> => {
    const response = await fetch(base + '/api/v1/auth/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountName: name, credential: name + '-password' }) });
    assert.equal(response.status, 200); return { cookie: response.headers.get('set-cookie')!.split(';')[0]!, csrf: ((await response.json()) as { csrfToken: string }).csrfToken };
  };
  const call = async (path: string, method = 'GET', body?: unknown, auth?: Auth) => {
    const response = await fetch(base + path, { method, headers: { ...(auth ? { Cookie: auth.cookie, 'X-CSRF-Token': auth.csrf } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: response.status === 204 ? undefined : await response.json() as any };
  };
  const alice = await login('alice'); const bob = await login('bob');
  const project = (await call('/api/v1/projects', 'POST', { name: 'Uploads' }, alice)).body as { projectId: string };
  const request = (bytes: Buffer, extra: Record<string, unknown> = {}) => call('/api/v1/projects/' + project.projectId + '/uploads', 'POST', { name: 'input.txt', mediaType: 'text/plain', size: bytes.length, purpose: 'reference', kind: 'file', parentRefs: [], ...extra }, alice);
  const put = (ticket: { uploadUrl: string; uploadToken: string }, bytes: Buffer) => fetch(new URL(ticket.uploadUrl, base), { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken }, body: bytes });
  const complete = (uploadId: string, bytes: Buffer, auth: Auth = alice, hash = bytesHash(bytes)) => call('/api/v1/uploads/' + uploadId + '/complete', 'POST', { size: bytes.length, contentHash: hash }, auth);
  const listed = async () => ((await call('/api/v1/projects/' + project.projectId + '/artifacts', 'GET', undefined, alice)).body as { artifacts: Artifact[] }).artifacts;
  /** Moves a persisted ticket's expiry into the past, as time passing would. */
  const expire = (bucket: 'upload' | 'download', key: string) => {
    const record = service.store.require<Record<string, any>>(bucket, key);
    if (bucket === 'upload') record.ticket.expiresAt = new Date(Date.now() - 1000).toISOString(); else record.expiresAt = new Date(Date.now() - 1000).toISOString();
    service.store.put(bucket, key, record);
  };
  return { service, directory, base, call, alice, bob, project, request, put, complete, listed, expire, close: async () => { await http.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('H6-upload-commit: transferred bytes are not available before verified completion; completion is immutable and idempotent', async () => {
  const app = await setup();
  try {
    const bytes = Buffer.from('reference bytes 参考');
    const ticket = (await app.request(bytes)).body;
    assert.equal((await app.call('/api/v1/artifacts/' + ticket.uploadId + '?version=1', 'GET', undefined, app.alice)).status, 404);
    const received = await app.put(ticket, bytes); assert.equal(received.status, 200);
    assert.deepEqual(await received.json(), { uploadId: ticket.uploadId, receivedBytes: bytes.length });
    assert.equal((await app.listed()).length, 0, 'Received bytes are not an available artifact.');
    assert.equal((await app.call('/api/v1/artifacts/' + ticket.uploadId + '/download-ticket', 'POST', { version: 1, purpose: 'download' }, app.alice)).status, 404);
    const done = await app.complete(ticket.uploadId, bytes); assert.equal(done.status, 200);
    assertContract('UploadCompleteResponse', done.body); assert.equal(done.body.artifact.availability, 'available');
    assert.deepEqual((await app.listed()).map(artifact => artifact.artifactId), [ticket.uploadId]);
    assert.deepEqual((await app.complete(ticket.uploadId, bytes)).body, done.body, 'A repeated identical completion returns the original commit.');
    assert.equal((await app.complete(ticket.uploadId, Buffer.from('other bytes of other length'))).status, 409);
    assert.equal((await app.put(ticket, Buffer.from('replacement'))).status, 409, 'Completed content is immutable.');
  } finally { await app.close(); }
});

test('H6-expired-ticket: expired upload and download tickets refuse transfer; a fresh ticket resumes on the same immutable identity', async () => {
  const app = await setup();
  try {
    const bytes = Buffer.from('bytes behind an expiring ticket');
    const stale = (await app.request(bytes)).body; app.expire('upload', stale.uploadId);
    const refused = await app.put(stale, bytes); assert.equal(refused.status, 401); assert.equal(((await refused.json()) as { code: string }).code, 'upload_ticket_expired');
    const late = (await app.request(bytes)).body; assert.equal((await app.put(late, bytes)).status, 200); app.expire('upload', late.uploadId);
    const expired = await app.complete(late.uploadId, bytes); assert.equal(expired.status, 410); assert.equal(expired.body.code, 'upload_expired');
    assert.equal((await app.listed()).length, 0, 'Expired uploads never become available.');
    const renewed = (await app.request(bytes)).body; assert.notEqual(renewed.uploadId, late.uploadId);
    assert.equal((await app.put(renewed, bytes)).status, 200);
    const ref = (await app.complete(renewed.uploadId, bytes)).body.artifactRef;
    const first = (await app.call('/api/v1/artifacts/' + ref.artifactId + '/download-ticket', 'POST', { version: 1, purpose: 'download' }, app.alice)).body;
    app.expire('download', first.downloadUrl.split('/').pop());
    const gone = await fetch(new URL(first.downloadUrl, app.base)); assert.equal(gone.status, 401); assert.equal(((await gone.json()) as { code: string }).code, 'download_ticket_expired');
    const again = (await app.call('/api/v1/artifacts/' + ref.artifactId + '/download-ticket', 'POST', { version: 1, purpose: 'download' }, app.alice)).body;
    assert.notEqual(again.downloadUrl, first.downloadUrl);
    assert.deepEqual([again.artifactRef, again.contentHash, again.size], [first.artifactRef, first.contentHash, first.size], 'Renewal never changes the artifact identity.');
    assert.deepEqual(Buffer.from(await (await fetch(new URL(again.downloadUrl, app.base))).arrayBuffer()), bytes);
  } finally { await app.close(); }
});

test('H6 unauthorized actors cannot request, complete, read or download another project upload', async () => {
  const app = await setup();
  try {
    const bytes = Buffer.from('private project bytes');
    assert.equal((await app.call('/api/v1/projects/' + app.project.projectId + '/uploads', 'POST', { name: 'x.txt', mediaType: 'text/plain', size: 1, purpose: 'reference', kind: 'file', parentRefs: [] }, app.bob)).status, 403);
    const ticket = (await app.request(bytes)).body;
    assert.equal((await app.put({ ...ticket, uploadToken: 'not-the-ticket' }, bytes)).status, 401);
    assert.equal((await app.put(ticket, bytes)).status, 200);
    assert.equal((await app.complete(ticket.uploadId, bytes, app.bob)).status, 403);
    const ref = (await app.complete(ticket.uploadId, bytes)).body.artifactRef;
    assert.equal((await app.call('/api/v1/artifacts/' + ref.artifactId + '?version=1', 'GET', undefined, app.bob)).status, 403);
    assert.equal((await app.call('/api/v1/artifacts/' + ref.artifactId + '/download-ticket', 'POST', { version: 1, purpose: 'download' }, app.bob)).status, 403);
    assert.equal((await app.call('/api/v1/artifacts/' + ref.artifactId + '/download-ticket', 'POST', { version: 1, purpose: 'download' })).status, 401);
    assert.equal((await fetch(app.base + '/api/v1/artifact-content/forged-ticket')).status, 401);
  } finally { await app.close(); }
});

test('H6 over-limit and corrupt content are rejected and never become available', async () => {
  const app = await setup({ maxFileBytes: 64 });
  try {
    assert.equal((await app.request(Buffer.alloc(65))).status, 413, 'Declared size above the file limit is refused before transfer.');
    const small = Buffer.from('eight by');
    const ticket = (await app.request(small)).body;
    const oversized = await app.put(ticket, Buffer.alloc(32, 1)); assert.equal(oversized.status, 413);
    assert.equal(((await oversized.json()) as { code: string }).code, 'artifact_too_large');
    assert.equal((await app.complete(ticket.uploadId, small)).status, 409, 'Rejected transfer left no completable content.');
    assert.equal((await app.put(ticket, small)).status, 200);
    const wrongHash = await app.complete(ticket.uploadId, small, app.alice, 'sha256:' + 'f'.repeat(64)); assert.equal(wrongHash.status, 422); assert.equal(wrongHash.body.code, 'content_hash_mismatch');
    const corrupt = (await app.request(small)).body;
    assert.equal((await app.put(corrupt, Buffer.from('8 bytes!'))).status, 200);
    assert.equal((await app.complete(corrupt.uploadId, small)).status, 422, 'Same size, different bytes: the streamed hash decides.');
    assert.equal((await app.listed()).length, 0);
    const ref = (await app.complete(ticket.uploadId, small)).body.artifactRef;
    unlinkSync(join(app.directory, 'artifacts', ref.artifactId + '-1'));
    const missing = await app.call('/api/v1/artifacts/' + ref.artifactId + '?version=1', 'GET', undefined, app.alice);
    assert.equal(missing.status, 503); assert.equal(missing.body.code, 'artifact_missing');
    assert.equal((await app.call('/api/v1/artifacts/' + ref.artifactId + '/download-ticket', 'POST', { version: 1, purpose: 'download' }, app.alice)).status, 503);
  } finally { await app.close(); }
});

test('H6 a crash after the durable rename but before the metadata commit completes on retry without re-upload', async () => {
  const app = await setup();
  try {
    const bytes = Buffer.from('bytes renamed before the commit was lost');
    const ticket = (await app.request(bytes)).body; assert.equal((await app.put(ticket, bytes)).status, 200);
    const staged = join(app.directory, 'uploads', ticket.uploadId + '.part'); const durable = join(app.directory, 'artifacts', ticket.uploadId + '-1');
    renameSync(staged, durable); // The rename survived; the SQLite transaction did not happen.
    assert.equal((await app.listed()).length, 0);
    const done = await app.complete(ticket.uploadId, bytes); assert.equal(done.status, 200);
    assert.equal(existsSync(staged), false);
    const download = (await app.call('/api/v1/artifacts/' + ticket.uploadId + '/download-ticket', 'POST', { version: 1, purpose: 'download' }, app.alice)).body;
    assert.deepEqual(Buffer.from(await (await fetch(new URL(download.downloadUrl, app.base))).arrayBuffer()), bytes);
    // A differing file at the durable location is never adopted.
    const other = (await app.request(bytes)).body; assert.equal((await app.put(other, bytes)).status, 200);
    unlinkSync(join(app.directory, 'uploads', other.uploadId + '.part')); writeFileSync(join(app.directory, 'artifacts', other.uploadId + '-1'), 'short');
    assert.equal((await app.complete(other.uploadId, bytes)).status, 422);
  } finally { await app.close(); }
});

test('H6-unknown-preview: an unknown media type is stored as a generic file card with no invented preview', async () => {
  const app = await setup();
  try {
    const bytes = Buffer.from([0, 1, 2, 3, 250]);
    const ticket = (await app.request(bytes, { name: 'measurements.xyz', mediaType: 'application/x-unknown-format' })).body;
    assert.equal((await app.put(ticket, bytes)).status, 200);
    const done = (await app.complete(ticket.uploadId, bytes)).body;
    assert.equal(done.artifact.kind, 'file'); assert.deepEqual(done.artifact.previewRefs, []);
    const [listed] = await app.listed(); assert.equal(listed!.presentation, 'reference'); assert.equal(listed!.mediaType, 'application/x-unknown-format');
    const download = (await app.call('/api/v1/artifacts/' + ticket.uploadId + '/download-ticket', 'POST', { version: 1, purpose: 'download' }, app.alice)).body;
    const response = await fetch(new URL(download.downloadUrl, app.base));
    assert.equal(response.headers.get('content-type'), 'application/octet-stream'); assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  } finally { await app.close(); }
});
