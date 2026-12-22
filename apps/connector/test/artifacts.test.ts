// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { Artifact } from '@aimo/contracts/executor';
import { CloudArtifacts, contentHash } from '../src/artifacts.js';
import { ConnectorFailure } from '../src/errors.js';
import { confinedPath, privateDirectory, acquireOwnerLock } from '../src/security.js';
import { harness, submit } from './helpers.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
test('artifact download validates immutable metadata/hash/size, preserves format and confines local paths', async () => {
  const h = harness();
  try {
    const bytes = Buffer.from('a GH archive'); const input = await submit();
    const artifact: Artifact = { artifactId: 'input-one', version: 2, projectId: input.projectId, name: '../../not-a-local-path.gh', origin: 'uploaded', mediaType: 'application/octet-stream', kind: 'file', size: bytes.length, contentHash: contentHash(bytes), availability: 'available', previewRefs: [], parentRefs: [], uploadedBy: 'user-one', createdAt: new Date().toISOString() };
    let corrupted = false;
    const requests: { url: string; auth: string | null }[] = [];
    const fetcher: typeof fetch = async (url, options) => {
      requests.push({ url: String(url), auth: new Headers(options?.headers).get('Authorization') });
      if (String(url).includes('download-ticket')) return json({ artifactRef: { artifactId: 'input-one', version: 2 }, downloadUrl: '/api/v1/artifact-content/ticket-one', expiresAt: new Date(Date.now() + 60_000).toISOString(), size: bytes.length, contentHash: artifact.contentHash });
      if (String(url).includes('artifact-content')) return new Response(new Uint8Array(corrupted ? Buffer.from('bad') : bytes));
      return json(artifact);
    };
    const port = new CloudArtifacts('https://cloud.test', 'device-secret', join(h.directory, 'workspace'), h.journal, 1000, fetcher);
    const downloaded = await port.download({ artifactId: 'input-one', version: 2 }, input, randomUUID());
    assert.equal(downloaded.path.endsWith('.gh'), true); assert.equal(downloaded.path.includes('not-a-local-path'), false);
    assert.deepEqual(readFileSync(downloaded.path), bytes);
    assert.equal(requests[0]!.auth, 'Bearer device-secret'); assert.equal(requests.at(-1)!.auth, null);
    corrupted = true;
    await assert.rejects(port.download({ artifactId: 'input-one', version: 2 }, input, randomUUID()), /hash/);
    assert.throws(() => confinedPath(join(h.directory, 'workspace'), '..', 'escape'), /inside/);
    symlinkSync(h.directory, join(h.directory, 'workspace', 'escape-link'));
    assert.throws(() => confinedPath(join(h.directory, 'workspace'), 'escape-link'), /outside/);
  } finally { h.close(); }
});

