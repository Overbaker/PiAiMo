// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { CaptureInbox, CAPTURE_FRAME_LIMIT, CAPTURE_PIPE_BRIDGE, capturePipeDiagnostics, capturePipeName, type CaptureFrame } from '../src/capture-inbox.js';
import { DeviceSession } from '../src/channel.js';
import { harness } from './helpers.js';
import type { CapturePush, UploadTicket } from '@aimo/contracts/executor';
const fixture = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-rhino-full.json', import.meta.url), 'utf8'));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=', 'base64');
function frame(image?: Buffer): CaptureFrame {
  const record = structuredClone(fixture); delete record.imageRef; record.captureId = randomUUID();
  return { kind: 'capture.push', record, ...(image ? { imagePngBase64: image.toString('base64') } : {}) };
}
function setup(extra: Partial<ConstructorParameters<typeof CaptureInbox>[0]> = {}) {
  const h = harness(); const diagnostics: string[] = [];
  const inbox = new CaptureInbox({ journal: h.journal, deviceId: 'device-one', cloudUrl: 'https://cloud.test', diagnostic: code => diagnostics.push(code), ...extra });
  return { ...h, inbox, diagnostics, async dispose() { await inbox.close(); h.close(); } };
}
function count(h: ReturnType<typeof setup>) { return Number(h.journal.db.prepare('SELECT COUNT(*) AS n FROM captures').get()!.n); }

test('fake pipe admission queues offline, sends online and deletes bytes only after storage ACK', async () => {
  const h = setup();
  try {
    const f = frame(png); const sent: CapturePush[] = [];
    assert.deepEqual(h.inbox.admit(JSON.stringify(f) + '\n'), { ok: true, captureId: f.record.captureId, state: 'queued' });
    const path = join(h.directory, 'captures', f.record.captureId + '.png'); assert.ok(existsSync(path));
    assert.equal(count(h), 1); h.inbox.connect(true, payload => sent.push(payload));
    assert.equal(sent.length, 1); assert.equal(sent[0].record.document.deviceId, 'device-one');
    assert.equal(sent[0].image?.pngBase64, png.toString('base64'));
    await h.inbox.receive('capture.stored', { captureId: f.record.captureId });
    assert.equal(count(h), 0); assert.equal(existsSync(path), false);
    assert.deepEqual(h.inbox.admit(JSON.stringify(f)), { ok: true, captureId: f.record.captureId, state: 'sent' });
    assert.equal(count(h), 0);
  } finally { await h.dispose(); }
});

test('43 KiB capture stays inline through the negotiated channel and reports admission/send/storage timings', async () => {
  let now = 1000;
  const h = setup({ now: () => now, fetch: (async () => { throw Error('Small capture must not PUT'); }) as typeof fetch });
  const sent: string[] = [];
  const session = new DeviceSession({ cloudUrl: 'https://cloud.test', credentials: { deviceId: 'device-one', deviceCredential: 'secret', channelUrl: '/connector/v1/channel' }, connectorInstanceId: randomUUID(), engine: h.engine, captures: h.inbox }, text => sent.push(text));
  try {
    session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', serverTime: new Date().toISOString(), connectionEpoch: 'epoch-one', heartbeatIntervalMs: 15000, maxMessageBytes: 4 * 1024 * 1024, acceptsHostCaptures: true });
    const bytes = Buffer.concat([png, Buffer.alloc(43 * 1024 - png.length)]), f = frame(bytes);
    assert.equal(h.inbox.admit(JSON.stringify(f)).ok, true);
    now += 7; await Promise.resolve();
    assert.equal(sent.length, 1);
    const envelope = JSON.parse(sent[0]!);
    assert.equal(envelope.kind, 'capture.push');
    assert.equal(envelope.payload.image.pngBase64, bytes.toString('base64'));
    assert.equal(envelope.payload.image.uploadId, undefined);
    assert.ok(Buffer.byteLength(sent[0]!) < session.maxMessageBytes);
    now += 23; await h.inbox.receive('capture.stored', { captureId: f.record.captureId });
    assert.equal(count(h), 0);
    assert.equal(h.diagnostics.at(-1), `capture_timing captureId=${f.record.captureId} admitted→sent ms=7 sent→stored ms=23 admitted→stored ms=30`);
    assert.ok(h.diagnostics.every(line => !line.includes('pngBase64') && !line.includes(f.record.document.documentId)));
  } finally { session.close(); await h.dispose(); }
});

