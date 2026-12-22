// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DraftSha256, hashDraftBlob } from '../src/local-drafts/hash.js';
import { draftDependencyClosure, type LocalDraftRecord } from '../src/local-drafts/store.js';
import { boundedDraftQueue, reconcileDraftUpload } from '../src/local-drafts/transfer.js';
import { ApiClient, ApiFailure } from '../src/api.js';
import type { Artifact } from '@aimo/contracts/web';

const draft = (id: string, parents: LocalDraftRecord['parents'] = []): LocalDraftRecord => ({ schemaVersion: 1, principalId: 'owner', projectId: 'project', boardId: 'board', areaId: 'area', draftId: id, revision: 1, name: id + '.bin', mediaType: 'application/octet-stream', kind: 'file', size: 3, state: 'local', uploadIntentId: 'intent-' + id, position: { x: 0, y: 0 }, width: 340, height: 250, page: 1, rotation: 0, selected: false, parentRefs: [], parents, createdAt: '2026-10-06T00:00:00Z', updatedAt: '2026-10-06T00:00:00Z' });

test('incremental worker hash matches independent SHA-256 at padding and chunk boundaries', async () => {
  for (const size of [0, 1, 55, 56, 63, 64, 65, 127, 128, 1024 * 1024 + 17]) {
    const bytes = Uint8Array.from({ length: size }, (_value, index) => (index * 29 + 19) & 255);
    const expected = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const hash = new DraftSha256(); for (let offset = 0; offset < size; offset += 37) hash.update(bytes.subarray(offset, offset + 37));
    assert.equal(hash.digest(), expected, `size ${size}`);
    assert.equal(await hashDraftBlob(new Blob([bytes])), expected);
  }
});

test('near-limit hashing uses bounded chunks and cancellation never reports a digest', async () => {
  const chunk = new Uint8Array(1024 * 1024).fill(37), expected = createHash('sha256');
  for (let index = 0; index < 127; index++) expected.update(chunk);
  const original = new Blob(Array.from({ length: 127 }, () => chunk));
  assert.equal(await hashDraftBlob(original), 'sha256:' + expected.digest('hex'));
  const abort = new AbortController(); abort.abort(); await assert.rejects(hashDraftBlob(original, abort.signal), { name: 'AbortError' });
});

test('task dependency closure pins selected revisions, includes parent inputs, and excludes unrelated originals', () => {
  const parent = draft('parent'), child = draft('child', [{ draftId: 'parent', revision: 1 }]), unused = draft('unused');
  assert.deepEqual(draftDependencyClosure([parent, child, unused], [{ draftId: 'child', revision: 1 }]).map(value => value.draftId), ['parent', 'child']);
  assert.throws(() => draftDependencyClosure([{ ...parent, revision: 2 }, child], [{ draftId: 'child', revision: 1 }]), /版本已变化/);
  assert.throws(() => draftDependencyClosure([draft('a', [{ draftId: 'b', revision: 1 }]), draft('b', [{ draftId: 'a', revision: 1 }])], [{ draftId: 'a', revision: 1 }]), /循环依赖/);
});

test('queue bounds in-flight originals and a failed input stops pending admission preparation', async () => {
  let running = 0, peak = 0; const started: number[] = [];
  await assert.rejects(boundedDraftQueue([1, 2, 3, 4], async value => { started.push(value); running++; peak = Math.max(peak, running); await new Promise(resolve => setTimeout(resolve, value === 1 ? 5 : 10)); running--; if (value === 1) throw new Error('input rejected'); }, new AbortController().signal), /input rejected/);
  assert.equal(peak, 2); assert.deepEqual(started, [1, 2]);
});

test('lost create, transfer and completion responses reconcile the same upload identity before any retransmission', async () => {
  const record = { ...draft('reference'), contentHash: 'sha256:' + createHash('sha256').update('abc').digest('hex') };
  const artifact = { artifactId: 'artifact', version: 1, projectId: 'project', size: 3, contentHash: record.contentHash, availability: 'available' } as Artifact;
  const ticket = { uploadId: 'upload', maxBytes: 3, expiresAt: '2099-01-01T00:00:00Z', uploadUrl: '/api/v1/uploads/upload/content', uploadToken: 'test-token' };
  for (const phase of ['create', 'content', 'complete']) {
    const api = new ApiClient(); let state = 'absent', puts = 0, completed = 0, creates = 0, lost = false;
    api.request = async <T>(operation: string, options?: any): Promise<T> => {
      if (operation === 'getUploadIntent') { assert.deepEqual(options.params, { id: 'project', intentId: record.uploadIntentId }); if (state === 'absent') throw new ApiFailure(404, { code: 'not_found', category: 'validation', message: 'missing', retryPolicy: 'never', traceId: 'fixture' }); return { state, ticket, ...(state === 'received' ? { received: { size: 3, contentHash: record.contentHash } } : {}), ...(state === 'completed' ? { completed: { artifact, artifactRef: { artifactId: 'artifact', version: 1 } } } : {}) } as T; }
      if (operation === 'createUpload') { creates++; assert.equal(options.body.clientRequestId, record.uploadIntentId); assert.equal(options.body.expectedContentHash, record.contentHash); state = 'pending'; if (phase === 'create' && !lost) { lost = true; throw Error('lost create'); } return ticket as T; }
      if (operation === 'completeUpload') { completed++; state = 'completed'; if (phase === 'complete' && !lost) { lost = true; throw Error('lost complete'); } return { artifact } as T; }
      throw Error(operation);
    };
    api.uploadContent = async () => { puts++; state = 'received'; if (phase === 'content' && !lost) { lost = true; throw Error('lost content'); } };
    await assert.rejects(reconcileDraftUpload(api, record, new Blob(['abc']), [], new AbortController().signal, () => {}), /lost/);
    assert.equal((await reconcileDraftUpload(api, record, new Blob(['abc']), [], new AbortController().signal, () => {})).artifactId, 'artifact');
    assert.equal(puts, 1); assert.equal(creates, 1); assert.equal(completed, 1);
  }
});

test('content mismatch and stale authorization stop an upload before it becomes a task input', async () => {
  const api = new ApiClient(), record = { ...draft('reference'), contentHash: 'sha256:' + createHash('sha256').update('abc').digest('hex') };
  let writes = 0; api.uploadContent = async () => { writes++; };
  api.request = async <T>() => ({ state: 'completed', completed: { artifact: { artifactId: 'bad', version: 1, projectId: 'other-project', size: 3, contentHash: record.contentHash, availability: 'available' } } }) as T;
  await assert.rejects(reconcileDraftUpload(api, record, new Blob(['abc']), [], new AbortController().signal, () => {}), /校验不一致/);
  await assert.rejects(reconcileDraftUpload(api, record, new Blob(['abc']), [], new AbortController().signal, () => { throw Error('account switched'); }), /account switched/);
  assert.equal(writes, 0);
});
