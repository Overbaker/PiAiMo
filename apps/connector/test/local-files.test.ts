// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, existsSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertContract } from '@aimo/contracts/executor';
import type { DeviceFileRef, LocalTransferGrant, LocalFilesPin } from '@aimo/contracts/executor';
import { LocalFileTransferService as ServiceType, DeviceFileDispatchRefusal } from '../src/local-files.js';
import { contentHash } from '../src/artifacts.js';
import { RouterAdapter, type RouterPort } from '../src/router.js';
import { DocumentPathLedger } from '../src/document-paths.js';
import { DeviceSession } from '../src/channel.js';
import { Journal } from '../src/journal.js';
import { FakeArtifacts, deferred, harness, submit, success } from './helpers.js';

// A task-scoped copied module lets the negative guard prove it catches an intentional defect.
const { LocalFileTransferService } = process.env.AIMO_LOCAL_FILES_TEST_MODULE
  ? await import(process.env.AIMO_LOCAL_FILES_TEST_MODULE) as { LocalFileTransferService: typeof ServiceType }
  : { LocalFileTransferService: ServiceType };
const origin = 'https://aimo.example.com';
const bytes = Buffer.from('isolated copied input fixture');
const grant = (changes: Partial<LocalTransferGrant> = {}): LocalTransferGrant => ({
  transferId: randomUUID(), principalId: 'principal-one', projectId: 'project-one', deviceId: 'device-one', connectorInstanceId: 'instance-one',
  origin, name: 'copied.gh', mediaType: 'application/octet-stream', size: bytes.length, contentHash: contentHash(bytes),
  expiresAt: new Date(Date.now() + 120_000).toISOString(), challengeKey: 'fixture-key-' + 'x'.repeat(32), challengeNonce: 'fixture-nonce-' + 'y'.repeat(32), uploadToken: 'fixture-token-' + 'z'.repeat(32), ...changes,
});
async function fixture(changes: Partial<ConstructorParameters<typeof ServiceType>[0]> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-local-files-')); let registrations = 0;
  const options = { directory: join(directory, 'workspace'), deviceId: 'device-one', connectorInstanceId: 'instance-one', origin, enabled: true,
    register: async (_id: string, ref: DeviceFileRef) => { registrations++; return ref; }, ...changes };
  const service = new LocalFileTransferService(options); await service.start(); service.setConnected(true);
  const descriptor = service.descriptor()!;
  const call = (authorized: LocalTransferGrant, path = '/content', overrides: RequestInit = {}) => fetch(descriptor.endpointUrl + `/v1/transfers/${authorized.transferId}` + path, {
    method: path === '/content' ? 'PUT' : 'GET', redirect: 'error', headers: { Origin: origin, Authorization: 'Bearer ' + authorized.uploadToken, ...(path === '/content' ? { 'Content-Type': 'application/octet-stream' } : {}) },
    ...(path === '/content' ? { body: new Uint8Array(bytes) } : {}), ...overrides,
  });
  return { directory, service, options, descriptor, call, registrations: () => registrations, async close() { await service.close(); rmSync(directory, { recursive: true, force: true }); } };
}
const authorize = (service: ServiceType, value: LocalTransferGrant) => { service.installGrant(value); service.authorize(value.transferId); };
const errorCode = async (response: Response): Promise<string> => (await response.json() as { code: string }).code;

