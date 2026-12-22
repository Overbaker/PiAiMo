// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import type { Artifact, UploadRequest, UploadTicket } from '@aimo/contracts';
import { Artifacts } from '../src/artifacts.js';
import { Auth, credentialHash, type Actor } from '../src/auth.js';
import { bytesHash, CloudError, Store } from '../src/store.js';

const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const bytes = Buffer.from('immutable document bytes');
const request = (intent = 'draft.one'): UploadRequest => ({ clientRequestId: intent, expectedContentHash: bytesHash(bytes), name: 'reference.pdf', mediaType: 'application/pdf', kind: 'pdf', purpose: 'reference', size: bytes.length, parentRefs: [] });
function fixture(t: TestContext, storageBytes = 1024 * 1024) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-upload-intent-'));
  const accounts = ['owner', 'other'].map(principalId => ({ principalId, accountName: principalId, displayName: principalId, credentialHash: credentialHash('fixture') }));
  let store = new Store(directory, true), auth = new Auth(store, accounts), available = 0;
  let artifacts = new Artifacts(store, auth, 'http://localhost', () => { available++; }, 1024 * 1024, storageBytes);
  for (const principal of accounts) auth.grant(principal.principalId, 'project');
  auth.grant('owner', 'project.other');
  const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session.one', csrfToken: 'csrf' };
  const other: Actor = { kind: 'user', principalId: 'other', sessionId: 'session.two', csrfToken: 'csrf' };
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return {
    get store() { return store; }, get artifacts() { return artifacts; }, get available() { return available; }, directory, actor, other,
    receive(ticket: UploadTicket, content = bytes) { return artifacts.receive(ticket.uploadId, ticket.uploadToken, Readable.from([content]) as IncomingMessage); },
    expire(ticket: UploadTicket) { const upload = store.require<any>('upload', ticket.uploadId); upload.ticket.expiresAt = new Date(0).toISOString(); store.put('upload', ticket.uploadId, upload); },
    reopen() { store.close(); store = new Store(directory); auth = new Auth(store, accounts); artifacts = new Artifacts(store, auth, 'http://localhost', () => { available++; }, 1024 * 1024, storageBytes); },
  };
}

test('lost create responses and reordered JSON keys reconcile one principal/project intent', t => {
  const f = fixture(t), upload = request(), first = f.artifacts.create(f.actor, 'project', upload);
  const reordered = Object.fromEntries(Object.entries(upload).reverse()) as unknown as UploadRequest;
  assert.deepEqual(f.artifacts.create(f.actor, 'project', reordered), first);
  assert.deepEqual(f.artifacts.intent(f.actor, 'project', upload.clientRequestId!), { state: 'pending', ticket: first });
  f.reopen();
  assert.deepEqual(f.artifacts.create({ ...f.actor, sessionId: 'new.session' }, 'project', upload), first);
  assert.equal(f.store.all('upload').length, 1);
  assert.equal(f.store.all('upload_intent').length, 1);
});

test('legacy clients retain unique tickets and completion behavior without optional intent fields', async t => {
  const f = fixture(t), { clientRequestId: _intent, expectedContentHash: _hash, ...legacy } = request();
  const first = f.artifacts.create(f.actor, 'project', legacy), second = f.artifacts.create(f.actor, 'project', legacy);
  assert.notEqual(first.uploadId, second.uploadId);
  assert.equal(f.store.all('upload_intent').length, 0);
  await f.receive(first);
  const completion = { size: bytes.length, contentHash: bytesHash(bytes) };
  const result = f.artifacts.complete(f.actor, first.uploadId, completion);
  assert.deepEqual(f.artifacts.complete(f.actor, first.uploadId, completion), result);
  assert.equal(f.available, 1);
});

test('recovery never discloses another principal or project intent and actor kinds cannot collide', async t => {
  const f = fixture(t), first = f.artifacts.create(f.actor, 'project', request());
  assert.throws(() => f.artifacts.intent(f.other, 'project', 'draft.one'), denied('not_found'));
  assert.throws(() => f.artifacts.intent(f.actor, 'project.other', 'draft.one'), denied('not_found'));
  await f.receive(first);
  const completion = { size: bytes.length, contentHash: bytesHash(bytes) };
  assert.throws(() => f.artifacts.complete(f.other, first.uploadId, completion), denied('upload_forbidden'));
  assert.throws(() => f.artifacts.complete({ kind: 'device', deviceId: 'owner' }, first.uploadId, completion), denied('upload_forbidden'));
  const independent = f.artifacts.create(f.other, 'project', request());
  assert.notEqual(independent.uploadId, first.uploadId);
});

test('intent reuse rejects different bytes and metadata before or after completion', async t => {
  const f = fixture(t), upload = request(), first = f.artifacts.create(f.actor, 'project', upload);
  for (const change of [{ name: 'changed.pdf' }, { size: upload.size + 1 }, { expectedContentHash: bytesHash(Buffer.from('other')) }, { mediaType: 'application/octet-stream' }, { purpose: 'execution_input' as const }]) {
    assert.throws(() => f.artifacts.create(f.actor, 'project', { ...upload, ...change }), denied('upload_intent_conflict'));
  }
  await f.receive(first);
  f.artifacts.complete(f.actor, first.uploadId, { size: bytes.length, contentHash: bytesHash(bytes) });
  assert.throws(() => f.artifacts.create(f.actor, 'project', { ...upload, name: 'changed.pdf' }), denied('upload_intent_conflict'));
  assert.equal(f.store.all('upload').length, 1);
});

