// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import type { Actor, DeviceRecord } from '../src/auth.js';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { CloudHttp } from '../src/http.js';
import { CloudError, Store, bytesHash, digest, id, now } from '../src/store.js';
import { normalizeDevice, ownershipPlan, applyOwnership } from '../src/device-ownership.js';
import { actor, account, serviceAt, newTask, connectedDevice, eventually, executionResult, ManagedPiFactory, call } from './support/round2.js';
import { assertContract, type DeviceList } from '@aimo/contracts';

const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const pair = (service: ReturnType<typeof serviceAt>, owner = actor.principalId) => {
  const ticket = service.devices.pairing(owner, 'Owner PC');
  return service.devices.pair({ ...ticket, deviceIdentity: id(), connectorInstanceId: id(), connectorVersion: '0.1.0' });
};

test('account list works without a project, across sessions and projects; teammates cannot discover, revoke or reuse targets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aimo-owned-http-')); const service = serviceAt(dir, new ManagedPiFactory(), true);
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); await http.listen(0);
  const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const login = (name = 'round2') => service.auth.login(name, 'round2-test-only');
  const first = login(); const second = login(); const other = login('other');
  const request = async (path: string, session = first, method = 'GET', body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { Cookie: 'aimo_session=' + session.sessionId, 'X-CSRF-Token': session.session.csrfToken, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, value: res.status === 204 ? null : await res.json() as any };
  };
  try {
    const ticket = await request('/api/v1/device-pairings', first, 'POST', { displayName: 'Owner PC' }); assert.equal(ticket.status, 201);
    const credentials = service.devices.pair({ pairingId: ticket.value.pairingId, pairingCode: ticket.value.pairingCode, deviceIdentity: id(), connectorInstanceId: id(), connectorVersion: '0.1.0' });
    const devices = (await request('/api/v1/devices')).value.devices;
    assert.equal(devices[0].ownerPrincipalId, actor.principalId); assert.equal(devices[0].connectionState, 'offline'); assert.equal('projectId' in devices[0], false);
    assert.deepEqual((await request('/api/v1/devices', second)).value.devices, devices);
    const p = newTask(service); const q = newTask(service);
    for (const task of [p, q]) assert.deepEqual((await request('/api/v1/devices?projectId=' + task.project.projectId, second)).value.devices, devices);
    service.auth.grant('other', p.project.projectId);
    assert.deepEqual((await request('/api/v1/devices?projectId=' + p.project.projectId, other)).value.devices, []);
    assert.equal((await request('/api/v1/devices/' + credentials.deviceId + '/targets?projectId=' + p.project.projectId, other)).status, 403);
    assert.equal((await request('/api/v1/devices/' + credentials.deviceId, other, 'DELETE')).status, 403);
    const target = { kind: 'router_local' as const, deviceId: credentials.deviceId };
    const conversation = service.createConversation(actor, p.project.projectId, { title: 'Shared target', selectedTarget: target });
    const teammate: Actor = { kind: 'user', principalId: 'other', sessionId: '', csrfToken: '' };
    assert.throws(() => service.submit(teammate, conversation.conversationId, p.intent), denied('device_forbidden'));
    service.store.delete('membership', actor.principalId + ':' + p.project.projectId);
    assert.equal((await request('/api/v1/devices?projectId=' + p.project.projectId)).status, 403);
    assert.equal((await request('/api/v1/devices?projectId=' + q.project.projectId)).value.devices.length, 1);
    assert.equal((await request('/api/v1/devices/' + credentials.deviceId, first, 'DELETE')).status, 204);
    assert.equal((await request('/api/v1/devices')).value.devices[0].connectionState, 'revoked');
    assert.equal((await request('/api/v1/projects/' + q.project.projectId + '/device-pairings', first, 'POST', { displayName: 'Old client' })).status, 404);
  } finally { await http.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('one authenticated Connector executes in two projects and a later project without re-pairing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aimo-owned-execute-')); const dispatched: string[] = [];
  const factory = new ManagedPiFactory(async (_manager, callbacks) => { await callbacks.execute(id(), call, []); await callbacks.complete('Verified execution.', []); });
  const service = serviceAt(dir, factory, true); const p = newTask(service);
  const peer = await connectedDevice(service, p.project.projectId, (submit, reply) => { dispatched.push(submit.projectId); reply(executionResult(submit.executionId)); });
  try {
    for (const task of [p, newTask(service), newTask(service)]) {
      const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, selectedTarget: { kind: 'router_local', deviceId: peer.credentials.deviceId } });
      await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'Cross-project run did not finish');
      assert.equal(service.getRun(actor, receipt.runId).run.outcome, 'succeeded');
      assert.equal(dispatched.at(-1), task.project.projectId);
    }
    assert.equal(dispatched.length, 3); assert.equal(service.devices.list(actor.principalId).length, 1);
    // The path-input capability is the live connection's: this Connector did not advertise it.
    assert.equal(assertContract<DeviceList>('DeviceList', { devices: service.devices.list(actor.principalId) }).devices[0]!.supportsDevicePathInput, false);
  } finally { await peer.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('dispatch rechecks membership; device input tickets expire with authorization but assigned output recovery survives revocation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aimo-owned-artifacts-')); const service = serviceAt(dir, new ManagedPiFactory(), true);
  try {
    const task = newTask(service); const credentials = pair(service); const deviceActor = service.auth.device(credentials.deviceCredential);
    const receipt = service.submit(actor, task.conversation.conversationId, task.intent);
    await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'Preparation run');
    const input = service.artifacts.createManaged(task.project.projectId, receipt.runId, 'input.txt', 'input', 'file', 'text/plain');
    const otherInput = service.artifacts.createManaged(task.project.projectId, receipt.runId, 'unassigned.txt', 'private', 'file', 'text/plain');
    const executionId = id();
    const execution: ExecutionRecord = { submit: { executionId, runId: receipt.runId, projectId: task.project.projectId, conversationId: task.conversation.conversationId, agentId: id(), target: { kind: 'router_local', deviceId: credentials.deviceId }, operationOrCode: call, inputBindings: [{ artifactRef: input, slot: { kind: 'parameter', pointer: '/file' } }], requestDigest: digest([]), deadlineUtc: new Date(Date.now() + 60000).toISOString() }, snapshot: { ...executionResult(executionId).snapshot, outcome: 'unknown', dispatchState: 'dispatch_intent', resultCompleteness: 'pending' }, sent: true, cancelRequested: false, toolCallId: id(), toolDigest: digest([]) };
    service.store.put('execution', executionId, execution);
    const download = service.artifacts.ticket(deviceActor, input);
    assert.throws(() => service.artifacts.ticket(deviceActor, otherInput), denied('artifact_forbidden'));
    assert.throws(() => service.auth.authorize(deviceActor, task.project.projectId), denied('execution_required'));
    service.store.delete('membership', actor.principalId + ':' + task.project.projectId);
    assert.throws(() => service.auth.executionDevice(execution), denied('project_forbidden'));
    assert.throws(() => service.artifacts.ticket(deviceActor, input), denied('artifact_forbidden'));
    await assert.rejects(service.artifacts.download(download.downloadUrl.split('/').at(-1)!, {} as any), denied('artifact_forbidden'));
    service.devices.revoke(credentials.deviceId);
    const recovering = service.auth.device(credentials.deviceCredential, true);
    const output = service.artifacts.create(recovering, task.project.projectId, { name: 'result.txt', mediaType: 'text/plain', kind: 'file', size: 1, purpose: 'execution_output', sourceRunId: receipt.runId, sourceExecutionId: executionId, parentRefs: [input] });
    await service.artifacts.receive(output.uploadId, output.uploadToken, Readable.from([Buffer.from('x')]) as any);
    const completed = service.artifacts.complete(recovering, output.uploadId, { size: 1, contentHash: bytesHash(Buffer.from('x')) });
    assert.equal(completed.artifact.sourceExecutionId, executionId); assert.equal(completed.artifact.projectId, task.project.projectId);
    assert.throws(() => service.artifacts.create(recovering, task.project.projectId, { name: 'result.txt', mediaType: 'text/plain', kind: 'file', size: 1, purpose: 'execution_output', sourceRunId: receipt.runId, sourceExecutionId: executionId, parentRefs: [otherInput] }), denied('artifact_forbidden'));
    const notSent = { ...execution, sent: false, submit: { ...execution.submit, executionId: id() } }; service.store.put('execution', notSent.submit.executionId, notSent);
    assert.throws(() => service.auth.assignedExecution(credentials.deviceId, notSent.submit.executionId), denied('execution_forbidden'));
    const run = service.store.require<RunRecord>('run', receipt.runId); run.modelState = 'running'; run.run.phase = 'running'; run.run.selectedTarget = execution.submit.target; service.store.put('run', receipt.runId, run);
    assert.throws(() => (service as any).dispatchable(receipt.runId, true), denied('project_forbidden'));
    service.auth.grant(actor.principalId, task.project.projectId);
    assert.throws(() => (service as any).dispatchable(receipt.runId, true), denied('device_revoked'));
    service.auth.grant('other', task.project.projectId);
    const teammate: Actor = { kind: 'user', principalId: 'other', sessionId: '', csrfToken: '' };
    assert.throws(() => service.resume(teammate, receipt.runId, { resumeRequestId: id(), expectedRunRevision: run.run.revision }), denied('run_initiator_required'));
    assert.throws(() => service.answer(teammate, receipt.runId, { clientRequestId: id(), inputRequestId: id(), inputRevision: 1, answers: [] }), denied('run_initiator_required'));
  } finally { await service.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('ownership migration is explicit, idempotent and preserves credentials and execution history', () => {
  const raw = { device: { deviceId: 'device.old', projectId: 'project.shared', displayName: 'Old PC', connectionState: 'offline' as const, connectorVersion: '0.1.0', observedAt: null }, credentialHash: 'unchanged-hash', deviceIdentity: 'unchanged-identity' };
  assert.equal(normalizeDevice(raw).device.ownerPrincipalId, null);
  const pending = ownershipPlan([raw], ['alice', 'bob'], []); assert.equal(pending[0]!.status, 'pending');
  const plan = ownershipPlan([raw], ['alice', 'bob'], [{ deviceId: 'device.old', principalId: 'alice', confirmedBy: 'operator checked device credentials against owner session' }]);
  const migrated = applyOwnership(raw, plan[0]!, now());
  assert.equal(migrated.credentialHash, raw.credentialHash); assert.equal(migrated.deviceIdentity, raw.deviceIdentity); assert.equal(migrated.legacyProjectId, 'project.shared');
  assert.deepEqual(applyOwnership(migrated, ownershipPlan([migrated], ['alice'], [])[0]!, now()), migrated);
  assert.throws(() => ownershipPlan([migrated], ['alice', 'bob'], [{ deviceId: 'device.old', principalId: 'bob', confirmedBy: 'transfer' }]), denied('ownership_transfer_forbidden'));
});

test('migration CLI dry-run is read-only and apply preserves device identity and journal references', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aimo-owned-migrate-'));
  const data = join(dir, 'cloud'); let store: Store | undefined = new Store(data, true);
  const script = fileURLToPath(new URL('../../../scripts/migrate-device-ownership.ts', import.meta.url));
  const accountsFile = join(dir, 'accounts.json'); const confirmationsFile = join(dir, 'confirmed.json');
  writeFileSync(accountsFile, JSON.stringify([{ principalId: 'alice' }]));
  writeFileSync(confirmationsFile, JSON.stringify([{ deviceId: 'old.device', principalId: 'alice', confirmedBy: 'verified original owner' }]));
  const raw = { device: { deviceId: 'old.device', projectId: 'shared.project', displayName: 'internal fixture', connectionState: 'offline', connectorVersion: '0.1.0', observedAt: null }, credentialHash: 'preserved-test-hash', deviceIdentity: 'preserved-test-identity' };
  const args = ['--import', 'tsx', script, '--data-dir', data, '--accounts', accountsFile];
  try {
    store.put('device', 'old.device', raw); store.put('execution', 'old.execution', { journal: 'preserved-reference' });
    const before = readFileSync(join(data, 'aimo.sqlite'));
    const preview = JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }));
    assert.equal(preview.applied, false); assert.equal(preview.devices[0].status, 'pending');
    assert.deepEqual(store.require('device', 'old.device'), raw); assert.deepEqual(readFileSync(join(data, 'aimo.sqlite')), before);
    store.close(); store = undefined;
    const result = JSON.parse(execFileSync(process.execPath, [...args, '--confirmations', confirmationsFile, '--apply'], { encoding: 'utf8' }));
    assert.equal(result.devices[0].ownerPrincipalId, 'alice'); assert.equal(JSON.stringify(result).includes(raw.credentialHash), false);
    store = new Store(data);
    const migrated = store.require<DeviceRecord>('device', 'old.device');
    assert.equal(migrated.credentialHash, raw.credentialHash); assert.equal(migrated.deviceIdentity, raw.deviceIdentity);
    assert.deepEqual(store.require('execution', 'old.execution'), { journal: 'preserved-reference' });
    store.close(); store = undefined;
    execFileSync(process.execPath, [...args, '--confirmations', confirmationsFile, '--apply']);
    store = new Store(data); assert.deepEqual(store.require('device', 'old.device'), migrated);
  } finally { store?.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('browser reauthorization requires owner session and CSRF and preserves device identity', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aimo-reauthorize-http-')); const service = serviceAt(dir, new ManagedPiFactory(), true);
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); await http.listen(0);
  const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const credentials = pair(service); service.devices.revoke(credentials.deviceId);
  const owner = service.auth.login('round2', 'round2-test-only'); const other = service.auth.login('other', 'round2-test-only');
  const url = 'http://127.0.0.1:' + address.port + '/api/v1/devices/' + credentials.deviceId + '/reauthorize';
  try {
    for (const [session, csrf, expected] of [[undefined, undefined, 401], [owner, undefined, 403], [other, other.session.csrfToken, 403]] as const) {
      const response = await fetch(url, { method: 'POST', headers: { ...(session ? { Cookie: 'aimo_session=' + session.sessionId } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}) } });
      assert.equal(response.status, expected);
      assert.equal(service.devices.list(actor.principalId)[0]!.connectionState, 'revoked');
    }
    const response = await fetch(url, { method: 'POST', headers: { Cookie: 'aimo_session=' + owner.sessionId, 'X-CSRF-Token': owner.session.csrfToken } });
    assert.equal(response.status, 200); const restored = await response.json() as any;
    assert.equal(restored.deviceId, credentials.deviceId); assert.equal(restored.connectionState, 'offline');
    assert.equal(restored.ownerPrincipalId, actor.principalId);
    assert.equal('deviceCredential' in restored, false);
    assert.equal(service.auth.device(credentials.deviceCredential).deviceId, credentials.deviceId);
  } finally { await http.close(); rmSync(dir, { recursive: true, force: true }); }
});
