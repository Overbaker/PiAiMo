// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Actor, DeviceRecord } from '../src/auth.js';
import { Auth, credentialHash } from '../src/auth.js';
import { Store, CloudError, id, bytesHash } from '../src/store.js';
import { LocalTransfers } from '../src/local-transfers.js';
import type { LocalTransferTransport } from '../src/local-transfers.js';
import type { LocalTransferDescriptor, LocalTransferGrant, LocalTransferRequest, LocalTransferProof, DeviceFileRef } from '@aimo/contracts';

function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-local-cloud-'));
  const store = new Store(directory, true);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const principalId = id(), otherId = id(), projectId = id(), deviceId = id();
  const auth = new Auth(store, [principalId, otherId].map((p, i) => ({ principalId: p, accountName: 'test' + i, displayName: 'Local transfer fixture', credentialHash: credentialHash('test-password', 'local-fixed-salt') })));
  auth.grant(principalId, projectId); auth.grant(otherId, projectId);
  store.put('device', deviceId, { device: { deviceId, ownerPrincipalId: principalId, displayName: 'Local device', connectionState: 'online', connectorVersion: '0.1.0', observedAt: null }, credentialHash: credentialHash('test-device-password', 'local-device-salt'), deviceIdentity: 'isolated' } satisfies DeviceRecord);
  const session = auth.createSession(principalId), other = auth.createSession(otherId);
  const actor: Actor = { kind: 'user', principalId, sessionId: session.sessionId, csrfToken: session.session.csrfToken };
  const otherActor: Actor = { kind: 'user', principalId: otherId, sessionId: other.sessionId, csrfToken: other.session.csrfToken };
  let descriptor: LocalTransferDescriptor = { deviceId, connectorInstanceId: id(), endpointUrl: 'http://127.0.0.1:43123', maxBytes: 1024 * 1024 };
  const commands: { kind: string; payload: unknown }[] = [];
  let installed: LocalTransferGrant | undefined;
  const transport: LocalTransferTransport = {
    localDescriptor: () => structuredClone(descriptor),
    localCommand: async (_device, kind, payload) => { commands.push({ kind, payload }); if (kind === 'local.transfer.install') installed = payload as LocalTransferGrant; },
  };
  const files = new LocalTransfers(store, auth, transport, 'https://aimo.example.com', true);
  const request: LocalTransferRequest = { clientRequestId: id(), deviceId, name: 'local.gh', mediaType: 'application/octet-stream', size: 7, contentHash: bytesHash(Buffer.from('fixture')) };
  const proof = (): LocalTransferProof => ({ transferId: installed!.transferId, connectorInstanceId: installed!.connectorInstanceId, proof: createHmac('sha256', installed!.challengeKey).update(JSON.stringify([installed!.transferId, installed!.connectorInstanceId, installed!.challengeNonce])).digest('hex') });
  const ref = (): DeviceFileRef => ({ deviceId, fileId: installed!.transferId, version: 1, contentHash: request.contentHash, size: request.size });
  const changed = () => { descriptor = { ...descriptor, connectorInstanceId: id() }; };
  const revoke = () => { const record = store.require<DeviceRecord>('device', deviceId); record.device.connectionState = 'revoked'; store.put('device', deviceId, record); };
  return { store, directory, auth, actor, otherActor, projectId, deviceId, request, commands, files, transport, proof, ref, changed, revoke, grant: () => installed! };
}
const code = (expected: string) => (error: unknown) => error instanceof CloudError && error.error.code === expected;

