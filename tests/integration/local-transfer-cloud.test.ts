// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocket } from 'ws';
import { assertContract, assertResponse, executionDigest } from '@aimo/contracts';
import type { DeviceEnvelope, LocalTransferStatus, ExecutionSubmit } from '@aimo/contracts';
import { CloudHttp } from '../../apps/cloud/src/http.js';
import { AiMoSessionService } from '../../apps/cloud/src/sessions.js';
import { credentialHash } from '../../apps/cloud/src/auth.js';
import { bytesHash, id, now } from '../../apps/cloud/src/store.js';
import { LocalFileTransferService } from '../../apps/connector/src/local-files.js';
import { ManagedPiFactory, eventually } from '../../apps/cloud/test/support/round2.js';

test('real HTTP and authenticated WSS negotiate a file-only loopback transfer without Cloud original bytes', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-local-product-'));
  const principalId = id(), instanceId = id(), origin = 'https://aimo.example.com';
  let releaseRun!: () => void;
  const runGate = new Promise<void>(resolve => { releaseRun = resolve; });
  const factory = new ManagedPiFactory(async (_manager, callbacks, _context, signal) => {
    await Promise.race([runGate, new Promise<void>(resolve => { signal.addEventListener('abort', () => resolve(), { once: true }); if (signal.aborted) resolve(); })]);
    if (!signal.aborted) callbacks.complete('Device-only input held independently of the page.', []);
  });
  const service = new AiMoSessionService({ dataDirectory: join(directory, 'cloud'), initialize: true, publicUrl: origin, accounts: [{ principalId, accountName: 'local', displayName: 'Local integration', credentialHash: credentialHash('isolated-password', 'local-integration-salt') }], piFactory: factory });
  const http = new CloudHttp(service, { publicUrl: origin, localFileTransfer: true });
  await http.listen(0);
  const actual = 'http://127.0.0.1:' + (http.server.address() as { port: number }).port;
  const session = service.auth.createSession(principalId);
  const actor = { kind: 'user' as const, principalId, sessionId: session.sessionId, csrfToken: session.session.csrfToken };
  const project = service.createProject(actor, 'Isolated local-file transfer');
  const pair = service.devices.pairing(principalId, 'Isolated device');
  const credentials = service.devices.pair({ pairingId: pair.pairingId, pairingCode: pair.pairingCode, connectorInstanceId: instanceId, connectorVersion: '0.1.0', deviceIdentity: 'isolated-file-test' });
  const target = { kind: 'host_selector' as const, deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: id(), targetGeneration: 1 };
  let localTimeOffset = 0;
  const local = new LocalFileTransferService({ directory: join(directory, 'owner-local'), deviceId: credentials.deviceId, connectorInstanceId: instanceId, origin, enabled: true, now: () => Date.now() + localTimeOffset,
    register: async (transferId, fileRef) => {
      const response = await fetch(actual + '/connector/v1/local-transfers/' + transferId + '/register', { method: 'POST', headers: { Authorization: 'Bearer ' + credentials.deviceCredential, 'Content-Type': 'application/json' }, body: JSON.stringify({ fileRef }) });
      const result = assertResponse<LocalTransferStatus>('LocalTransferStatus', await response.json());
      assert.equal(response.status, 200); assert.equal(result.state, 'completed'); return result.fileRef!;
    } });
  await local.start();
  const socket = new WebSocket(actual.replace('http:', 'ws:') + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
  let epoch = ''; const errors: unknown[] = [];
  socket.on('error', error => errors.push(error));
  socket.on('open', () => socket.send(JSON.stringify(assertContract('ConnectorHello', { schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: instanceId, connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false, supportsLocalFileTransfer: true, supportsDeviceFileInput: true }, localTransfer: local.descriptor(), unsettledExecutions: [] }))));
  const send = (kind: string, payload: unknown, commandId: string) => socket.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, sentAt: now(), commandId, kind, payload })));
  socket.on('message', async bytes => {
    const message = JSON.parse(bytes.toString());
    if (message.kind === 'welcome') { epoch = message.connectionEpoch; local.setConnected(true); return; }
    const envelope = assertResponse<DeviceEnvelope>('DeviceEnvelope', message);
    if (envelope.kind === 'local.transfer.install') local.installGrant(envelope.payload);
    else if (envelope.kind === 'local.transfer.authorize') local.authorize(envelope.payload.transferId);
    else if (envelope.kind === 'local.transfer.revoke') local.revoke(envelope.payload.transferId);
    else if (envelope.kind === 'local.files.pin') {
      try { await local.pinFiles(envelope.payload); send('local.files.pinned', { leaseId: envelope.payload.leaseId }, envelope.commandId); }
      catch (error) { send('error', { error: { code: (error as { code: string }).code, category: 'storage', message: 'Device input verification failed.', retryPolicy: 'reconcile_first', traceId: id() } }, envelope.commandId); }
      return;
    }
    else if (envelope.kind === 'local.files.release') { local.releaseFiles(envelope.payload.leaseId); send('local.files.pinned', { leaseId: envelope.payload.leaseId }, envelope.commandId); return; }
    else if (envelope.kind === 'discovery.request') { send('discovery.result', { targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, availability: 'Ready', displayName: 'Copied-document fixture', observation: { state: 'available', observedAt: now() } }] }, capabilities: { deviceId: credentials.deviceId, catalogHash: bytesHash(Buffer.from('local')), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: [], supportsHostContinuation: false } }, envelope.commandId); return; }
    else if (envelope.kind === 'error') { errors.push(envelope.payload); if (envelope.payload.error.code === 'device_revoked') local.setConnected(false); return; }
    else return;
    send('local.transfer.ready', { transferId: envelope.payload.transferId }, envelope.commandId);
  });
  t.after(async () => { releaseRun(); socket.terminate(); await local.close(); await http.close(); rmSync(directory, { recursive: true, force: true }); });
  await eventually(() => !!epoch || errors.length > 0, 'File-capable Connector welcome'); assert.deepEqual(errors, []);
  const headers = { Cookie: 'aimo_session=' + actor.sessionId, Origin: origin, 'X-CSRF-Token': actor.csrfToken, 'Content-Type': 'application/json' };
  const json = async (path: string, body?: unknown) => {
    const response = await fetch(actual + path, { method: body === undefined ? 'GET' : 'POST', headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const value = await response.json(); assert.equal(response.ok, true, JSON.stringify(value)); return value as any;
  };
  const endpoint = await json('/api/v1/projects/' + project.projectId + '/local-transfers/endpoint?deviceId=' + credentials.deviceId);
  assert.deepEqual(endpoint, local.descriptor());
  const bytes = Buffer.from('copy of an isolated GH input, no user model');
  const request = { clientRequestId: id(), deviceId: credentials.deviceId, name: 'copied-input.gh', mediaType: 'application/octet-stream', size: bytes.length, contentHash: bytesHash(bytes) };
  const missingCsrf = await fetch(actual + '/api/v1/projects/' + project.projectId + '/local-transfers', { method: 'POST', headers: { Cookie: headers.Cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
  assert.equal(missingCsrf.status, 403); assert.equal(service.store.all('local_transfer').length, 0);
  const ticket = await json('/api/v1/projects/' + project.projectId + '/local-transfers', request);
  assert.equal(JSON.stringify(ticket).includes('challengeKey'), false);
  const loopback = ticket.descriptor.endpointUrl + '/v1/transfers/' + ticket.transferId;
  const localHeaders = { Authorization: 'Bearer ' + ticket.uploadToken, Origin: origin, 'Content-Type': 'application/octet-stream' };
  const early = await fetch(loopback + '/content', { method: 'PUT', headers: localHeaders, body: bytes });
  assert.equal(early.status, 403);
  const proof = await (await fetch(loopback + '/proof', { headers: localHeaders })).json();
  const verified = await json('/api/v1/local-transfers/' + ticket.transferId + '/proof', proof); assert.equal(verified.state, 'authorized');
  const uploaded = await fetch(loopback + '/content', { method: 'PUT', headers: localHeaders, body: bytes });
  assert.equal(uploaded.status, 200, await uploaded.text());
  const registered = await json('/api/v1/local-transfers/' + ticket.transferId);
  assert.equal(registered.state, 'completed'); assert.equal(registered.fileRef.contentHash, bytesHash(bytes));
  assert.equal(service.store.all('artifact').length, 0); assert.equal(service.store.all('upload').length, 0);
  assert.equal(factory.opens, 0); assert.equal(factory.prompts.length, 0);
  const repeated = await json('/api/v1/projects/' + project.projectId + '/local-transfers', request); assert.equal(repeated.transferId, ticket.transferId);
  http.localTransfers.authorizeInput(principalId, project.projectId, credentials.deviceId, registered.fileRef);
  const taskId = id();
  const lease = await json('/api/v1/projects/' + project.projectId + '/device-inputs/prepare', { clientRequestId: taskId, deviceId: credentials.deviceId, fileRefs: [registered.fileRef] });
  assert.deepEqual(lease.fileRefs, [registered.fileRef]);
  const conversation = service.createConversation(actor, project.projectId, { title: 'Pinned local inputs' });
  const taskIntent = { clientRequestId: taskId, intent: 'Keep this document on the design computer; do not read its original bytes in the cloud.', boardId: project.defaultBoardId, expectedBoardRevision: 0, selectedTarget: target, inputArtifactRefs: [], selectionRefs: [], annotations: [], inputDeviceFileRefs: [registered.fileRef], deviceInputLeaseId: lease.leaseId };
  const probeBase = { executionId: id(), projectId: project.projectId, runId: id(), conversationId: conversation.conversationId, agentId: id(), target, deadlineUtc: new Date(Date.now() + 60_000).toISOString(), operationOrCode: { kind: 'operation' as const, name: 'rhino_open_document', version: '1.0.0', parameters: { Path: 'aimo-input' } }, inputBindings: [], deviceFileBindings: [{ fileRef: registered.fileRef, slot: { kind: 'parameter' as const, pointer: '/Path' } }] };
  const probe = assertContract<ExecutionSubmit>('ExecutionSubmit', { ...probeBase, requestDigest: await executionDigest(probeBase) });
  const managedPath = await local.resolve(registered.fileRef, probe); local.releaseInputs(probe.executionId);
  const submit = async () => { const response = await fetch(actual + '/api/v1/conversations/' + conversation.conversationId + '/runs', { method: 'POST', headers, body: JSON.stringify(taskIntent) }); return { status: response.status, body: await response.json() as any }; };
  writeFileSync(managedPath, Buffer.alloc(bytes.length));
  const tampered = await submit(); assert.equal(tampered.status, 502); assert.equal(tampered.body.code, 'device_file_integrity_mismatch');
  assert.equal(service.store.all('run').length, 0); assert.equal(factory.opens, 0);
  unlinkSync(managedPath);
  const missing = await submit(); assert.equal(missing.status, 502); assert.equal(missing.body.code, 'device_file_missing');
  assert.equal(service.store.all('run').length, 0); assert.equal(factory.opens, 0);
  writeFileSync(managedPath, bytes);
  const accepted = await submit(); assert.equal(accepted.status, 202); const task = accepted.body;
  await eventually(() => factory.contexts.length === 1, 'Frozen device input context');
  assert.deepEqual(factory.contexts[0]!.authorizedDeviceFileRefs, [registered.fileRef]);
  assert.equal(factory.contexts[0]!.authorizedArtifactRefs.length, 0);
  assert.deepEqual(service.getRun(actor, task.runId).run.frozenDeviceFileRefs, [registered.fileRef]);
  // A lost acceptance response returns its durable receipt without demanding the file or repeating model work.
  writeFileSync(managedPath, Buffer.alloc(bytes.length));
  const retried = await submit(); assert.equal(retried.status, 202); assert.equal(retried.body.runId, task.runId); assert.equal(factory.opens, 1);
  writeFileSync(managedPath, bytes);
  // Retention beyond the unreferenced-file window cannot remove an accepted task's bytes.
  localTimeOffset += 8 * 24 * 60 * 60_000; local.cleanup();
  const pendingBase = { executionId: id(), projectId: project.projectId, runId: task.runId, conversationId: conversation.conversationId, agentId: id(), target, deadlineUtc: new Date(Date.now() + 60_000).toISOString(), operationOrCode: { kind: 'operation' as const, name: 'rhino_open_document', version: '1.0.0', parameters: { Path: 'aimo-input' } }, inputBindings: [], deviceFileBindings: [{ fileRef: registered.fileRef, slot: { kind: 'parameter' as const, pointer: '/Path' } }] };
  const pendingInput = assertContract<ExecutionSubmit>('ExecutionSubmit', { ...pendingBase, requestDigest: await executionDigest(pendingBase) });
  assert.equal(typeof await local.resolve(registered.fileRef, pendingInput), 'string');
  assert.equal(service.store.all('artifact').length, 0); assert.equal(service.store.all('upload').length, 0);
  releaseRun();
  const wrongOrigin = await fetch(loopback + '/proof', { headers: { ...localHeaders, Origin: 'https://attacker.example' } }); assert.equal(wrongOrigin.status, 403);
  service.devices.revoke(credentials.deviceId);
  const afterRevoke = await fetch(actual + '/connector/v1/local-transfers/' + ticket.transferId + '/register', { method: 'POST', headers: { Authorization: 'Bearer ' + credentials.deviceCredential, 'Content-Type': 'application/json' }, body: JSON.stringify({ fileRef: registered.fileRef }) });
  assert.equal(afterRevoke.status, 403);
});
