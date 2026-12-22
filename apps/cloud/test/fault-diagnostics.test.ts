// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { credentialHash } from '../src/auth.js';
import { FaultLog, type FaultRecord } from '../src/diagnostics.js';
import { bytesHash } from '../src/store.js';

async function setup(withStack = false) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-fault-test-'));
  const accounts = [{ principalId: 'alice', accountName: 'alice', displayName: 'Alice', credentialHash: credentialHash('alice-password') }];
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts });
  const lines: string[] = [];
  const faultLog = new FaultLog(line => { lines.push(line); }, withStack);
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000', faultLog });
  await http.listen(0);
  const address = http.server.address(); if (!address || typeof address === 'string') throw new Error('No address');
  const base = 'http://127.0.0.1:' + address.port;
  const response = await fetch(base + '/api/v1/auth/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountName: 'alice', credential: 'alice-password' }) });
  const session = await response.json() as { csrfToken: string };
  const auth = { cookie: response.headers.get('set-cookie')!.split(';')[0]!, csrf: session.csrfToken };
  const call = async (path: string, method = 'GET', body?: unknown) => {
    const result = await fetch(base + path, { method, headers: { Cookie: auth.cookie, 'X-CSRF-Token': auth.csrf, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: result.status, body: await result.json() as any };
  };
  const project = (await call('/api/v1/projects', 'POST', { name: 'Design' })).body;
  const records = (): FaultRecord[] => lines.map(line => JSON.parse(line) as FaultRecord);
  return { service, http, base, call, auth, project, lines, records, close: async () => { await http.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('D1 an unpublished upload fault is attributable by the traceId the caller receives', async () => {
  const app = await setup();
  try {
    const bytes = Buffer.from('preview bytes that must never appear in a log');
    // `purpose: 'preview'` would demand a real run and execution; the fault path under test is
    // the same content receipt either way, so this keeps the fixture to the subject.
    const ticket = (await app.call('/api/v1/projects/' + app.project.projectId + '/uploads', 'POST', { name: 'preview-0.png', mediaType: 'image/png', size: bytes.length, purpose: 'reference', kind: 'image', parentRefs: [] })).body;
    // The 2026-09-14 incident shape: the ticket is created, then content receipt fails with an
    // error the protocol does not publish.
    (app.service.artifacts as unknown as { receive: () => Promise<never> }).receive = async () => { throw new Error('ENOSPC: simulated storage failure'); };

    const response = await fetch(app.base + ticket.uploadUrl, { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken, 'Content-Type': 'application/octet-stream' }, body: bytes });
    assert.equal(response.status, 500);
    // The body is the bare ApiError; the trace is the only handle back to the cause.
    const failure = await response.json() as { code: string; traceId: string; message: string };
    assert.equal(failure.code, 'internal_error');
    assert.ok(failure.traceId);
    assert.ok(!failure.message.includes('ENOSPC'), 'the public message stays generic');

    assert.equal(app.records().length, 1);
    const record = app.records()[0]!;
    assert.equal(record.traceId, failure.traceId, 'log and response must share one traceId');
    assert.equal(record.event, 'internal_fault');
    assert.equal(record.operationId, 'putUpload');
    assert.equal(record.resourceId, ticket.uploadId);
    assert.equal(record.actorKind, 'uploadTicket');
    assert.equal(record.faultClass, 'Error');
    assert.match(record.message, /ENOSPC/);
    assert.equal(record.stack, undefined, 'stacks stay off unless AIMO_LOG_STACK=1');

    const line = app.lines[0]!;
    assert.ok(!line.includes(ticket.uploadToken), 'upload ticket secret must not be logged');
    assert.ok(!line.includes('preview bytes'), 'uploaded content must not be logged');
    assert.ok(!line.includes(app.auth.cookie), 'session cookie must not be logged');
    assert.ok(!line.includes(app.auth.csrf), 'CSRF token must not be logged');
  } finally { await app.close(); }
});

test('D1 published protocol failures produce no fault record', async () => {
  const app = await setup();
  try {
    // artifact_forbidden: the exact 4xx the 2026-09-14 continuation hit. It is an answer, not an incident.
    assert.equal((await app.call('/api/v1/artifacts/' + '0'.repeat(8) + '-0000-4000-8000-' + '0'.repeat(12) + '?version=1')).status, 404);
    assert.equal((await app.call('/api/v1/projects/' + app.project.projectId + '/uploads', 'POST', { name: 'a/b.txt', mediaType: 'text/plain', size: 1, purpose: 'reference', kind: 'file', parentRefs: [] })).status, 400);
    assert.equal((await fetch(app.base + '/api/v1/projects')).status, 401);
    assert.deepEqual(app.records(), []);
  } finally { await app.close(); }
});

test('D1 a malformed request stays a 400 and is not recorded as an internal fault', async () => {
  const app = await setup();
  try {
    const malformed = await fetch(app.base + '/api/v1/projects', { method: 'POST', headers: { Cookie: app.auth.cookie, 'X-CSRF-Token': app.auth.csrf, 'Content-Type': 'application/json' }, body: '{"name":"A","name":"B"}' });
    assert.equal(malformed.status, 400);
    assert.deepEqual(app.records(), [], 'a contract violation is a published 400, not an unattributable fault');
  } finally { await app.close(); }
});

test('D1 stacks are recorded only when explicitly enabled, and a broken sink never replaces the fault', async () => {
  const app = await setup(true);
  try {
    const bytes = Buffer.from('x');
    const ticket = (await app.call('/api/v1/projects/' + app.project.projectId + '/uploads', 'POST', { name: 'n.txt', mediaType: 'text/plain', size: bytes.length, purpose: 'reference', kind: 'file', parentRefs: [] })).body;
    (app.service.artifacts as unknown as { receive: () => Promise<never> }).receive = async () => { throw new Error('boom'); };
    const response = await fetch(app.base + ticket.uploadUrl, { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken }, body: bytes });
    assert.equal(response.status, 500);
    assert.match(app.records()[0]!.stack ?? '', /Error: boom/);
  } finally { await app.close(); }

  const failing = new FaultLog(() => { throw new Error('sink is down'); });
  const record = failing.record(new Error('original'), 'trace-1', { operationId: 'putUpload' });
  assert.equal(record.message, 'original', 'a failing sink must not mask the original fault');
});

test('D1 a healthy upload is unaffected and leaves no fault record', async () => {
  const app = await setup();
  try {
    const bytes = Buffer.from('real artifact bytes');
    const ticket = (await app.call('/api/v1/projects/' + app.project.projectId + '/uploads', 'POST', { name: 'notes.txt', mediaType: 'text/plain', size: bytes.length, purpose: 'reference', kind: 'file', parentRefs: [] })).body;
    assert.equal((await fetch(app.base + ticket.uploadUrl, { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken }, body: bytes })).status, 200);
    assert.equal((await app.call('/api/v1/uploads/' + ticket.uploadId + '/complete', 'POST', { size: bytes.length, contentHash: bytesHash(bytes) })).status, 200);
    assert.deepEqual(app.records(), []);
  } finally { await app.close(); }
});

test('D1 the default sink writes one JSON line to stderr, which is what journald captures', () => {
  // systemd collects a service's stderr; the record must therefore be a single line of JSON on
  // stderr, not a multi-line dump and not stdout (stdout carries the startup banner).
  const original = process.stderr.write.bind(process.stderr);
  const captured: string[] = [];
  (process.stderr as unknown as { write: (chunk: string) => boolean }).write = (chunk: string) => { captured.push(chunk); return true; };
  try {
    new FaultLog().record(new Error('ENOSPC: simulated storage failure'), 'trace-journald', { operationId: 'putUpload', resourceId: 'upload-one', actorKind: 'uploadTicket' });
  } finally { (process.stderr as unknown as { write: typeof original }).write = original; }

  assert.equal(captured.length, 1);
  const line = captured[0]!;
  assert.ok(line.endsWith('\n'));
  assert.equal(line.trimEnd().split('\n').length, 1, 'one record is one line, so a journald grep returns the whole record');
  const record = JSON.parse(line) as FaultRecord;
  assert.equal(record.traceId, 'trace-journald');
  assert.equal(record.level, 'error');
  assert.equal(record.event, 'internal_fault');
  assert.equal(record.operationId, 'putUpload');
});