test('local file transport requires Cloud proof authorization before original bytes and registers one immutable file', async () => {
  const h = await fixture(); const value = grant();
  try {
    h.service.installGrant(value);
    const proof = await (await h.call(value, '/proof')).json() as { proof: string; connectorInstanceId: string };
    assert.equal(proof.connectorInstanceId, value.connectorInstanceId);
    assert.equal(proof.proof, createHmac('sha256', value.challengeKey).update(JSON.stringify([value.transferId, value.connectorInstanceId, value.challengeNonce])).digest('hex'));
    assert.equal((await h.call(value)).status, 403); assert.equal(h.registrations(), 0);
    assert.equal(readdirSync(h.options.directory).filter(name => name.endsWith('.gh')).length, 0);
    h.service.authorize(value.transferId);
    const completed = await (await h.call(value)).json() as { state: string; fileRef: DeviceFileRef };
    assert.equal(completed.state, 'registered'); assert.equal(completed.fileRef.fileId, value.transferId);
    assertContract('DeviceFileRef', completed.fileRef);
    assert.deepEqual(await (await h.call(value)).json(), completed); assert.equal(h.registrations(), 1);
    const changedReplay = await h.call(value, '/content', { body: new Uint8Array(Buffer.alloc(bytes.length, 1)) }); assert.equal(await errorCode(changedReplay), 'local_file_integrity_mismatch'); assert.equal(h.registrations(), 1);
    const input = await submit({ deviceFileBindings: [{ fileRef: completed.fileRef, slot: { kind: 'parameter', pointer: '/FilePath' } }] });
    const path = await h.service.resolve(completed.fileRef, input); assert.equal(readFileSync(path).toString(), bytes.toString());
    assert.equal(h.options.directory.startsWith(h.directory), true);
    const journal = readFileSync(join(h.options.directory, 'transfers.sqlite')); assert.equal(journal.includes(Buffer.from(value.uploadToken)), false); assert.equal(journal.includes(Buffer.from(value.challengeKey)), false);
  } finally { await h.close(); }
});

test('negative authorization guard rejects wrong Origin, Host, bearer, URL capability and execution routes', async () => {
  const h = await fixture(); const value = grant(); authorize(h.service, value);
  try {
    const headers = { Origin: 'https://evil.example', Authorization: 'Bearer ' + value.uploadToken, 'Content-Type': 'application/octet-stream' };
    assert.equal((await h.call(value, '/content', { headers })).status, 403);
    const wrongHost = await new Promise<number | undefined>((yes, no) => {
      const sent = request(h.descriptor.endpointUrl + `/v1/transfers/${value.transferId}/content`, { method: 'PUT', headers: { ...headers, Origin: origin, Host: 'localhost:' + new URL(h.descriptor.endpointUrl).port } }, response => { response.resume(); response.once('end', () => yes(response.statusCode)); });
      sent.once('error', no); sent.end(bytes);
    });
    assert.equal(wrongHost, 403);
    assert.equal((await h.call(value, '/content', { headers: { ...headers, Origin: origin, Authorization: 'Bearer wrong-token' } })).status, 403);
    assert.equal((await h.call(value, '?token=' + value.uploadToken, { method: 'GET', body: undefined })).status, 404);
    assert.equal((await fetch(h.descriptor.endpointUrl + '/execute', { headers: { Origin: origin } })).status, 404);
    assert.equal((await fetch(h.descriptor.endpointUrl + '/v1/transfers/../../pairing.json', { headers: { Origin: origin } })).status, 404);
    assert.equal(h.registrations(), 0); assert.equal(h.service.status(value.transferId).state, 'pending');
  } finally { await h.close(); }
});