test('expired tickets renew in place without double charging already staged bytes', async t => {
  const f = fixture(t, bytes.length), upload = request(), first = f.artifacts.create(f.actor, 'project', upload);
  await f.receive(first); f.expire(first);
  assert.throws(() => f.artifacts.complete(f.actor, first.uploadId, { size: bytes.length, contentHash: bytesHash(bytes) }), denied('upload_expired'));
  const renewed = f.artifacts.create(f.actor, 'project', upload);
  assert.equal(renewed.uploadId, first.uploadId);
  assert.notEqual(renewed.uploadToken, first.uploadToken);
  assert.ok(Date.parse(renewed.expiresAt) > Date.now());
  await assert.rejects(() => f.artifacts.receive(first.uploadId, first.uploadToken, Readable.from([bytes]) as IncomingMessage), denied('upload_ticket_expired'));
  assert.equal(f.artifacts.intent(f.actor, 'project', 'draft.one').state, 'received');
  const done = f.artifacts.complete(f.actor, renewed.uploadId, { size: bytes.length, contentHash: bytesHash(bytes) });
  assert.equal(done.artifactRef.artifactId, first.uploadId);
  assert.equal(f.store.all<Artifact>('artifact').length, 1);
});

test('expected content identity rejects incorrect streams before any artifact is available', async t => {
  const f = fixture(t), first = f.artifacts.create(f.actor, 'project', request());
  await assert.rejects(() => f.receive(first, Buffer.alloc(bytes.length)), denied('content_hash_mismatch'));
  assert.equal(f.artifacts.intent(f.actor, 'project', 'draft.one').state, 'pending');
  assert.equal(existsSync(join(f.directory, 'uploads', first.uploadId + '.part')), false);
  assert.throws(() => f.artifacts.complete(f.actor, first.uploadId, { size: bytes.length, contentHash: bytesHash(bytes) }), denied('upload_incomplete'));
  assert.equal(f.store.all('artifact').length, 0); assert.equal(f.available, 0);
  await f.receive(first);
  assert.throws(() => f.artifacts.complete(f.actor, first.uploadId, { size: bytes.length, contentHash: bytesHash(Buffer.alloc(bytes.length)) }), denied('content_hash_mismatch'));
  assert.equal(f.store.all('artifact').length, 0);
  f.artifacts.complete(f.actor, first.uploadId, { size: bytes.length, contentHash: bytesHash(bytes) });
  assert.equal(f.available, 1);
});

test('lost completion responses remain recoverable after restart with one immutable artifact', async t => {
  const f = fixture(t), first = f.artifacts.create(f.actor, 'project', request()); await f.receive(first);
  const completion = { size: bytes.length, contentHash: bytesHash(bytes) };
  const original = f.artifacts.complete(f.actor, first.uploadId, completion);
  f.expire(first); f.reopen();
  const status = f.artifacts.intent(f.actor, 'project', 'draft.one');
  assert.equal(status.state, 'completed'); assert.deepEqual(status.completed, original);
  assert.deepEqual(f.artifacts.complete(f.actor, first.uploadId, completion), original);
  assert.equal(f.artifacts.create(f.actor, 'project', request()).uploadId, first.uploadId);
  assert.throws(() => f.artifacts.complete(f.actor, first.uploadId, { ...completion, size: bytes.length + 1 }), denied('upload_conflict'));
  assert.deepEqual(readFileSync(f.artifacts.path(original.artifactRef)), bytes);
  assert.equal(f.store.all('artifact').length, 1); assert.equal(f.available, 1);
});

test('rename before a failed metadata transaction recovers the same bytes and identity after restart', async t => {
  const f = fixture(t), first = f.artifacts.create(f.actor, 'project', request()); await f.receive(first);
  const completion = { size: bytes.length, contentHash: bytesHash(bytes) }, put = f.store.put.bind(f.store);
  f.store.put = (bucket, key, value) => { if (bucket === 'artifact') throw new Error('fault after fsync rename'); put(bucket, key, value); };
  try { assert.throws(() => f.artifacts.complete(f.actor, first.uploadId, completion), /fault after fsync rename/); }
  finally { f.store.put = put; }
  assert.equal(f.store.all('artifact').length, 0);
  assert.equal(existsSync(f.artifacts.path({ artifactId: first.uploadId, version: 1 })), true);
  f.expire(first); f.reopen();
  assert.equal(f.artifacts.intent(f.actor, 'project', 'draft.one').state, 'received');
  const renewed = f.artifacts.create(f.actor, 'project', request());
  const recovered = f.artifacts.complete(f.actor, renewed.uploadId, completion);
  assert.equal(recovered.artifactRef.artifactId, first.uploadId);
  assert.deepEqual(readFileSync(f.artifacts.path(recovered.artifactRef)), bytes);
  assert.equal(f.store.all('artifact').length, 1); assert.equal(f.available, 1);
});

test('failed intent journal commit rolls back the upload record as one transaction', t => {
  const f = fixture(t), put = f.store.put.bind(f.store);
  f.store.put = (bucket, key, value) => { if (bucket === 'upload_intent') throw new Error('fault before intent commit'); put(bucket, key, value); };
  try { assert.throws(() => f.artifacts.create(f.actor, 'project', request()), /fault before intent commit/); }
  finally { f.store.put = put; }
  assert.equal(f.store.all('upload').length, 0); assert.equal(f.store.all('upload_intent').length, 0);
  assert.doesNotThrow(() => f.artifacts.create(f.actor, 'project', request()));
});