test('captureId and same-document same-image 60-second dedupe survive storage receipts', async () => {
  let now = Date.now(); const h = setup({ now: () => now });
  try {
    const first = frame(png); const second = frame(png);
    h.inbox.admit(JSON.stringify(first)); h.inbox.admit(JSON.stringify(first));
    assert.deepEqual(h.inbox.admit(JSON.stringify(second)), { ok: true, captureId: first.record.captureId, state: 'queued' });
    assert.equal(count(h), 1);
    h.inbox.connect(true, () => {}); await h.inbox.receive('capture.stored', { captureId: first.record.captureId });
    assert.deepEqual(h.inbox.admit(JSON.stringify(second)), { ok: true, captureId: first.record.captureId, state: 'sent' });
    now += 60_001; h.inbox.admit(JSON.stringify(second)); assert.equal(count(h), 1);
    const other = frame(png); other.record.document.documentId = randomUUID(); h.inbox.admit(JSON.stringify(other)); assert.equal(count(h), 2);
  } finally { await h.dispose(); }
});

test('welcome capability gates both queue delivery and direct capture.push sends', async () => {
  for (const accepts of [undefined, true]) {
    const h = setup();
    try {
      h.inbox.admit(JSON.stringify(frame())); const sent: string[] = [];
      const session = new DeviceSession({ cloudUrl: 'https://cloud.test', credentials: { deviceId: 'device-one', deviceCredential: 'secret', channelUrl: '/connector/v1/channel' }, connectorInstanceId: randomUUID(), engine: h.engine, captures: h.inbox }, text => sent.push(text));
      assert.equal(session.hello().capabilities.supportsHostCapture, true);
      session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', serverTime: new Date().toISOString(), connectionEpoch: 'epoch-one', heartbeatIntervalMs: 15000, maxMessageBytes: 4 * 1024 * 1024, ...(accepts === undefined ? {} : { acceptsHostCaptures: accepts }) });
      const f = frame(); session.send('capture.push', { captureId: f.record.captureId, record: f.record });
      assert.equal(sent.length, accepts ? 2 : 0);
      if (!accepts) assert.ok(h.diagnostics.includes('capture_cloud_unsupported'));
      session.close(); h.inbox.flush(); assert.equal(sent.length, accepts ? 2 : 0);
    } finally { await h.dispose(); }
  }
});

test('large image uses upload ticket PUT and resends uploadId without inline bytes', async () => {
  let uploaded = 0; const h = setup({ fetch: (async (_url, init) => { uploaded = (init!.body as Uint8Array).byteLength; assert.equal(init!.method, 'PUT'); return new Response('{}'); }) as typeof fetch });
  try {
    const large = Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)]); const f = frame(large); const sent: CapturePush[] = [];
    h.inbox.admit(JSON.stringify(f)); h.inbox.connect(true, payload => sent.push(payload));
    assert.equal(sent[0].image?.pngBase64, undefined);
    const uploadTicket: UploadTicket = { uploadId: 'upload-one', uploadUrl: 'https://cloud.test/uploads/one', uploadToken: 'ticket', expiresAt: new Date(Date.now() + 60_000).toISOString(), maxBytes: 8 * 1024 * 1024 };
    await h.inbox.receive('capture.upload_required', { captureId: f.record.captureId, uploadTicket });
    assert.equal(uploaded, large.length); assert.equal(sent[1].image?.uploadId, 'upload-one'); assert.equal(sent[1].image?.pngBase64, undefined);
    assert.equal(sent[1].image?.sha256, 'sha256:' + createHash('sha256').update(large).digest('hex'));
    await assert.rejects(h.inbox.receive('capture.upload_required', { captureId: f.record.captureId, uploadTicket: { ...uploadTicket, uploadUrl: 'https://other.test/leak' } }));
    assert.equal(count(h), 1);
  } finally { await h.dispose(); }
});

