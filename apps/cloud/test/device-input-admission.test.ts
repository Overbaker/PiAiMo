// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CanvasTaskArea, CanvasTaskAreaUpdate, DeviceFileBinding, DeviceFileRef, DeviceInputLease, DiscoveryResult, RunIntent } from '@aimo/contracts';
import { ContractValidationError } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash, type DeviceRecord } from '../src/auth.js';
import { LocalTransfers, type LocalTransferTransport } from '../src/local-transfers.js';
import { Artifacts } from '../src/artifacts.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { bytesHash, CloudError, id, now } from '../src/store.js';
import { ManagedPiFactory, eventually, executionResult, waitForAbort } from './support/round2.js';

const code = (expected: string) => (error: unknown) => error instanceof CloudError && error.error.code === expected;
async function fixture(t: TestContext, work?: ConstructorParameters<typeof ManagedPiFactory>[0]) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-device-admission-'));
  const factory = new ManagedPiFactory(work ?? (async (_manager, _callbacks, _context, signal) => waitForAbort(signal)));
  const options = { dataDirectory: directory, publicUrl: 'http://127.0.0.1:3000', accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('fixture') }], piFactory: factory };
  const service = new AiMoSessionService({ ...options, initialize: true });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const session = service.auth.login('owner', 'fixture'), actor = service.auth.authenticate('aimo_session=' + session.sessionId, undefined);
  const project = service.createProject(actor, 'Device input scope'), conversation = service.createConversation(actor, project.projectId, { title: 'Local input task' });
  const deviceId = id(), otherDevice = id(), connectorInstanceId = id();
  for (const device of [deviceId, otherDevice]) service.store.put('device', device, { device: { deviceId: device, ownerPrincipalId: 'owner', displayName: 'Input device', connectionState: 'online', connectorVersion: '0.1.0', observedAt: now() }, credentialHash: credentialHash('device fixture'), deviceIdentity: device } satisfies DeviceRecord);
  service.devices.supportsDeviceFileInput = () => true;
  const commands: { kind: string; payload: any }[] = [];
  const transport: LocalTransferTransport = { localDescriptor: () => ({ deviceId, connectorInstanceId, endpointUrl: 'http://127.0.0.1:45678', maxBytes: 1024 }), localCommand: async (_device, kind, payload) => { commands.push({ kind, payload }); } };
  const files = new LocalTransfers(service.store, service.auth, transport, options.publicUrl, true);
  const bytes = Buffer.from('device original');
  const ticket = await files.create(actor, project.projectId, { clientRequestId: 'file.transfer', deviceId, name: 'reference.gh', mediaType: 'application/octet-stream', contentHash: bytesHash(bytes), size: bytes.length });
  const grant = commands[0]!.payload;
  await files.proof(actor, ticket.transferId, { transferId: ticket.transferId, connectorInstanceId, proof: createHmac('sha256', grant.challengeKey).update(JSON.stringify([ticket.transferId, connectorInstanceId, grant.challengeNonce])).digest('hex') });
  const ref: DeviceFileRef = { deviceId, fileId: ticket.transferId, version: 1, contentHash: bytesHash(bytes), size: bytes.length };
  files.register({ kind: 'device', deviceId }, ticket.transferId, ref);
  const target = { kind: 'router_local' as const, deviceId };
  const intent = (lease?: DeviceInputLease, requestId = 'task.intent', refs = [ref]): RunIntent => ({ clientRequestId: requestId, intent: 'Inspect this local host input', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [], selectedTarget: target, inputDeviceFileRefs: structuredClone(refs), ...(lease ? { deviceInputLeaseId: lease.leaseId } : {}) });
  const prepare = (requestId = 'task.intent', refs = [ref]) => files.prepare(actor, project.projectId, { clientRequestId: requestId, deviceId, fileRefs: refs });
  return { service, factory, actor, project, conversation, deviceId, otherDevice, files, transport, commands, ref, target, intent, prepare };
}

