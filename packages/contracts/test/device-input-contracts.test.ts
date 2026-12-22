// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertContract, assertResponse, routeRegistry } from '../src/index.js';
const fileRef = { deviceId: 'device.one', fileId: 'file.one', version: 1, contentHash: 'sha256:' + 'a'.repeat(64), size: 123 };
const intent = { clientRequestId: 'task.one', intent: 'Use the selected local host input.', boardId: 'board.one', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [], selectedTarget: { kind: 'router_local', deviceId: fileRef.deviceId }, inputDeviceFileRefs: [fileRef], deviceInputLeaseId: 'lease.one' };

test('device task inputs require a preparation lease while legacy cloud tasks remain valid', () => {
  assert.doesNotThrow(() => assertContract('RunIntent', intent));
  const { inputDeviceFileRefs: _refs, deviceInputLeaseId: _lease, ...legacy } = intent;
  assert.doesNotThrow(() => assertContract('RunIntent', legacy));
  assert.doesNotThrow(() => assertContract('RunIntent', { ...legacy, inputDeviceFileRefs: [] }));
  assert.throws(() => assertContract('RunIntent', { ...legacy, inputDeviceFileRefs: [fileRef] }));
  assert.throws(() => assertContract('RunIntent', { ...legacy, deviceInputLeaseId: 'lease.one' }));
  assert.throws(() => assertContract('RunIntent', { ...intent, inputDeviceFileRefs: [] }));
  assert.throws(() => assertContract('RunIntent', { ...intent, inputDeviceFileRefs: [fileRef, fileRef] }));
  assert.throws(() => assertContract('RunIntent', { ...legacy, inputArtifactRefs: [fileRef] }));
});

test('preparation and lease responses carry a bounded unique immutable file set', () => {
  const preparation = { clientRequestId: 'task.one', deviceId: fileRef.deviceId, fileRefs: [fileRef] };
  const lease = { leaseId: 'lease.one', projectId: 'project.one', deviceId: fileRef.deviceId, fileRefs: [fileRef], expiresAt: '2026-10-06T12:00:00.000Z' };
  assert.doesNotThrow(() => assertContract('DeviceInputPrepare', preparation));
  assert.doesNotThrow(() => assertResponse('DeviceInputLease', { ...lease, futureTelemetry: true }));
  assert.throws(() => assertContract('DeviceInputPrepare', { ...preparation, fileRefs: [] }));
  assert.throws(() => assertContract('DeviceInputPrepare', { ...preparation, fileRefs: [fileRef, fileRef] }));
  assert.throws(() => assertContract('DeviceInputPrepare', { ...preparation, path: 'D:\\private\\file.gh' }));
  const route = routeRegistry.find(value => value.operationId === 'prepareDeviceInputs');
  assert.equal(route?.path, '/api/v1/projects/{id}/device-inputs/prepare'); assert.equal(route?.auth, 'session');
});

test('lease pin and release are strict Cloud commands and an acknowledgement can carry response additions', () => {
  const envelope = { schemaVersion: 'aimo/v1', commandId: 'command.one', connectionEpoch: 'epoch.one', sentAt: '2026-10-06T12:00:00.000Z' };
  const pin = { leaseId: 'lease.one', principalId: 'owner', projectId: 'project.one', deviceId: fileRef.deviceId, fileRefs: [fileRef] };
  for (const [kind, payload] of [['local.files.pin', pin], ['local.files.release', { leaseId: pin.leaseId }]] as const) {
    assert.doesNotThrow(() => assertResponse('DeviceEnvelope', { ...envelope, kind, payload }));
    assert.throws(() => assertResponse('DeviceEnvelope', { ...envelope, kind, payload, untrustedAddition: true }));
  }
  assert.doesNotThrow(() => assertResponse('DeviceEnvelope', { ...envelope, kind: 'local.files.pinned', payload: { leaseId: pin.leaseId }, futureTelemetry: true }));
});

test('run projection verifies frozen device inputs and preserves legacy fixture compatibility', () => {
  const fixtures = JSON.parse(readFileSync(new URL('../protocol/fixtures.json', import.meta.url), 'utf8'));
  const legacy = fixtures.valid.find((entry: any) => entry.schema === 'RunIntent')!.value;
  const base = { runId: 'run.one', conversationId: 'conversation.one', phase: 'accepted', outcome: null, acceptedAt: '2026-10-06T12:00:00.000Z', revision: 0, eventCursor: 1, frozenInput: legacy, frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: true, executions: [] } };
  assert.doesNotThrow(() => assertContract('Run', base));
  const candidate = { ...base, frozenInput: intent, frozenDeviceFileRefs: [fileRef], selectedTarget: intent.selectedTarget };
  assert.doesNotThrow(() => assertContract('Run', candidate));
  assert.throws(() => assertContract('Run', { ...candidate, frozenDeviceFileRefs: [{ ...fileRef, size: 124 }] }), /Frozen device inputs/);
  assert.throws(() => assertContract('Run', { ...candidate, selectedTarget: { ...intent.selectedTarget, deviceId: 'device.other' } }), /selected task device/);
  const { frozenDeviceFileRefs: _refs, ...unfrozen } = candidate;
  assert.throws(() => assertContract('Run', unfrozen));
});

test('device draft metadata is separate from cloud references and carries an explicit target', () => {
  assert.doesNotThrow(() => assertContract('CanvasAreaDraft', { intent: 'Device task', references: [], selectedTarget: intent.selectedTarget, deviceFiles: [{ fileRef, name: 'selected.gh', mediaType: 'application/octet-stream' }] }));
  assert.throws(() => assertContract('CanvasAreaDraft', { intent: 'Device task', references: [{ artifactRef: fileRef }] }));
});

test('saved device bindings are explicit operation slots and cannot enter a code program or overlap cloud inputs', async () => {
  const { validateProgram } = await import('../src/index.js');
  const binding = { slot: { kind: 'parameter', pointer: '/FilePath' }, fileRef };
  const program = { schemaVersion: 'aimo/parameter-program/v1', title: 'Local operation', execution: { kind: 'operation', name: 'read_input', version: '1.0.0', baseParameters: { FilePath: 'registered-input' } }, parameters: [], values: {}, inputBindings: [], deviceFileBindings: [binding] };
  assert.doesNotThrow(() => validateProgram(program));
  assert.throws(() => validateProgram({ ...program, execution: { kind: 'code', lane: 'CSharpCode', templateRef: { artifactId: 'template', version: 1 } } }));
  assert.throws(() => validateProgram({ ...program, deviceFileBindings: [binding, binding] }), /同一个文件参数/);
  assert.throws(() => validateProgram({ ...program, inputBindings: [{ slot: binding.slot, artifactRef: { artifactId: 'cloud.file', version: 1 } }] }), /同一个文件参数/);
  assert.throws(() => validateProgram({ ...program, deviceFileBindings: [{ ...binding, slot: { ...binding.slot, stepIndex: 0 } }] }), /单个 operation/);
});