test('deferred rows wait for resume; reconnect retries lost ACK and stale upload cannot send', async () => {
  let finish!: (response: Response) => void;
  const h = setup({ fetch: (() => new Promise<Response>(resolve => { finish = resolve; })) as typeof fetch });
  try {
    const f = frame(png); const sent: CapturePush[] = []; h.inbox.admit(JSON.stringify(f)); h.inbox.connect(true, p => sent.push(p));
    await h.inbox.receive('capture.deferred', { captureId: f.record.captureId, reason: 'no_destination' }); h.inbox.flush(); assert.equal(sent.length, 1);
    await h.inbox.receive('capture.resume', {}); assert.equal(sent.length, 2);
    const uploading = h.inbox.receive('capture.upload_required', { captureId: f.record.captureId, uploadTicket: { uploadId: 'u', uploadUrl: 'https://cloud.test/u', uploadToken: 't', maxBytes: 1000, expiresAt: new Date(Date.now() + 60000).toISOString() } });
    h.inbox.disconnect(); finish(new Response('{}')); await uploading; assert.equal(sent.length, 2);
    h.inbox.connect(true, p => sent.push(p)); assert.equal(sent.length, 3);
  } finally { await h.dispose(); }
});

test('bounded frames, queue capacity, expiry and spool absorption retain rejected files', async () => {
  let now = Date.now(); const h = setup({ maxCount: 1, now: () => now });
  try {
    assert.equal(h.inbox.admit('x'.repeat(CAPTURE_FRAME_LIMIT + 1)).ok, false);
    assert.equal(h.inbox.admit(JSON.stringify({ ...frame(), imagePngBase64: 'not-png' })).ok, false);
    const spool = join(h.directory, 'spool'); mkdirSync(spool); h.inbox.options.spool = spool;
    const first = frame(png); const second = frame();
    writeFileSync(join(spool, first.record.captureId + '.json'), JSON.stringify(first));
    writeFileSync(join(spool, second.record.captureId + '.json'), JSON.stringify(second));
    h.inbox.absorbSpool(); assert.equal(count(h), 1); assert.equal(readdirSync(spool).length, 1);
    now += 8 * 24 * 60 * 60 * 1000; h.inbox.prune(); assert.equal(count(h), 0); assert.ok(h.diagnostics.includes('capture_expired'));
    assert.equal(readdirSync(join(h.directory, 'captures')).length, 0);
  } finally { await h.dispose(); }
});

test('owner pipe mirrors Router ACL and user scope; no default ACL or global input hook', () => {
  assert.equal(capturePipeName('architect'), 'AimoPipe_Capture_' + createHash('md5').update('architect').digest('hex').slice(0, 8));
  assert.match(CAPTURE_PIPE_BRIDGE, /SetAccessRuleProtection\(\$true,\$false\)/);
  assert.match(CAPTURE_PIPE_BRIDGE, /SetOwner\(\$sid\)/);
  assert.match(CAPTURE_PIPE_BRIDGE, /PipeAccessRule\(\$sid,'FullControl','Allow'\)/);
  assert.doesNotMatch(CAPTURE_PIPE_BRIDGE, /Everyone|Authenticated Users|RegisterHotKey|SetWindowsHookEx/);
});

test('byte cap rejects before publishing a file and the durable queue reopens intact', async () => {
  const h = setup({ maxBytes: 1 });
  try {
    assert.equal(h.inbox.admit(JSON.stringify(frame(png))).ok, false);
    assert.equal(count(h), 0); assert.equal(readdirSync(join(h.directory, 'captures')).length, 0);
    h.inbox.options.maxBytes = 500 * 1024 * 1024;
    const f = frame(png); h.inbox.admit(JSON.stringify(f)); await h.inbox.close();
    const reopened = new CaptureInbox({ journal: h.journal, deviceId: 'device-one', cloudUrl: 'https://cloud.test' });
    try {
      const sent: CapturePush[] = []; reopened.connect(true, p => sent.push(p));
      assert.equal(sent.length, 1); assert.equal(sent[0].captureId, f.record.captureId);
      await reopened.receive('capture.stored', { captureId: f.record.captureId }); assert.equal(count(h), 0);
    } finally { await reopened.close(); }
  } finally { await h.dispose(); }
});