test('device inputs require an acknowledged lease before synchronous task admission', async t => {
  const f = await fixture(t);
  assert.throws(() => f.service.submit(f.actor, f.conversation.conversationId, f.intent()), error => error instanceof ContractValidationError);
  let acknowledge!: () => void;
  const original = f.transport.localCommand;
  f.transport.localCommand = async (device, kind, payload) => { await original(device, kind, payload); if (kind === 'local.files.pin') await new Promise<void>(resolve => { acknowledge = resolve; }); };
  const preparation = f.prepare();
  const registry = f.service.store.all<any>('device_input_lease')[0]!;
  assert.equal(registry.acknowledged, false);
  assert.throws(() => f.service.submit(f.actor, f.conversation.conversationId, f.intent(registry.lease)), code('device_input_unprepared'));
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(f.factory.opens, 0); assert.equal(f.service.store.all('run').length, 0);
  acknowledge(); const lease = await preparation;
  const accepted = f.service.submit(f.actor, f.conversation.conversationId, f.intent(lease));
  await eventually(() => f.factory.contexts.length === 1, 'Model did not receive pinned task');
  assert.deepEqual(f.factory.contexts[0]!.authorizedArtifactRefs, []);
  assert.deepEqual(f.factory.contexts[0]!.authorizedDeviceFileRefs, [f.ref]);
  assert.deepEqual(f.factory.contexts[0]!.deviceInputMetadata, [{ fileRef: f.ref, name: 'reference.gh', mediaType: 'application/octet-stream' }]);
  assert.equal(f.service.store.require<any>('device_input_lease', lease.leaseId).runId, accepted.runId);
});

test('device lease scope, immutable bytes and old reader capability are checked before Pi', async t => {
  const f = await fixture(t), lease = await f.prepare();
  assert.throws(() => f.service.submit(f.actor, f.conversation.conversationId, { ...f.intent(lease), selectedTarget: { kind: 'router_local', deviceId: f.otherDevice } }), code('device_input_forbidden'));
  assert.throws(() => f.service.submit(f.actor, f.conversation.conversationId, f.intent(lease, 'another.intent')), code('device_input_forbidden'));
  assert.throws(() => f.service.submit(f.actor, f.conversation.conversationId, f.intent(lease, 'task.intent', [{ ...f.ref, contentHash: 'sha256:' + 'a'.repeat(64) }])), code('device_input_forbidden'));
  f.service.devices.supportsDeviceFileInput = () => false;
  assert.throws(() => f.service.submit(f.actor, f.conversation.conversationId, f.intent(lease)), code('connector_update_required'));
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(f.factory.opens, 0); assert.equal(f.service.store.all('run').length, 0);
});

test('accepted device inputs stay immutable, reconcile double submit and cannot masquerade as cloud artifacts', async t => {
  const f = await fixture(t), lease = await f.prepare(), intent = f.intent(lease), original = structuredClone(intent);
  const first = f.service.submit(f.actor, f.conversation.conversationId, intent);
  const duplicate = f.service.submit(f.actor, f.conversation.conversationId, structuredClone(intent));
  assert.equal(duplicate.runId, first.runId); assert.equal(f.service.store.all('run').length, 1);
  intent.inputDeviceFileRefs![0]!.size++;
  const run = f.service.store.require<any>('run', first.runId);
  assert.deepEqual(run.run.frozenDeviceFileRefs, [f.ref]); assert.deepEqual(run.run.frozenInput.inputDeviceFileRefs, [f.ref]);
  const row = f.service.store.require<any>('device_input_lease', lease.leaseId); row.lease.expiresAt = new Date(0).toISOString(); f.service.store.put('device_input_lease', lease.leaseId, row);
  assert.equal(f.service.submit(f.actor, f.conversation.conversationId, original).runId, first.runId);
  assert.throws(() => (f.service as any).authorizedRunArtifact(run, { artifactId: f.ref.fileId, version: f.ref.version }), code('device_file_cloud_sync_required'));
  await eventually(() => f.factory.contexts.length === 1, 'Accepted task did not run'); assert.equal(f.factory.opens, 1);
});

test('a failed task write rolls back lease consumption and leaves the prepared source usable', async t => {
  const f = await fixture(t), lease = await f.prepare(), put = f.service.store.put.bind(f.service.store);
  f.service.store.put = (bucket, key, value) => { if (bucket === 'run') throw new Error('fault at task commit'); put(bucket, key, value); };
  try { assert.throws(() => f.service.submit(f.actor, f.conversation.conversationId, f.intent(lease)), /fault at task commit/); }
  finally { f.service.store.put = put; }
  assert.equal(f.service.store.require<any>('device_input_lease', lease.leaseId).runId, undefined);
  assert.equal(f.service.store.all('run').length, 0);
  assert.doesNotThrow(() => f.service.submit(f.actor, f.conversation.conversationId, f.intent(lease)));
});

