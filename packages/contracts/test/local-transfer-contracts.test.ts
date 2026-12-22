// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertContract, assertResponse, executionDigest, routeRegistry } from '../src/index.js';
import type { DeviceFileBinding, DeviceFileRef, ExecutionSubmit, LocalTransferGrant } from '../src/index.js';

const hash = 'sha256:' + 'a'.repeat(64);
const fileRef: DeviceFileRef = { deviceId: 'device.one', fileId: 'local.file.one', version: 1, contentHash: hash, size: 123 };
const descriptor = { deviceId: fileRef.deviceId, connectorInstanceId: 'instance.one', endpointUrl: 'http://127.0.0.1:45678', maxBytes: 1024 };
const ticket = { transferId: 'transfer.one', descriptor, challengeNonce: 'n'.repeat(43), uploadToken: 't'.repeat(43), expiresAt: '2026-10-06T12:30:00.000Z' };
const grant: LocalTransferGrant = { transferId: ticket.transferId, principalId: 'owner', projectId: 'project.one', deviceId: descriptor.deviceId, connectorInstanceId: descriptor.connectorInstanceId, origin: 'https://aimo.example.com', name: 'model.gh', mediaType: 'application/octet-stream', size: fileRef.size, contentHash: hash, expiresAt: ticket.expiresAt, challengeNonce: ticket.challengeNonce, challengeKey: 'k'.repeat(43), uploadToken: ticket.uploadToken };
const binding: DeviceFileBinding = { slot: { kind: 'parameter', pointer: '/FilePath' }, fileRef };
const submit = (): ExecutionSubmit => ({ executionId: 'execution.one', runId: 'run.one', conversationId: 'conversation.one', agentId: 'agent.one', requestDigest: 'sha256:' + '0'.repeat(64), deadlineUtc: '2026-10-06T12:10:00.000Z', projectId: 'project.one', target: { kind: 'router_local', deviceId: 'device.one' }, operationOrCode: { kind: 'operation', name: 'inspect_gh_archive', version: '1.0.0', parameters: {} }, inputBindings: [] });

test('local-transfer contracts expose exact control identities without substituting cloud artifacts', () => {
  assert.doesNotThrow(() => assertContract('LocalTransferGrant', grant));
  assert.doesNotThrow(() => assertContract('LocalTransferTicket', ticket));
  assert.doesNotThrow(() => assertContract('LocalTransferStatus', { transferId: ticket.transferId, state: 'pending', ticket }));
  assert.doesNotThrow(() => assertContract('LocalTransferStatus', { transferId: ticket.transferId, state: 'completed', ticket, fileRef }));
  assert.throws(() => assertContract('ArtifactRef', fileRef));
  assert.throws(() => assertContract('LocalTransferStatus', { transferId: ticket.transferId, state: 'completed', ticket }));
  assert.throws(() => assertContract('LocalTransferStatus', { transferId: ticket.transferId, state: 'pending', ticket, fileRef }));
  for (const endpointUrl of ['http://localhost:45678', 'http://192.168.1.3:45678', 'https://127.0.0.1:45678', 'http://127.0.0.1:45678/path']) assert.throws(() => assertContract('LocalTransferDescriptor', { ...descriptor, endpointUrl }));
  assert.throws(() => assertContract('LocalTransferProof', { transferId: 'transfer.one', connectorInstanceId: 'instance.one', proof: 'sha256:' + 'a'.repeat(64) }));
});

test('old Connector hello fixtures remain valid while direct-file capability is optional', () => {
  const fixtures = JSON.parse(readFileSync(new URL('../protocol/fixtures.json', import.meta.url), 'utf8'));
  const hello = fixtures.valid.find((entry: any) => entry.schema === 'ConnectorHello');
  assert.ok(hello, 'canonical old Connector hello fixture');
  assert.doesNotThrow(() => assertContract('ConnectorHello', hello.value));
  assert.doesNotThrow(() => assertContract('ConnectorHello', { ...hello.value, localTransfer: descriptor, capabilities: { ...hello.value.capabilities, supportsLocalFileTransfer: true, supportsDeviceFileInput: true } }));
  assert.doesNotThrow(() => assertContract('ConnectorHello', { ...hello.value, capabilities: { ...hello.value.capabilities, supportsLocalFileTransfer: false, supportsDeviceFileInput: true } }));
});