test('only one capture is outstanding; storage and deferral advance the durable queue', async () => {
  const h = setup();
  try {
    const frames = [frame(), frame(), frame()]; frames.forEach(f => h.inbox.admit(JSON.stringify(f)));
    const sent: CapturePush[] = []; h.inbox.connect(true, p => sent.push(p)); h.inbox.flush();
    assert.equal(sent.length, 1);
    await h.inbox.receive('capture.stored', { captureId: frames[0].record.captureId }); assert.equal(sent.length, 2);
    await h.inbox.receive('capture.deferred', { captureId: frames[1].record.captureId, reason: 'device_unauthorized' });
    assert.equal(sent.length, 3); assert.ok(h.diagnostics.includes('capture_device_unauthorized'));
  } finally { await h.dispose(); }
});

test('completed capture upload survives restart and retries final push without another PUT', async () => {
  let puts = 0;
  const h = setup({ fetch: (async () => { puts++; return new Response('{}'); }) as typeof fetch });
  try {
    const f = frame(Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)]));
    h.inbox.admit(JSON.stringify(f)); h.inbox.connect(true, () => {});
    const uploadTicket: UploadTicket = { uploadId: 'completed-upload', uploadUrl: 'https://cloud.test/u', uploadToken: 'token', expiresAt: new Date(Date.now() + 60000).toISOString(), maxBytes: 8 * 1024 * 1024 };
    await h.inbox.receive('capture.upload_required', { captureId: f.record.captureId, uploadTicket });
    await h.inbox.close();
    const resumed = new CaptureInbox(h.inbox.options), sent: CapturePush[] = [];
    try {
      resumed.connect(true, p => sent.push(p));
      assert.equal(sent[0]?.image?.uploadId, uploadTicket.uploadId);
      await resumed.receive('capture.upload_required', { captureId: f.record.captureId, uploadTicket });
      assert.equal(puts, 1); assert.equal(sent.at(-1)?.image?.uploadId, uploadTicket.uploadId);
    } finally { await resumed.close(); }
  } finally { await h.dispose(); }
});

test('an unsendable oldest capture is quarantined and later captures flow after reconnect', async () => {
  const h = setup();
  try {
    const first = frame(), second = frame(); h.inbox.admit(JSON.stringify(first)); h.inbox.admit(JSON.stringify(second));
    const sent: string[] = [];
    const send = (p: CapturePush) => {
      if (p.captureId === first.record.captureId) throw Object.assign(new Error('too large'), { code: 'message_too_large' });
      sent.push(p.captureId);
    };
    h.inbox.connect(true, send);
    assert.deepEqual(sent, [second.record.captureId]);
    assert.ok(h.diagnostics.includes('capture_envelope_too_large'));
    h.inbox.disconnect(); h.inbox.connect(true, send);
    assert.equal(h.journal.db.prepare('SELECT state FROM captures WHERE capture_id=?').get(first.record.captureId)?.state, 'quarantined');
  } finally { await h.dispose(); }
});

test('envelope admission includes metadata and switches an otherwise inline image to a ticket', async () => {
  const h = setup();
  try {
    const huge = frame(); huge.record.selection.objects[0]!.tags = Object.fromEntries(Array.from({ length: 1100 }, (_, i) => ['Pset_Test.K' + i, 'x'.repeat(4096)]));
    assert.deepEqual(h.inbox.admit(JSON.stringify(huge)), { ok: false, code: 'frame_too_large', detail: 'capture envelope exceeds channel byte limit' });
    assert.equal(count(h), 0); assert.ok(h.diagnostics.includes('capture_envelope_too_large'));
    const mixed = frame(Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]));
    mixed.record.selection.objects[0]!.tags = Object.fromEntries(Array.from({ length: 450 }, (_, i) => ['Pset_Test.K' + i, 'x'.repeat(4096)]));
    const sent: CapturePush[] = []; assert.equal(h.inbox.admit(JSON.stringify(mixed)).ok, true);
    h.inbox.connect(true, p => sent.push(p));
    assert.equal(sent.length, 1); assert.equal(sent[0]!.image?.pngBase64, undefined);
  } finally { await h.dispose(); }
});