function changes(area: CanvasTaskArea): CanvasTaskAreaUpdate {
  const { areaId: _a, projectId: _p, boardId: _b, revision, boardRevision, createdAt: _c, updatedAt: _u, ...fields } = area;
  return { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision };
}
test('canvas device metadata and chosen target stay explicit and freeze the saved selection', async t => {
  const f = await fixture(t), areas = new CanvasTaskAreas(f.service);
  const area = areas.create(f.actor, f.project.projectId, { boardId: f.project.defaultBoardId, expectedBoardRevision: 0, title: 'Device draft', clientRequestId: 'area' });
  const metadata = f.files.describeInput('owner', f.project.projectId, f.deviceId, f.ref);
  assert.throws(() => areas.update(f.actor, area.areaId, { ...changes(area), draft: { intent: 'Local task', references: [], selectedTarget: f.target, deviceFiles: [{ ...metadata, name: 'fake.gh' }] } }), code('canvas_device_input_changed'));
  const saved = areas.update(f.actor, area.areaId, { ...changes(area), draft: { intent: 'Local task', references: [], selectedTarget: f.target, deviceFiles: [metadata] } });
  const lease = await f.prepare(), intent = { ...f.intent(lease), expectedBoardRevision: saved.boardRevision };
  const action = { clientRequestId: intent.clientRequestId, conversationId: f.conversation.conversationId, expectedAreaRevision: saved.revision, expectedWorkingSetRevision: f.service.getWorkingSet(f.actor, f.conversation.conversationId).revision, intent };
  assert.throws(() => areas.submit(f.actor, saved.areaId, { ...action, intent: { ...intent, inputDeviceFileRefs: [] } }), error => error instanceof CloudError && error.status === 400);
  assert.throws(() => areas.submit(f.actor, saved.areaId, { ...action, intent: { ...intent, selectedTarget: { kind: 'router_local', deviceId: f.otherDevice } } }), code('canvas_inputs_changed'));
  const accepted = areas.submit(f.actor, saved.areaId, action);
  assert.deepEqual(f.service.store.require<any>('run', accepted.receipt.runId).run.frozenDeviceFileRefs, [f.ref]);
  assert.equal(areas.submit(f.actor, saved.areaId, action).receipt.runId, accepted.receipt.runId);
});

test('model execution binds only frozen device files into declared operation file slots', async t => {
  let f!: Awaited<ReturnType<typeof fixture>>, submitted: any[] = [], checked = false, unselected!: DeviceFileRef;
  f = await fixture(t, async (_manager, callbacks) => {
    const operation = { kind: 'operation' as const, name: 'read_registered_input', version: '1.0.0', parameters: { FilePath: 'registered-input', Label: 'x' } };
    const binding: DeviceFileBinding = { slot: { kind: 'parameter', pointer: '/FilePath' }, fileRef: f.ref };
    await assert.rejects(callbacks.execute('undeclared-slot', operation, [], undefined, undefined, undefined, undefined, false, [{ ...binding, slot: { kind: 'parameter', pointer: '/Label' } }]), code('file_binding_forbidden'));
    await assert.rejects(callbacks.execute('unselected-file', operation, [], undefined, undefined, undefined, undefined, false, [{ ...binding, fileRef: unselected }]), code('device_file_forbidden'));
    assert.equal(submitted.length, 0, 'neither an undeclared slot nor a registered but unselected file may reach the host');
    await callbacks.execute('local-host-input', operation, [], undefined, undefined, undefined, undefined, false, [binding]);
    await callbacks.execute('local-host-input', operation, [], undefined, undefined, undefined, undefined, false, [binding]);
    assert.equal(submitted.length, 1); assert.deepEqual(submitted[0]!.deviceFileBindings, [binding]);
    await assert.rejects(callbacks.execute('local-host-input', operation, [], undefined, undefined, undefined, undefined, false, []), code('tool_call_conflict'));
    checked = true; await callbacks.complete('Verified local input host read.', []);
  });
  const unused = await f.files.create(f.actor, f.project.projectId, { clientRequestId: 'unused.file', deviceId: f.deviceId, name: 'unused.gh', mediaType: 'application/octet-stream', contentHash: f.ref.contentHash, size: f.ref.size });
  const unusedGrant = f.service.store.require<any>('local_transfer', unused.transferId).grant;
  await f.files.proof(f.actor, unused.transferId, { transferId: unused.transferId, connectorInstanceId: unusedGrant.connectorInstanceId, proof: createHmac('sha256', unusedGrant.challengeKey).update(JSON.stringify([unused.transferId, unusedGrant.connectorInstanceId, unusedGrant.challengeNonce])).digest('hex') });
  unselected = { ...f.ref, fileId: unused.transferId };
  f.files.register({ kind: 'device', deviceId: f.deviceId }, unused.transferId, unselected);
  const discovery: DiscoveryResult = { targets: { deviceId: f.deviceId, observedAt: now(), completeness: 'complete', targets: [] }, capabilities: { deviceId: f.deviceId, observedAt: now(), completeness: 'complete', catalogHash: bytesHash(Buffer.from('local file test')), routerStatus: 'Ready', hostStatus: 'NotAdvertised', supportsHostContinuation: false, codeLanes: [], operations: [{ name: 'read_registered_input', version: '1.0.0', source: 'router', targetKind: 'Any', scope: 'Host', description: 'Read the registered local input', mutability: 'read_only', fileParameterPointers: ['/FilePath'], parameterSchema: { type: 'object', properties: { FilePath: { type: 'string' }, Label: { type: 'string' } }, required: ['FilePath', 'Label'], additionalProperties: false } }] } };
  f.service.devices.discover = async () => discovery; f.service.devices.observed = () => discovery;
  f.service.devices.submit = execution => { submitted.push(structuredClone(execution.submit)); execution.result = executionResult(execution.submit.executionId); execution.snapshot = execution.result.snapshot; f.service.store.put('execution', execution.submit.executionId, execution); (f.service as any).executionChanged(execution); };
  f.service.devices.wait = async executionId => f.service.store.require<any>('execution', executionId).result;
  const lease = await f.prepare(), accepted = f.service.submit(f.actor, f.conversation.conversationId, f.intent(lease));
  await eventually(() => f.service.store.require<any>('run', accepted.runId).run.phase === 'terminal', 'Device binding model task did not finish');
  const run = f.service.store.require<any>('run', accepted.runId); assert.equal(run.run.outcome, 'succeeded', JSON.stringify(run.run.error)); assert.equal(checked, true);
  assert.equal(f.service.store.all('artifact').length, 0); assert.equal(f.service.store.all('upload').length, 0);
});