test('CORS preflight is exact and does not authorize bytes, redirects and arbitrary reads are unavailable', async () => {
  const h = await fixture(); const value = grant(); h.service.installGrant(value);
  try {
    const preflight = await h.call(value, '/content', { method: 'OPTIONS', body: undefined, headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'authorization,content-type', 'Access-Control-Request-Private-Network': 'true' } });
    assert.equal(preflight.status, 204); assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin); assert.equal(preflight.headers.get('Access-Control-Allow-Private-Network'), 'true');
    assert.equal((await h.call(value)).status, 403);
    assert.equal((await h.call(value, '/content', { method: 'OPTIONS', body: undefined, headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization' } })).status, 403);
    assert.equal((await h.call(value, '/content', { method: 'GET', body: undefined })).status, 403);
  } finally { await h.close(); }
});

test('wrong size, wrong hash and unsupported names never publish usable content', async () => {
  const h = await fixture();
  try {
    for (const changes of [{ name: '../copied.gh' }, { name: 'C:\\copied.gh' }, { name: 'copied.exe' }, { mediaType: 'application/x-msdownload' }]) assert.throws(() => h.service.installGrant(grant(changes)));
    const wrongHash = grant({ contentHash: contentHash('different') }); authorize(h.service, wrongHash);
    assert.equal(await errorCode(await h.call(wrongHash)), 'local_file_integrity_mismatch');
    const wrongSize = grant({ size: bytes.length - 1 }); authorize(h.service, wrongSize);
    assert.equal(await errorCode(await h.call(wrongSize)), 'local_file_size_mismatch');
    assert.equal(h.registrations(), 0); assert.equal(readdirSync(h.options.directory).filter(name => name.endsWith('.gh') || name.endsWith('.partial')).length, 0);
  } finally { await h.close(); }
});

test('truncated stream stays unavailable and a whole-file retry keeps its original identity', async () => {
  const h = await fixture(); const value = grant(); authorize(h.service, value);
  try {
    await new Promise<void>(resolve => {
      const socket = request(h.descriptor.endpointUrl + `/v1/transfers/${value.transferId}/content`, { method: 'PUT', headers: { Origin: origin, Authorization: 'Bearer ' + value.uploadToken, 'Content-Type': 'application/octet-stream', 'Content-Length': value.size } });
      socket.on('error', () => resolve()); socket.write(bytes.subarray(0, 3)); setTimeout(() => socket.destroy(), 30);
    });
    for (let attempt = 0; attempt < 30 && h.service.status(value.transferId).state === 'receiving'; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(h.service.status(value.transferId).state, 'failed'); assert.equal(h.registrations(), 0);
    assert.equal((await h.call(value)).status, 200); assert.equal(h.service.status(value.transferId).fileRef!.fileId, value.transferId);
  } finally { await h.close(); }
});

test('identical grant delivery during a stream preserves authorization and exact completion', async () => {
  const h = await fixture(); const value = grant(); authorize(h.service, value);
  try {
    const completed = new Promise<{ status?: number; body: string }>((yes, no) => {
      const sent = request(h.descriptor.endpointUrl + `/v1/transfers/${value.transferId}/content`, { method: 'PUT', headers: { Origin: origin, Authorization: 'Bearer ' + value.uploadToken, 'Content-Type': 'application/octet-stream', 'Content-Length': value.size } }, response => {
        let body = ''; response.on('data', chunk => { body += chunk; }); response.once('end', () => yes({ status: response.statusCode, body }));
      });
      sent.once('error', no); sent.write(bytes.subarray(0, 3));
      void (async () => {
        for (let attempt = 0; attempt < 30 && h.service.status(value.transferId).state !== 'receiving'; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
        h.service.installGrant(value); sent.end(bytes.subarray(3));
      })().catch(no);
    });
    const response = await completed; assert.equal(response.status, 200); assert.equal(JSON.parse(response.body).fileRef.fileId, value.transferId); assert.equal(h.registrations(), 1);
  } finally { await h.close(); }
});

test('disconnected, revoked, expired and different-instance grants cannot register', async () => {
  const h = await fixture();
  try {
    assert.throws(() => h.service.installGrant(grant({ connectorInstanceId: 'stale-instance' })));
    assert.throws(() => h.service.installGrant(grant({ expiresAt: new Date(Date.now() - 1).toISOString() })));
    const revoked = grant(); authorize(h.service, revoked); h.service.revoke(revoked.transferId); assert.equal((await h.call(revoked)).status, 403); assert.throws(() => h.service.installGrant(revoked));
    const disconnected = grant(); authorize(h.service, disconnected); h.service.setConnected(false); assert.equal((await h.call(disconnected)).status, 403); assert.equal(h.registrations(), 0);
  } finally { await h.close(); }
});

test('revoke while registration is pending fails closed and never returns a usable device input', async () => {
  const pending = deferred<DeviceFileRef>(); const called = deferred<DeviceFileRef>();
  const h = await fixture({ register: async (_id, ref) => { called.resolve(ref); return pending.promise; } }); const value = grant(); authorize(h.service, value);
  try {
    const transfer = h.call(value); const ref = await called.promise; h.service.revoke(value.transferId); pending.resolve(ref);
    assert.equal((await transfer).status, 403); assert.equal(h.service.status(value.transferId).state, 'revoked');
    await assert.rejects(h.service.resolve(ref, await submit()), /unavailable/);
  } finally { pending.resolve({ deviceId: 'device-one', fileId: value.transferId, version: 1, size: bytes.length, contentHash: contentHash(bytes) }); await h.close(); }
});

test('lost Cloud receipt and Connector restart reconcile the same durable published file', async () => {
  let fail = true; const directory = mkdtempSync(join(tmpdir(), 'aimo-local-restart-')); let service: ServiceType | undefined;
  const create = async (instance: string) => {
    service = new LocalFileTransferService({ directory: join(directory, 'workspace'), deviceId: 'device-one', connectorInstanceId: instance, origin, enabled: true,
      register: async (_id, ref) => { if (fail) throw new Error('simulated lost receipt'); return ref; } });
    await service.start(); service.setConnected(true); return service;
  };
  try {
    const first = await create('instance-one'); const value = grant(); authorize(first, value);
    const call = (current: ServiceType, currentGrant: LocalTransferGrant) => fetch(current.descriptor()!.endpointUrl + `/v1/transfers/${value.transferId}/content`, { method: 'PUT', headers: { Origin: origin, Authorization: 'Bearer ' + currentGrant.uploadToken, 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(bytes) });
    assert.equal((await call(first, value)).status, 409); assert.equal(first.status(value.transferId).state, 'published');
    const row = JSON.parse((first.db.prepare('SELECT record FROM transfers WHERE id=?').get(value.transferId) as { record: string }).record);
    // Crash after rename but before the post-rename journal write.
    row.state = 'publishing'; first.db.prepare('UPDATE transfers SET record=? WHERE id=?').run(JSON.stringify(row), value.transferId);
    await first.close(); fail = false;
    const second = await create('instance-two'); const fresh = { ...value, connectorInstanceId: 'instance-two', uploadToken: value.uploadToken + 'renewed', expiresAt: new Date(Date.now() + 120_000).toISOString() };
    assert.equal(second.status(value.transferId).state, 'published'); authorize(second, fresh);
    assert.equal((await call(second, fresh)).status, 200); assert.equal(second.status(value.transferId).fileRef!.fileId, value.transferId);
    assert.equal(readdirSync(join(directory, 'workspace')).filter(name => name.endsWith('.gh')).length, 1);
    const stale = await fetch(second.descriptor()!.endpointUrl + `/v1/transfers/${value.transferId}/proof`, { headers: { Origin: origin, Authorization: 'Bearer ' + value.uploadToken } }); assert.equal(stale.status, 403);
  } finally { await service?.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('storage quota is bounded and symlink roots or published-file replacements cannot become file authority', async () => {
  const h = await fixture({ quotaBytes: bytes.length }); const value = grant(); authorize(h.service, value);
  try {
    assert.equal((await h.call(value)).status, 200); const next = grant(); authorize(h.service, next); assert.equal(await errorCode(await h.call(next)), 'local_file_quota');
    const ref = h.service.status(value.transferId).fileRef!; const path = await h.service.resolve(ref, await submit());
    rmSync(path); const outside = join(h.directory, 'outside.gh'); writeFileSync(outside, bytes); symlinkSync(outside, path);
    await assert.rejects(h.service.resolve(ref, await submit()), /symlink|reparse/);
    const linked = join(h.directory, 'linked-root'); symlinkSync(h.options.directory, linked, 'junction'); assert.throws(() => new LocalFileTransferService({ ...h.options, directory: linked }), /symlink|reparse/);
    assert.equal(readFileSync(outside).toString(), bytes.toString()); rmSync(path);
  } finally { await h.close(); }
});

test('pins retain pending and unknown executions through browser closure, restart and disabled listener', async () => {
  let now = Date.now(); const h = await fixture({ now: () => now, retentionMs: 100 }); const value = grant(); authorize(h.service, value);
  const journal = new Journal(join(h.directory, 'executions.sqlite'), 'pins-test', true);
  let candidate: ServiceType | undefined;
  try {
    assert.equal((await h.call(value)).status, 200); const ref = h.service.status(value.transferId).fileRef!;
    const input = await submit({ deviceFileBindings: [{ fileRef: ref, slot: { kind: 'parameter', pointer: '/FilePath' } }] }); h.service.pinInputs(input); journal.reserve(input);
    const path = await h.service.resolve(ref, input); now += 1000; h.service.cleanup(); assert.equal(existsSync(path), true);
    h.service.setConnected(false); assert.equal(existsSync(await h.service.resolve(ref, input)), true); await h.service.close();
    candidate = new LocalFileTransferService({ ...h.options, enabled: false }); candidate.reconcilePins(journal); assert.equal(await candidate.start(), undefined); assert.equal(candidate.descriptor(), undefined);
    const e = harness();
    try {
      const hello = new DeviceSession({ credentials: { deviceId: 'device-one', deviceCredential: 'fixture-only', protocolVersion: 'aimo/v1', channelUrl: 'wss://aimo.example.com/connector/v1/channel' }, cloudUrl: origin, connectorInstanceId: 'instance-one', engine: e.engine, localFiles: candidate }, () => {}).hello();
      assert.equal(hello.capabilities.supportsDeviceFileInput, true); assert.equal(hello.capabilities.supportsLocalFileTransfer, undefined); assert.equal(hello.localTransfer, undefined);
    } finally { e.close(); }
    now += 1000; candidate.cleanup(); assert.equal(existsSync(path), true); assert.equal(await candidate.resolve(ref, input), path);
    journal.update(input.executionId, row => { row.snapshot.dispatchState = 'dispatch_intent'; row.snapshot.outcome = 'unknown'; }); candidate.reconcilePins(journal); now += 1000; candidate.cleanup(); assert.equal(existsSync(path), true);
    journal.update(input.executionId, row => { row.snapshot.dispatchState = 'terminal'; row.snapshot.outcome = 'failed'; row.snapshot.resultCompleteness = 'complete'; }); candidate.reconcilePins(journal); now += 1000; candidate.cleanup(); assert.equal(existsSync(path), false);
  } finally { await candidate?.close(); journal.close(); await h.close(); }
});

test('task leases keep verified owner inputs before dispatch without a TTL and survive a disabled-listener restart', async () => {
  let now = Date.now(); const h = await fixture({ now: () => now, retentionMs: 100 }); const value = grant(); authorize(h.service, value);
  let restarted: ServiceType | undefined;
  try {
    assert.equal((await h.call(value)).status, 200); const ref = h.service.status(value.transferId).fileRef!;
    const lease: LocalFilesPin = { leaseId: randomUUID(), principalId: value.principalId, projectId: value.projectId, deviceId: value.deviceId, fileRefs: [ref] };
    const row = JSON.parse((h.service.db.prepare('SELECT record FROM transfers WHERE id=?').get(value.transferId) as { record: string }).record); const path = join(h.options.directory, row.filename);
    await assert.rejects(h.service.pinFiles({ ...lease, principalId: 'other-principal' }), /principal/);
    await assert.rejects(h.service.pinFiles({ ...lease, deviceId: 'other-device' }), /device/);
    await h.service.pinFiles(lease); await h.service.pinFiles(lease); now += 365 * 24 * 60 * 60 * 1000; h.service.cleanup(); assert.equal(existsSync(path), true);
    await h.service.close(); restarted = new LocalFileTransferService({ ...h.options, enabled: false }); restarted.setConnected(true);
    const journal = new Journal(join(h.directory, 'empty-execution-journal.sqlite'), 'lease-test', true);
    try { restarted.reconcilePins(journal); } finally { journal.close(); }
    restarted.cleanup(); assert.equal(existsSync(path), true); assert.equal(await restarted.start(), undefined);
    await restarted.pinFiles(lease); now += 1000; restarted.cleanup(); assert.equal(existsSync(path), true);
    const accepted = await submit({ deviceFileBindings: [{ fileRef: ref, slot: { kind: 'parameter', pointer: '/FilePath' } }] }); restarted.pinInputs(accepted);
    restarted.releaseFiles(lease.leaseId); restarted.releaseFiles(lease.leaseId); await assert.rejects(restarted.pinFiles(lease), /released/);
    now += 1000; restarted.cleanup(); assert.equal(existsSync(path), true);
    restarted.releaseInputs(accepted.executionId); restarted.cleanup(); assert.equal(existsSync(path), false);
  } finally { await restarted?.close(); await h.close(); }
});

test('a release racing file verification leaves a durable lease tombstone and cannot be replayed', async () => {
  const h = await fixture(); const value = grant(); authorize(h.service, value);
  try {
    assert.equal((await h.call(value)).status, 200); const ref = h.service.status(value.transferId).fileRef!;
    const lease: LocalFilesPin = { leaseId: randomUUID(), principalId: value.principalId, projectId: value.projectId, deviceId: value.deviceId, fileRefs: [ref] };
    const pin = h.service.pinFiles(lease); h.service.releaseFiles(lease.leaseId); await assert.rejects(pin, /released/); await assert.rejects(h.service.pinFiles(lease), /released/);
    const saved = JSON.parse((h.service.db.prepare('SELECT record FROM local_file_leases WHERE id=?').get(lease.leaseId) as { record: string }).record); assert.equal(saved.state, 'released');
  } finally { await h.close(); }
});

test('a missing transfer journal never silently adopts retained files as a fresh input store', async () => {
  const h = await fixture(); const value = grant(); authorize(h.service, value);
  try {
    assert.equal((await h.call(value)).status, 200); await h.service.close();
    rmSync(join(h.options.directory, 'transfers.sqlite')); rmSync(join(h.options.directory, 'transfers.sqlite-wal'), { force: true }); rmSync(join(h.options.directory, 'transfers.sqlite-shm'), { force: true });
    assert.throws(() => new LocalFileTransferService(h.options), /durable transfer journal/);
    assert.equal(readdirSync(h.options.directory).filter(name => name.endsWith('.gh')).length, 1);
  } finally { await h.close(); }
});

test('registered inputs bind only declared file parameters and cannot populate discovered-path authority', async () => {
  const h = await fixture(); const value = grant(); authorize(h.service, value);
  const router: RouterPort = { status: async () => ({ State: 'Ready' }), listInstances: async () => [], describeCapabilities: async () => ({ Operations: [{ Name: 'gh_read_gh_file', Version: '1.0.0', Scope: 'Host', ParameterSchema: JSON.stringify({ type: 'object', additionalProperties: false, properties: { FilePath: { type: 'string' } }, required: ['FilePath'] }) }] }), execute: async () => success(), sequence: async () => ({}), compose: async () => ({}), getRun: async () => ({}), cancelRun: async () => 'CancelAccepted' };
  try {
    assert.equal((await h.call(value)).status, 200); const ref = h.service.status(value.transferId).fileRef!; const ledger = new DocumentPathLedger();
    const input = await submit({ operationOrCode: { kind: 'operation', name: 'gh_read_gh_file', version: '1.0.0', parameters: { FilePath: '' } }, deviceFileBindings: [{ fileRef: ref, slot: { kind: 'parameter', pointer: '/FilePath' } }] });
    const adapter = new RouterAdapter('device-one', router, new FakeArtifacts(), ledger, undefined, h.service);
    const prepared = await adapter.prepare(input, randomUUID());
    const path = (prepared.request.parameters as { FilePath: string }).FilePath; assert.equal(readFileSync(path).toString(), bytes.toString()); assert.equal(ledger.reported(path), undefined);
    await assert.rejects(new RouterAdapter('device-one', router, new FakeArtifacts()).prepare(input, randomUUID()), /reader/);
    await assert.rejects(h.service.resolve({ ...ref, deviceId: 'device-other' }, input), /unavailable/);
    await assert.rejects(h.service.resolve(ref, await submit({ projectId: 'other-project' })), /unavailable/);
    writeFileSync(path, 'tampered'); await assert.rejects(h.service.resolve(ref, input), /changed/);
    await assert.rejects(adapter.dispatch(prepared), error => error instanceof DeviceFileDispatchRefusal && error.code === 'device_file_integrity_mismatch');
  } finally { await h.close(); }
});

test('known device-input refusal before the Router send settles as not dispatched and releases execution retention', async () => {
  const h = harness(); let released = false;
  h.adapter.dispatch = async () => { throw new DeviceFileDispatchRefusal('device_file_integrity_mismatch', 'Device input changed.', 'storage'); };
  const adapter = h.adapter as typeof h.adapter & { releaseInputs: (id: string) => void };
  adapter.releaseInputs = () => { released = true; };
  try {
    const input = await submit(); await h.engine.submit(input); await h.engine.drain();
    const row = h.journal.get(input.executionId)!; assert.equal(row.snapshot.dispatchState, 'terminal'); assert.equal(row.snapshot.outcome, 'failed'); assert.equal(row.result?.sourceEvidence, 'not_dispatched'); assert.equal(released, true);
  } finally { h.close(); }
});

test('authenticated channel negotiates endpoint and acknowledges grant/revoke; stale session cannot disable a newer owner', async () => {
  const h = await fixture(); const e = harness(); const messages: Record<string, unknown>[] = [];
  const options = { credentials: { deviceId: 'device-one', deviceCredential: 'fixture-only', channelUrl: 'wss://aimo.example.com/connector/v1/channel', protocolVersion: 'aimo/v1' as const }, cloudUrl: origin, connectorInstanceId: 'instance-one', engine: e.engine, localFiles: h.service };
  const first = new DeviceSession(options, text => messages.push(JSON.parse(text))); const value = grant();
  try {
    assert.equal(first.hello().localTransfer!.endpointUrl, h.descriptor.endpointUrl);
    const welcome = { schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch-one', heartbeatIntervalMs: 15_000, maxMessageBytes: 4 * 1024 * 1024, serverTime: new Date().toISOString() };
    first.welcome(welcome);
    const envelope = (kind: string, payload: unknown, epoch = 'epoch-one') => JSON.stringify({ schemaVersion: 'aimo/v1', kind, payload, connectionEpoch: epoch, commandId: randomUUID(), sentAt: new Date().toISOString() });
    await first.receive(envelope('local.transfer.install', value)); await first.receive(envelope('local.transfer.authorize', { transferId: value.transferId }));
    assert.equal(messages.filter(item => item.kind === 'local.transfer.ready').length, 2);
    assert.equal((await h.call(value)).status, 200);
    const lease = { leaseId: randomUUID(), principalId: value.principalId, projectId: value.projectId, deviceId: value.deviceId, fileRefs: [h.service.status(value.transferId).fileRef!] };
    await first.receive(envelope('local.files.pin', lease)); await first.receive(envelope('local.files.release', { leaseId: lease.leaseId }));
    assert.equal(messages.filter(item => item.kind === 'local.files.pinned').length, 2);
    await first.receive(envelope('local.transfer.revoke', { transferId: value.transferId })); assert.equal(messages.filter(item => item.kind === 'local.transfer.ready').length, 3);
    const second = new DeviceSession(options, () => {}); second.welcome({ ...welcome, connectionEpoch: 'epoch-two' }); first.close();
    const newer = grant(); await second.receive(envelope('local.transfer.install', newer, 'epoch-two')); assert.equal(h.service.status(newer.transferId).state, 'pending'); second.close();
  } finally { first.close(); e.close(); await h.close(); }
});