test('local grants do not expose challenge keys and preserve completed immutable registration', async t => {
  const f = fixture(t);
  const ticket = await f.files.create(f.actor, f.projectId, f.request);
  assert.equal('challengeKey' in ticket, false);
  assert.equal(JSON.stringify(ticket).includes(f.grant().challengeKey), false);
  assert.equal(f.commands[0]!.kind, 'local.transfer.install');
  await assert.rejects(f.files.proof(f.actor, ticket.transferId, { ...f.proof(), proof: '0'.repeat(64) }), code('local_transfer_proof_invalid'));
  assert.equal(f.commands.length, 1);
  assert.throws(() => f.files.register({ kind: 'device', deviceId: f.deviceId }, ticket.transferId, f.ref()), code('local_transfer_not_authorized'));
  await f.files.proof(f.actor, ticket.transferId, f.proof());
  assert.equal(f.commands[1]!.kind, 'local.transfer.authorize');
  const receipt = f.files.register({ kind: 'device', deviceId: f.deviceId }, ticket.transferId, f.ref());
  assert.equal(receipt.state, 'completed');
  assert.deepEqual(f.files.register({ kind: 'device', deviceId: f.deviceId }, ticket.transferId, f.ref()), receipt);
  assert.deepEqual(await f.files.create(f.actor, f.projectId, f.request), ticket);
  assert.throws(() => f.files.register({ kind: 'device', deviceId: f.deviceId }, ticket.transferId, { ...f.ref(), size: 1 }), code('local_transfer_integrity'));
  assert.doesNotThrow(() => new LocalTransfers(f.store, f.auth, f.transport, 'https://aimo.example.com', false).authorizeInput(f.actor.kind === 'user' ? f.actor.principalId : '', f.projectId, f.deviceId, f.ref()));
});

test('grant identity, expiry, session and revocation failures prevent registration', async t => {
  const f = fixture(t);
  const ticket = await f.files.create(f.actor, f.projectId, f.request);
  await assert.rejects(f.files.create(f.actor, f.projectId, { ...f.request, contentHash: bytesHash(Buffer.from('another')) }), code('local_transfer_conflict'));
  assert.throws(() => f.files.status(f.otherActor, ticket.transferId), code('local_transfer_forbidden'));
  assert.throws(() => f.files.register({ kind: 'device', deviceId: id() }, ticket.transferId, f.ref()), code('local_transfer_forbidden'));
  f.changed();
  await assert.rejects(f.files.proof(f.actor, ticket.transferId, f.proof()), code('local_transfer_instance_changed'));
  const renewed = await f.files.create(f.actor, f.projectId, f.request);
  assert.equal(renewed.transferId, ticket.transferId);
  await f.files.proof(f.actor, ticket.transferId, f.proof());
  f.revoke();
  assert.throws(() => f.files.register({ kind: 'device', deviceId: f.deviceId }, ticket.transferId, f.ref()), code('device_revoked'));
});

test('expired and logged-out requests require fresh grant while device references remain scoped', async t => {
  const f = fixture(t);
  const ticket = await f.files.create(f.actor, f.projectId, f.request);
  const persisted = f.store.require<any>('local_transfer', ticket.transferId);
  persisted.grant.expiresAt = new Date(0).toISOString(); f.store.put('local_transfer', ticket.transferId, persisted);
  assert.throws(() => f.files.status(f.actor, ticket.transferId), code('local_transfer_expired'));
  const renewed = await f.files.create(f.actor, f.projectId, f.request);
  assert.equal(renewed.transferId, ticket.transferId); assert.notEqual(renewed.uploadToken, ticket.uploadToken);
  f.auth.logout(f.actor);
  await assert.rejects(f.files.proof(f.actor, ticket.transferId, f.proof()), code('session_expired'));
  assert.throws(() => f.files.register({ kind: 'device', deviceId: f.deviceId }, ticket.transferId, f.ref()), code('session_expired'));
});

test('disabled channel has no side effects and rejects oversized or path-bearing input', async t => {
  const f = fixture(t);
  const disabled = new LocalTransfers(f.store, f.auth, f.transport, 'https://aimo.example.com');
  await assert.rejects(disabled.create(f.actor, f.projectId, f.request), code('local_transfer_disabled'));
  await assert.rejects(f.files.create(f.actor, f.projectId, { ...f.request, size: 2 * 1024 * 1024 }), code('artifact_too_large'));
  await assert.rejects(f.files.create(f.actor, f.projectId, { ...f.request, name: 'folder/local.gh' }), code('artifact_name_invalid'));
  assert.equal(f.commands.length, 0); assert.equal(f.store.all('local_transfer').length, 0);
});

test('concurrent proof acknowledgement cannot overwrite a completed file registration', async t => {
  const f = fixture(t);
  const ticket = await f.files.create(f.actor, f.projectId, f.request);
  const original = f.transport.localCommand;
  const release: Array<() => void> = [];
  f.transport.localCommand = async (device, kind, payload) => {
    await original(device, kind, payload);
    if (kind === 'local.transfer.authorize') await new Promise<void>(resolve => release.push(resolve));
  };
  const first = f.files.proof(f.actor, ticket.transferId, f.proof());
  const second = f.files.proof(f.actor, ticket.transferId, f.proof());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(release.length, 2);
  release[0]!(); await first;
  const complete = f.files.register({ kind: 'device', deviceId: f.deviceId }, ticket.transferId, f.ref());
  release[1]!();
  assert.deepEqual(await second, complete);
  assert.deepEqual(f.files.status(f.actor, ticket.transferId), complete);
});