test('a target answer cannot redirect a pinned task to another authorized device', async t => {
  let f!: Awaited<ReturnType<typeof fixture>>;
  f = await fixture(t, async (_manager, callbacks, _context, signal) => {
    await callbacks.requestInput([{ questionId: 'execution', kind: 'target', prompt: 'Select the execution target.', required: true, targets: [f.target, { kind: 'router_local', deviceId: f.otherDevice }] }], signal);
    await callbacks.complete('Verified unchanged execution device.', []);
  });
  const lease = await f.prepare(), accepted = f.service.submit(f.actor, f.conversation.conversationId, f.intent(lease));
  await eventually(() => f.service.store.require<any>('run', accepted.runId).run.phase === 'waiting_input', 'Task did not ask for target');
  const run = f.service.store.require<any>('run', accepted.runId).run, input = run.inputRequest;
  const response = { clientRequestId: 'target.response', inputRequestId: input.inputRequestId, inputRevision: input.inputRevision, answers: [{ questionId: 'execution', kind: 'target' as const, target: { kind: 'router_local' as const, deviceId: f.otherDevice } }] };
  assert.throws(() => f.service.answer(f.actor, accepted.runId, response), code('device_file_device_conflict'));
  assert.deepEqual(f.service.store.require<any>('run', accepted.runId).run.selectedTarget, f.target);
  assert.equal(f.service.store.all('input_answer').length, 0);
  f.service.answer(f.actor, accepted.runId, { ...response, answers: [{ questionId: 'execution', kind: 'target', target: f.target }] });
  await eventually(() => f.service.store.require<any>('run', accepted.runId).run.phase === 'terminal', 'Same-device answer did not complete');
  assert.equal(f.service.store.require<any>('run', accepted.runId).run.outcome, 'succeeded');
});