test('output upload retries use the durable ticket, completion identity is immutable and token never goes to another origin', async () => {
  const h = harness();
  try {
    const input = await submit(); h.journal.reserve(input);
    const bytes = Buffer.from('{"count":1}');
    let createCount = 0; let putCount = 0; let loseComplete = true;
    const output = { key: 'json', name: 'result.json', mediaType: 'application/json', kind: 'json' as const, bytes };
    const ref = { artifactId: 'output-one', version: 1 };
    const artifact: Artifact = { ...ref, projectId: input.projectId, name: output.name, origin: 'generated', mediaType: output.mediaType, kind: output.kind, size: bytes.length, contentHash: contentHash(bytes), availability: 'available', previewRefs: [], parentRefs: [], sourceRunId: input.runId, sourceExecutionId: input.executionId, createdAt: new Date().toISOString() };
    const fetcher: typeof fetch = async (url, options) => {
      if (String(url).endsWith('/uploads')) { createCount++; return json({ uploadId: 'upload-one', maxBytes: bytes.length, expiresAt: new Date(Date.now() + 60_000).toISOString(), uploadUrl: '/api/v1/uploads/upload-one/content', uploadToken: 'upload-secret' }); }
      if (String(url).endsWith('/content')) { putCount++; assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer upload-secret'); return json({ uploadId: 'upload-one', receivedBytes: bytes.length }); }
      if (loseComplete) { loseComplete = false; throw new Error('lost completion response'); }
      return json({ artifactRef: ref, artifact });
    };
    const port = new CloudArtifacts('https://cloud.test', 'device-secret', join(h.directory, 'workspace'), h.journal, 1000, fetcher);
    await assert.rejects(port.upload(output, input), /lost completion/);
    assert.ok(h.journal.getUpload(input.executionId, 'json').ticket);
    assert.deepEqual(await port.upload(output, input), ref); assert.equal(createCount, 1);
    assert.deepEqual(await port.upload(output, input), ref); assert.equal(putCount, 2);
    const bad = new CloudArtifacts('https://cloud.test', 'device-secret', join(h.directory, 'workspace'), h.journal, 1000, async () => json({ uploadId: 'bad-upload', maxBytes: 1000, expiresAt: new Date(Date.now() + 60_000).toISOString(), uploadUrl: 'https://another.test/steal', uploadToken: 'secret' }));
    await assert.rejects(bad.upload({ ...output, key: 'bad' }, input), /paired cloud origin/);
  } finally { h.close(); }
});

test('owner-protected storage and owner lock exclude a second local Connector', () => {
  const h = harness();
  try {
    const root = privateDirectory(join(h.directory, 'owner'));
    if (process.platform !== 'win32') assert.equal(statSync(root).mode & 0o777, 0o700);
    const release = acquireOwnerLock(root);
    assert.throws(() => acquireOwnerLock(root), /already active/);
    release();
    acquireOwnerLock(root)();
  } finally { h.close(); }
});

test('explicit result files are read only from their own execution workspace', async () => {
  const h = harness();
  try {
    const workspace = privateDirectory(join(h.directory, 'workspace')); const runId = randomUUID();
    const executionDirectory = privateDirectory(join(workspace, runId));
    const output = join(executionDirectory, 'result.png'); writeFileSync(output, Buffer.from('test image'));
    const model = join(executionDirectory, 'result.gh'); writeFileSync(model, Buffer.from('test archive'));
    const port = new CloudArtifacts('https://cloud.test', 'credential', workspace, h.journal);
    const files = await port.outputFiles({ OutputPath: output, Saved: { OutputPath: model }, TargetInfo: { DocumentPath: '/arbitrary/private.3dm' } }, runId);
    assert.equal(files.length, 1); assert.equal(files[0]!.name, 'result.png'); assert.equal(files[0]!.kind, 'image');
    await assert.rejects(port.outputFiles({ OutputPath: join(h.directory, 'journal.sqlite') }, runId), /inside/);
  } finally { h.close(); }
});

test('a rejected output upload names the service trace so the failure can be crossed back to its cause', async () => {
  const h = harness();
  try {
    const input = await submit(); h.journal.reserve(input);
    const bytes = Buffer.from('preview bytes');
    const output = { key: 'preview', name: 'preview-0.png', mediaType: 'image/png', kind: 'image' as const, bytes, preview: true };
    // The 2026-09-14 shape: the ticket is granted, the content PUT is refused with an anonymised
    // 500, and completion then reports the content was never received.
    const fetcher: typeof fetch = async (url) => {
      if (String(url).endsWith('/uploads')) return json({ uploadId: 'upload-one', maxBytes: bytes.length, expiresAt: new Date(Date.now() + 60_000).toISOString(), uploadUrl: '/api/v1/uploads/upload-one/content', uploadToken: 'upload-secret' });
      if (String(url).endsWith('/content')) return json({ code: 'internal_error', category: 'storage', message: 'Service could not complete the request.', retryPolicy: 'never', traceId: 'a1b2c3d4-0000-4000-8000-000000000001' }, 500);
      return json({ code: 'upload_incomplete', category: 'conflict', message: 'Content has not been fully received.', retryPolicy: 'never', traceId: 'a1b2c3d4-0000-4000-8000-000000000002' }, 409);
    };
    const port = new CloudArtifacts('https://cloud.test', 'device-secret', join(h.directory, 'workspace'), h.journal, 1000, fetcher);
    const failure = await port.upload(output, input).then(() => undefined, (error: unknown) => error as ConnectorFailure);
    assert.ok(failure instanceof ConnectorFailure);
    assert.equal(failure.code, 'artifact_upload_failed');
    assert.match(failure.message, /HTTP 500/);
    assert.match(failure.message, /service trace a1b2c3d4-0000-4000-8000-000000000001/);
    assert.equal(failure.serviceTraceId, 'a1b2c3d4-0000-4000-8000-000000000001');
    assert.ok(!failure.message.includes('upload-secret'), 'the ticket secret never reaches a diagnostic');
  } finally { h.close(); }
});

test('an upload rejected without a readable body still reports its status and omits a trace it does not have', async () => {
  const h = harness();
  try {
    const input = await submit(); h.journal.reserve(input);
    const bytes = Buffer.from('preview bytes');
    const output = { key: 'preview', name: 'preview-0.png', mediaType: 'image/png', kind: 'image' as const, bytes, preview: true };
    const fetcher: typeof fetch = async (url) => {
      if (String(url).endsWith('/uploads')) return json({ uploadId: 'upload-one', maxBytes: bytes.length, expiresAt: new Date(Date.now() + 60_000).toISOString(), uploadUrl: '/api/v1/uploads/upload-one/content', uploadToken: 'upload-secret' });
      if (String(url).endsWith('/content')) return new Response('<html>gateway error</html>', { status: 502, headers: { 'Content-Type': 'text/html' } });
      return json({ code: 'upload_incomplete', category: 'conflict', message: 'Content has not been fully received.', retryPolicy: 'never', traceId: 'a1b2c3d4-0000-4000-8000-000000000003' }, 409);
    };
    const port = new CloudArtifacts('https://cloud.test', 'device-secret', join(h.directory, 'workspace'), h.journal, 1000, fetcher);
    const failure = await port.upload(output, input).then(() => undefined, (error: unknown) => error as ConnectorFailure);
    assert.ok(failure instanceof ConnectorFailure);
    assert.match(failure.message, /HTTP 502/);
    assert.ok(!failure.message.includes('service trace'), 'no trace is invented when the body carries none');
    assert.ok(!failure.message.includes('gateway error'), 'arbitrary server text stays out of diagnostics');
    assert.equal(failure.serviceTraceId, undefined);
  } finally { h.close(); }
});
