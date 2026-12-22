// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { Artifacts } from '../src/artifacts.js';
import { Auth, credentialHash } from '../src/auth.js';
import type { Actor } from '../src/auth.js';
import { Store } from '../src/store.js';

function quotaFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-artifact-quota-'));
  const store = new Store(directory, true);
  const auth = new Auth(store, [{ principalId: 'quota-test', accountName: 'quota-test', displayName: 'Quota test', credentialHash: credentialHash('test-only') }]);
  auth.grant('quota-test', 'project');
  const actor: Actor = { kind: 'user', principalId: 'quota-test', sessionId: 'test-session', csrfToken: 'test-csrf' };
  const artifacts = new Artifacts(store, auth, 'http://127.0.0.1', () => {}, 10, 10);
  const create = (size: number) => artifacts.create(actor, 'project', { name: 'bounded.bin', mediaType: 'application/octet-stream', kind: 'file', size, parentRefs: [] });
  const expire = (uploadId: string) => {
    const upload = store.require<any>('upload', uploadId);
    upload.ticket.expiresAt = new Date(0).toISOString(); store.put('upload', uploadId, upload);
  };
  return { directory, store, actor, artifacts, create, expire, close() { store.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('expired staged bytes and crash-orphaned artifact files retain their capacity charge and identity evidence', () => {
  const fixture = quotaFixture();
  try {
    const upload = fixture.create(6);
    const partial = join(fixture.directory, 'uploads', upload.uploadId + '.part');
    writeFileSync(partial, Buffer.alloc(6)); fixture.expire(upload.uploadId);
    assert.throws(() => fixture.create(5), /Artifact capacity/);
    assert.equal(readFileSync(partial).length, 6);
    assert.ok(fixture.store.get('upload', upload.uploadId));
    writeFileSync(join(fixture.directory, 'artifacts', 'orphan-after-rename'), Buffer.alloc(4));
    assert.throws(() => fixture.create(1), /Artifact capacity/);
  } finally { fixture.close(); }
});

test('an active reservation includes remaining bytes without double-counting already staged content', () => {
  const fixture = quotaFixture();
  try {
    const upload = fixture.create(8);
    writeFileSync(join(fixture.directory, 'uploads', upload.uploadId + '.part'), Buffer.alloc(5));
    assert.doesNotThrow(() => fixture.artifacts.capacity(2));
    assert.throws(() => fixture.artifacts.capacity(3), /Artifact capacity/);
  } finally { fixture.close(); }
});

test('a still-writing upload keeps its full reservation when its ticket expires during transfer', async () => {
  const fixture = quotaFixture();
  const input = new PassThrough();
  let receiving: Promise<unknown> | undefined;
  try {
    const upload = fixture.create(8);
    receiving = fixture.artifacts.receive(upload.uploadId, upload.uploadToken, input as IncomingMessage);
    fixture.expire(upload.uploadId);
    assert.throws(() => fixture.create(3), /Artifact capacity/);
    input.end(Buffer.alloc(8)); await receiving;
  } finally {
    input.destroy(); await receiving?.catch(() => {}); fixture.close();
  }
});