test('saved operation parameter programs forward explicit leased device bindings without opening a model', async t => {
  const f = await fixture(t), submissions: any[] = [];
  const authoring = new Artifacts(f.service.store, f.service.auth, 'http://127.0.0.1', () => {});
  const operation = { name: 'read_registered_input', version: '1.0.0', source: 'router' as const, targetKind: 'Any' as const, scope: 'Host' as const, description: 'Read one registered input', mutability: 'read_only' as const, fileParameterPointers: ['/FilePath'], parameterSchema: { type: 'object', properties: { FilePath: { type: 'string' } }, required: ['FilePath'], additionalProperties: false } };
  const discovery: DiscoveryResult = { targets: { deviceId: f.deviceId, observedAt: now(), completeness: 'complete', targets: [] }, capabilities: { deviceId: f.deviceId, observedAt: now(), completeness: 'complete', catalogHash: bytesHash(Buffer.from('parameter-device')), routerStatus: 'Ready', hostStatus: 'NotAdvertised', supportsHostContinuation: false, codeLanes: [], operations: [operation] } };
  f.service.devices.discover = async () => discovery; f.service.devices.observed = () => discovery;
  f.service.devices.submit = execution => { submissions.push(structuredClone(execution.submit)); execution.result = executionResult(execution.submit.executionId); execution.snapshot = execution.result.snapshot; f.service.store.put('execution', execution.submit.executionId, execution); (f.service as any).executionChanged(execution); };
  f.service.devices.wait = async executionId => f.service.store.require<any>('execution', executionId).result;
  const binding: DeviceFileBinding = { slot: { kind: 'parameter', pointer: '/FilePath' }, fileRef: f.ref };
  const program = { schemaVersion: 'aimo/parameter-program/v1', title: 'Explicit local operation', execution: { kind: 'operation', name: operation.name, version: operation.version, baseParameters: { FilePath: 'registered-input' } }, parameters: [], values: {}, inputBindings: [], deviceFileBindings: [binding] };
  const programRef = authoring.createManaged(f.project.projectId, 'program-origin', 'local-program.json', JSON.stringify(program), 'json', 'application/vnd.aimo.parameter-program+json');
  assert.throws(() => f.service.submit(f.actor, f.conversation.conversationId, { clientRequestId: 'missing.dependency', intent: 'Inspect this local host input', boardId: f.project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [], selectedTarget: f.target, programArtifactRef: programRef }), code('device_input_dependencies_missing'));
  const invalid = authoring.createManaged(f.project.projectId, 'program-origin', 'wrong-slot.json', JSON.stringify({ ...program, deviceFileBindings: [{ ...binding, slot: { kind: 'parameter', pointer: '/WrongPath' } }] }), 'json', 'application/vnd.aimo.parameter-program+json');
  const lease = await f.prepare();
  assert.throws(() => f.service.submit(f.actor, f.conversation.conversationId, { ...f.intent(lease), programArtifactRef: invalid }), code('file_binding_forbidden'));
  const accepted = f.service.submit(f.actor, f.conversation.conversationId, { ...f.intent(lease), programArtifactRef: programRef });
  await eventually(() => f.service.store.require<any>('run', accepted.runId).run.phase === 'terminal', 'Device parameter operation did not finish');
  const run = f.service.store.require<any>('run', accepted.runId); assert.equal(run.run.outcome, 'succeeded', JSON.stringify(run.run.error));
  assert.equal(f.factory.opens, 0); assert.equal(submissions.length, 1); assert.deepEqual(submissions[0]!.deviceFileBindings, [binding]);
  assert.deepEqual(run.run.frozenDeviceFileRefs, [f.ref]); assert.equal(f.service.store.all('upload').length, 0);
});

test('parameter programs without explicit operation slots refuse selected device originals before acceptance', async t => {
  const f = await fixture(t), lease = await f.prepare();
  const authoring = new Artifacts(f.service.store, f.service.auth, 'http://127.0.0.1', () => {});
  const operation = { schemaVersion: 'aimo/parameter-program/v1', title: 'Unbound local operation', execution: { kind: 'operation', name: 'read_registered_input', version: '1.0.0', baseParameters: { FilePath: 'unbound' } }, parameters: [], values: {}, inputBindings: [] };
  const operationRef = authoring.createManaged(f.project.projectId, 'program-origin', 'unbound.json', JSON.stringify(operation), 'json', 'application/vnd.aimo.parameter-program+json');
  assert.throws(() => f.service.submit(f.actor, f.conversation.conversationId, { ...f.intent(lease), programArtifactRef: operationRef }), code('device_file_cloud_sync_required'));
  const template = authoring.createCode(f.project.projectId, 'program-origin', 'simple.cs', 'return 1;');
  const codeProgram = { ...operation, execution: { kind: 'code', lane: 'CSharpCode', templateRef: template } };
  const codeRef = authoring.createManaged(f.project.projectId, 'program-origin', 'unsupported-code.json', JSON.stringify(codeProgram), 'json', 'application/vnd.aimo.parameter-program+json');
  assert.throws(() => f.service.submit(f.actor, f.conversation.conversationId, { ...f.intent(lease), programArtifactRef: codeRef }), code('device_file_cloud_sync_required'));
  assert.equal(f.service.store.all('run').length, 0); assert.equal(f.factory.opens, 0); assert.equal(f.service.store.all('execution').length, 0);
});