test('grant install, authorize and revoke remain strict command envelopes under response parsing', () => {
  for (const [kind, payload] of [['local.transfer.install', grant], ['local.transfer.authorize', { transferId: 'transfer.one' }], ['local.transfer.revoke', { transferId: 'transfer.one' }]] as const) {
    const envelope = { schemaVersion: 'aimo/v1', commandId: 'command.one', connectionEpoch: 'epoch.one', kind, sentAt: '2026-10-06T12:00:00.000Z', payload };
    assert.doesNotThrow(() => assertResponse('DeviceEnvelope', envelope));
    assert.throws(() => assertResponse('DeviceEnvelope', { ...envelope, unsignedAddition: true }));
    assert.throws(() => assertResponse('DeviceEnvelope', { ...envelope, payload: { ...payload, unsignedAddition: true } }));
  }
  const ready = { schemaVersion: 'aimo/v1', commandId: 'command.one', connectionEpoch: 'epoch.one', kind: 'local.transfer.ready', sentAt: '2026-10-06T12:00:00.000Z', payload: { transferId: 'transfer.one' } };
  assert.doesNotThrow(() => assertResponse('DeviceEnvelope', { ...ready, optionalTelemetry: { queued: true } }));
});

test('device file bindings freeze their identity and reject collisions, wrong devices and unsupported steps', async () => {
  const first = { ...submit(), deviceFileBindings: [binding] };
  assert.doesNotThrow(() => assertContract('ExecutionSubmit', first));
  const digest = await executionDigest(first);
  assert.notEqual(await executionDigest({ ...first, deviceFileBindings: [{ ...binding, fileRef: { ...fileRef, version: 2 } }] }), digest);
  assert.notEqual(await executionDigest({ ...first, deviceFileBindings: [{ ...binding, fileRef: { ...fileRef, contentHash: 'sha256:' + 'b'.repeat(64) } }] }), digest);
  assert.throws(() => assertContract('ExecutionSubmit', { ...first, deviceFileBindings: [binding, binding] }), /exactly one/);
  assert.throws(() => assertContract('ExecutionSubmit', { ...first, deviceFileBindings: [{ ...binding, fileRef: { ...fileRef, deviceId: 'device.other' } }] }), /target device/);
  assert.throws(() => assertContract('ExecutionSubmit', { ...first, inputBindings: [{ slot: binding.slot, artifactRef: { artifactId: 'artifact.one', version: 1 } }] }), /exactly one/);
  assert.throws(() => assertContract('ExecutionSubmit', { ...first, deviceFileBindings: [{ ...binding, slot: { ...binding.slot, stepIndex: 0 } }] }), /sequence/);
  assert.throws(() => assertContract('ExecutionSubmit', { ...first, deviceFileBindings: [{ ...binding, slot: { kind: 'code' } }] }));
  const sequence = { ...first, target: { kind: 'host_selector', deviceId: 'device.one', hostInstanceId: '12d5c0a1-3c8b-49f9-8d50-f9846974cf00', targetKind: 'Grasshopper', scope: 'Host' }, operationOrCode: { kind: 'sequence', steps: [first.operationOrCode], onFailure: 'Abort' }, deviceFileBindings: [{ ...binding, slot: { ...binding.slot, stepIndex: 0 } }] };
  assert.doesNotThrow(() => assertContract('ExecutionSubmit', sequence));
  assert.throws(() => assertContract('ExecutionSubmit', { ...sequence, deviceFileBindings: [binding] }), /existing operation step/);
  assert.throws(() => assertContract('ExecutionSubmit', { ...sequence, deviceFileBindings: [{ ...binding, slot: { ...binding.slot, stepIndex: 1 } }] }), /existing operation step/);
});

test('intent recovery and local-transfer routes bind canonical authorization schemas', () => {
  const recovery = routeRegistry.find(route => route.operationId === 'getUploadIntent');
  assert.equal(recovery?.path, '/api/v1/projects/{id}/upload-intents/{intentId}');
  assert.equal(recovery?.auth, 'sessionOrDevice'); assert.equal(recovery?.responseSchema, 'UploadIntentStatus');
  const register = routeRegistry.find(route => route.operationId === 'registerLocalTransfer');
  assert.equal(register?.path, '/connector/v1/local-transfers/{id}/register');
  assert.equal(register?.auth, 'sessionOrDevice'); assert.equal(register?.requestSchema, 'LocalTransferRegister');
  for (const operation of ['getLocalTransferEndpoint', 'createLocalTransfer', 'getLocalTransfer', 'verifyLocalTransferProof']) assert.equal(routeRegistry.find(route => route.operationId === operation)?.auth, 'session');
});