test('task admission requires a durable device pin ACK and lease cannot be consumed by another run', async t => {
  const f = fixture(t);
  const ticket = await f.files.create(f.actor, f.projectId, f.request);
  await f.files.proof(f.actor, ticket.transferId, f.proof());
  f.files.register({ kind: 'device', deviceId: f.deviceId }, ticket.transferId, f.ref());
  const clientRequestId = id(), principalId = f.actor.kind === 'user' ? f.actor.principalId : '';
  const request = { clientRequestId, deviceId: f.deviceId, fileRefs: [f.ref()] };
  const lease = await f.files.prepare(f.actor, f.projectId, request);
  assert.equal(f.commands.at(-1)!.kind, 'local.files.pin');
  f.files.authorizeLease(f.actor, f.projectId, f.deviceId, lease.leaseId, request.fileRefs, clientRequestId);
  assert.throws(() => f.files.authorizeLease(f.otherActor, f.projectId, f.deviceId, lease.leaseId, request.fileRefs, clientRequestId), code('device_input_forbidden'));
  assert.throws(() => f.files.authorizeLease(f.actor, f.projectId, f.deviceId, lease.leaseId, request.fileRefs, id()), code('device_input_forbidden'));
  const runId = id();
  f.store.transaction(() => f.files.consumeLease(lease.leaseId, runId));
  assert.throws(() => f.files.consumeLease(lease.leaseId, id()), code('device_input_conflict'));
  const same = await f.files.prepare(f.actor, f.projectId, request); assert.equal(same.leaseId, lease.leaseId);
  const retained = f.store.require<any>('device_input_lease', lease.leaseId);
  retained.lease.expiresAt = new Date(0).toISOString(); f.store.put('device_input_lease', lease.leaseId, retained);
  f.store.put('run', runId, { principalId, projectId: f.projectId, run: { phase: 'running' } });
  await f.files.reapLeases();
  assert.equal(f.commands.filter(command => command.kind === 'local.files.release').length, 0);
  f.files.authorizeLease(f.actor, f.projectId, f.deviceId, lease.leaseId, request.fileRefs, clientRequestId);
  f.store.put('run', runId, { principalId, projectId: f.projectId, run: { phase: 'terminal' } });
  await f.files.reapLeases();
  assert.equal(f.commands.filter(command => command.kind === 'local.files.release').length, 1);
  assert.throws(() => f.files.authorizeLease(f.actor, f.projectId, f.deviceId, lease.leaseId, request.fileRefs, clientRequestId), code('device_input_unprepared'));
});

test('a lost or failed device pin ACK cannot authorize model admission', async t => {
  const f = fixture(t);
  const ticket = await f.files.create(f.actor, f.projectId, f.request);
  await f.files.proof(f.actor, ticket.transferId, f.proof());
  f.files.register({ kind: 'device', deviceId: f.deviceId }, ticket.transferId, f.ref());
  const request = { clientRequestId: id(), deviceId: f.deviceId, fileRefs: [f.ref()] };
  const original = f.transport.localCommand;
  f.transport.localCommand = async (deviceId, kind, payload) => { if (kind === 'local.files.pin') throw new Error('pin ACK lost'); await original(deviceId, kind, payload); };
  await assert.rejects(f.files.prepare(f.actor, f.projectId, request), /pin ACK lost/);
  const persisted = f.store.all<any>('device_input_lease')[0]!;
  assert.throws(() => f.files.authorizeLease(f.actor, f.projectId, f.deviceId, persisted.lease.leaseId, request.fileRefs, request.clientRequestId), code('device_input_unprepared'));
  f.transport.localCommand = original;
  const recovered = await f.files.prepare(f.actor, f.projectId, request);
  assert.equal(recovered.leaseId, persisted.lease.leaseId);
  f.files.authorizeLease(f.actor, f.projectId, f.deviceId, recovered.leaseId, request.fileRefs, request.clientRequestId);
});