test('quarantine frees admission capacity and never deduplicates a new capture into the rejected row', async () => {
  const h = setup({ maxCount: 1 });
  try {
    const first = frame(png), next = frame(png), sent: string[] = [];
    assert.equal(h.inbox.admit(JSON.stringify(first)).ok, true);
    h.inbox.connect(true, p => {
      if (p.captureId === first.record.captureId) throw Object.assign(new Error('too large'), { code: 'message_too_large' });
      sent.push(p.captureId);
    });
    assert.equal(existsSync(join(h.directory, 'captures', first.record.captureId + '.png')), false);
    assert.deepEqual(h.inbox.admit(JSON.stringify(first)), { ok: false, code: 'frame_too_large', detail: 'capture was quarantined after exceeding channel byte limit' });
    assert.deepEqual(h.inbox.admit(JSON.stringify(next)), { ok: true, captureId: next.record.captureId, state: 'queued' });
    h.inbox.flush(); assert.deepEqual(sent, [next.record.captureId]);
    const rejected = h.journal.db.prepare('SELECT record FROM captures WHERE capture_id=?').get(first.record.captureId)!;
    assert.equal(JSON.parse(String(rejected.record)).diagnostic, 'capture_envelope_too_large');
  } finally { await h.dispose(); }
});


test('contract rejections return bounded paths and log the same reason without the frame', async () => {
  const h = setup();
  try {
    const f = frame();
    const invalid = JSON.parse(JSON.stringify(f)); invalid.record.selection.objects[0].name = null;
    const reply = h.inbox.admit(JSON.stringify(invalid));
    assert.equal(reply.ok, false);
    if (reply.ok) assert.fail('expected rejection');
    assert.equal(reply.code, 'record_invalid');
    assert.match(reply.detail!, /\/selection\/objects\/0\/name must be string/);
    assert.ok(reply.detail!.length <= 300);
    assert.ok(h.diagnostics.includes(`capture_rejected record_invalid ${reply.detail}`));
    assert.equal(count(h), 0);
    // The release validator reports its first issue. Even a long field path must fit the reply budget.
    invalid.record.selection.objects[0].name = '';
    invalid.record.selection.objects[0].tags = { ['Pset_Test.' + 'K'.repeat(400)]: 42 };
    const longPath = h.inbox.admit(JSON.stringify(invalid));
    if (longPath.ok) assert.fail('expected rejection');
    assert.match(longPath.detail!, /^\/selection\/objects\/0\/tags\/Pset_Test\./);
    assert.equal(longPath.detail!.length, 300);
    assert.doesNotMatch(longPath.detail!, /[\r\n]/);
    const malformed = h.inbox.admit('{');
    if (malformed.ok) assert.fail('expected malformed JSON rejection');
    assert.match(malformed.detail!, /SyntaxError/);
    h.inbox.options.deviceId = '';
    const unpaired = h.inbox.admit(JSON.stringify(f));
    assert.deepEqual(unpaired, { ok: false, code: 'connector_unpaired', detail: 'paired device identity is missing' });
  } finally { await h.dispose(); }
});

test('realistic C# builder fixture is admitted by the release-built contract', async () => {
  const h = setup();
  try {
    const record = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-rhino-realistic.json', import.meta.url), 'utf8'));
    assert.deepEqual(h.inbox.admit(JSON.stringify({ kind: 'capture.push', record })), { ok: true, captureId: record.captureId, state: 'queued' });
    assert.equal(count(h), 1);
    assert.equal(h.diagnostics.length, 0);
  } finally { await h.dispose(); }
});

test('PowerShell CLIXML progress is ignored but chunked pipe errors retain their reasons', () => {
  const input = new PassThrough(), diagnostics: string[] = [];
  const lines = capturePipeDiagnostics(input, line => diagnostics.push(line));
  try {
    input.write('#< CLIXML\r\n<Objs><Obj S="progress"><ToString>Preparing modules</ToString></Obj></Objs>\r\n');
    assert.deepEqual(diagnostics, []);
    input.write('capt'); input.write('ure_pipe_frame_failed IOException: pipe closed\r\n');
    assert.deepEqual(diagnostics, ['capture_pipe_failed capture_pipe_frame_failed IOException: pipe closed']);
    input.write('capture_pipe_start_failed ' + 'x'.repeat(1000) + '\n');
    assert.ok(diagnostics[1]!.length <= 'capture_pipe_failed '.length + 300);
    assert.match(CAPTURE_PIPE_BRIDGE, /\$ProgressPreference='SilentlyContinue'/);
  } finally { lines.close(); input.destroy(); }
});
