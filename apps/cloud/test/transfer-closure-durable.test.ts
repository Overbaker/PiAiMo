// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { actor, call, connectedDevice, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { Artifacts } from '../src/artifacts.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { assertContract, executionDigest } from '@aimo/contracts';
import type { ConnectorCapabilities, ConnectorCredentials, ConnectorHello, DeviceEnvelope, DiscoveryResult, ExecutionResult, ExecutionSnapshot, ExecutionSubmit, TargetAddress } from '@aimo/contracts';
import { Auth, credentialHash } from '../src/auth.js';
import { DeviceGateway } from '../src/gateway.js';
import type { ExecutionRecord } from '../src/records.js';
import { CloudError, Store, digest, id, now } from '../src/store.js';

const capabilities: ConnectorCapabilities = { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false };
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
async function until(check: () => boolean, label: string, timeout = 2500) {
  const end = performance.now() + timeout;
  while (!check()) { assert.ok(performance.now() < end, label); await new Promise(resolve => setTimeout(resolve, 5)); }
}
function discovery(deviceId: string): DiscoveryResult {
  return { targets: { deviceId, observedAt: now(), completeness: 'complete', targets: [] }, capabilities: { deviceId, observedAt: now(), completeness: 'complete', catalogHash: digest([]), routerStatus: 'Ready', hostStatus: 'NotAdvertised', operations: [], codeLanes: [], supportsHostContinuation: false } };
}
function result(executionId: string): ExecutionResult {
  return { snapshot: { executionId, revision: 3, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'unknown', observedAt: now() }, artifactRefs: [] }, sourceEvidence: 'router_response', report: { status: 'succeeded', success: true, code: '', summary: 'Genuine late fixture result.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: { createdCount: 1, deletedCount: 0, createdIds: [id()], deletedIds: [], createdIdsTruncated: false, deletedIdsTruncated: false }, target: null, warnings: [] } };
}

/** Real authenticated WebSockets and SQLite; execution responses are explicit fixtures. */
async function rig() {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-device-connections-'));
  const store = new Store(directory, true);
  const auth = new Auth(store, [{ principalId: 'test-user', accountName: 'test-user', displayName: 'Test', credentialHash: credentialHash('fixture-only') }]);
  const changes: ExecutionRecord[] = [];
  const gateway = new DeviceGateway(store, auth, 'http://127.0.0.1:3000', record => changes.push(structuredClone(record)), (_record, value) => { assertContract('ExecutionResult', value); });
  const server = createServer((_request, response) => response.writeHead(404).end());
  gateway.attach(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const url = 'ws://127.0.0.1:' + address.port + '/connector/v1/channel';
  const sockets = new Set<WebSocket>();
  const pair = (projectId = 'project-one') => {
    auth.grant('test-user', projectId);
    const ticket = gateway.pairing('test-user', 'Device fixture');
    return gateway.pair(assertContract('ConnectorPairRequest', { pairingId: ticket.pairingId, pairingCode: ticket.pairingCode, deviceIdentity: id(), connectorInstanceId: id(), connectorVersion: 'fixture' }));
  };
  const peer = async (credentials: ConnectorCredentials, automaticDiscovery = true, autoPong = true) => {
    const socket = new WebSocket(url, { headers: { Authorization: 'Bearer ' + credentials.deviceCredential }, autoPong }); sockets.add(socket);
    const messages: Record<string, any>[] = [];
    let closed: { code: number; reason: string } | undefined;
    let epoch = '';
    socket.on('error', () => {});
    socket.on('close', (code, reason) => { closed = { code, reason: reason.toString() }; });
    const send = (kind: DeviceEnvelope['kind'], payload: unknown, commandId = id()) => socket.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', kind, payload, commandId, connectionEpoch: epoch, sentAt: now() })));
    socket.on('message', bytes => {
      const message = JSON.parse(bytes.toString()); messages.push(message);
      if (message.kind === 'welcome') epoch = message.connectionEpoch;
      if (automaticDiscovery && message.kind === 'discovery.request') send('discovery.result', discovery(credentials.deviceId), message.commandId);
    });
    await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    const hello = (overrides: Partial<ConnectorHello> = {}) => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: 'fixture', supportedVersions: ['aimo/v1'], capabilities, unsettledExecutions: [], ...overrides }));
    return { socket, messages, send, hello, get epoch() { return epoch; }, get closed() { return closed; }, async welcome(overrides: Partial<ConnectorHello> = {}) { hello(overrides); await until(() => !!epoch || !!closed, 'Peer was neither welcomed nor rejected'); assert.ok(epoch, JSON.stringify(closed)); } };
  };
  const execution = async (deviceId: string, deadline = Date.now() + 60_000, changes: Partial<Omit<ExecutionSubmit, 'requestDigest'>> = {}) => {
    const base = { executionId: id(), projectId: 'project-one', runId: id(), conversationId: id(), agentId: id(), deadlineUtc: new Date(deadline).toISOString(), target: { kind: 'router_local' as const, deviceId }, operationOrCode: { kind: 'operation' as const, name: 'test_write', version: '1.0.0', parameters: {} }, inputBindings: [], ...changes };
    const submit = { ...base, requestDigest: await executionDigest(base) };
    const snapshot: ExecutionSnapshot = { executionId: submit.executionId, revision: 0, dispatchState: 'pending', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] };
    const record: ExecutionRecord = { submit, snapshot, toolCallId: id(), toolDigest: digest([]), sent: false, cancelRequested: false };
    store.put('run', submit.runId, { principalId: 'test-user', projectId: submit.projectId, run: { conversationId: submit.conversationId } });
    store.put('execution', submit.executionId, record); return record;
  };
  return { store, auth, gateway, changes, pair, peer, execution, url, async close() {
    for (const socket of sockets) socket.terminate();
    gateway.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close(); rmSync(directory, { recursive: true, force: true });
  } };
}


const closure = () => ({ closedAt: now(), errorCode: 'artifact_upload_failed', attempts: 3, missingOutputs: ['original.3dm'] });
function closedExecution(h: Awaited<ReturnType<typeof rig>>, record: ExecutionRecord) {
  const terminal = result(record.submit.executionId);
  terminal.snapshot.resultCompleteness = 'incomplete';
  terminal.snapshot.transferClosed = closure();
  record.sent = true; record.snapshot = terminal.snapshot; record.result = terminal;
  h.store.put('execution', record.submit.executionId, record);
  return record;
}

test('closure ACK synchronizes before reconnect queries and late peer results cannot erase missing-output facts', async () => {
  const h = await rig();
  try {
    const credentials = h.pair();
    const closed = closedExecution(h, await h.execution(credentials.deviceId));
    const pending = await h.execution(credentials.deviceId); pending.sent = true; h.store.put('execution', pending.submit.executionId, pending);
    const peer = await h.peer(credentials);
    const oldSnapshot = structuredClone(closed.snapshot); delete oldSnapshot.transferClosed;
    await peer.welcome({ capabilities: { ...capabilities, supportsTransferClosure: true }, unsettledExecutions: [oldSnapshot, pending.snapshot] });
    await until(() => peer.messages.some(value => value.kind === 'execution.query'), 'Pending original query');
    const welcome = peer.messages.find(value => value.kind === 'welcome');
    assert.deepEqual(welcome?.transferClosures.map((value: any) => [value.executionId, value.transferClosed]), [[closed.submit.executionId, closed.snapshot.transferClosed]]);
    const ackIndex = peer.messages.findIndex(value => value.kind === 'result.stored');
    const queryIndex = peer.messages.findIndex(value => value.kind === 'execution.query');
    assert.ok(ackIndex > 0 && ackIndex < queryIndex, 'closed receipts precede any open execution query');
    assert.equal(peer.messages.some(value => value.kind === 'execution.query' && value.payload.executionId === closed.submit.executionId), false);
    assert.deepEqual(await h.gateway.reconcile(closed.submit.executionId), closed.result);
    h.gateway.control(closed, false);
    const late = structuredClone(closed.result!); delete late.snapshot.transferClosed; late.snapshot.revision++; late.snapshot.resultCompleteness = 'complete';
    const before = peer.messages.filter(value => value.kind === 'result.stored').length;
    peer.send('execution.result', late);
    await until(() => peer.messages.filter(value => value.kind === 'result.stored').length > before, 'Late result closure ACK');
    assert.deepEqual(h.store.require<ExecutionRecord>('execution', closed.submit.executionId).snapshot, closed.snapshot);
    const forged = structuredClone(pending.snapshot); forged.transferClosed = closure();
    peer.send('execution.snapshot', forged);
    await until(() => peer.messages.some(value => value.kind === 'error' && value.payload.error.code === 'transfer_closure_forbidden'), 'Forged closure rejected');
    assert.equal(h.store.require<ExecutionRecord>('execution', pending.submit.executionId).snapshot.transferClosed, undefined);
  } finally { await h.close(); }
});

test('old Connector ACK and welcome shapes stay unchanged while closed recovery remains suppressed', async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const closed = closedExecution(h, await h.execution(credentials.deviceId));
    const peer = await h.peer(credentials); const snapshot = structuredClone(closed.snapshot); delete snapshot.transferClosed;
    await peer.welcome({ unsettledExecutions: [snapshot] });
    await until(() => peer.messages.some(value => value.kind === 'result.stored'), 'Legacy ACK');
    const ack = peer.messages.find(value => value.kind === 'result.stored')!;
    assert.deepEqual(Object.keys(ack.payload).sort(), ['executionId', 'revision', 'storedAt']);
    assert.equal(Object.hasOwn(peer.messages.find(value => value.kind === 'welcome')!, 'transferClosures'), false);
    assert.equal(peer.messages.some(value => value.kind === 'execution.query'), false);
  } finally { await h.close(); }
});

test('closed execution refuses new tickets, existing PUT bodies and completion without deleting available artifacts', async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const record = await h.execution(credentials.deviceId); record.sent = true; h.store.put('execution', record.submit.executionId, record);
    const actor = { kind: 'user' as const, principalId: 'test-user', sessionId: '', csrfToken: '' };
    const artifacts = new Artifacts(h.store, h.auth, 'http://127.0.0.1:3000', () => {});
    const prior = artifacts.createManaged('project-one', record.submit.runId, 'existing.png', 'existing bytes', 'image', 'image/png');
    const request = { name: 'original.3dm', mediaType: 'application/octet-stream', size: 1, purpose: 'execution_output' as const, kind: 'model' as const, sourceRunId: record.submit.runId, sourceExecutionId: record.submit.executionId, parentRefs: [] };
    const ticket = artifacts.create(actor, 'project-one', request);
    closedExecution(h, record);
    assert.throws(() => artifacts.create(actor, 'project-one', request), denied('transfer_closed'));
    let reads = 0; const body = new Readable({ read() { reads++; this.push(Buffer.from('x')); this.push(null); } });
    await assert.rejects(artifacts.receive(ticket.uploadId, ticket.uploadToken, body as IncomingMessage), denied('transfer_closed'));
    assert.equal(reads, 0, 'refuse stale-ticket PUT before consuming binary content');
    assert.throws(() => artifacts.complete(actor, ticket.uploadId, { contentHash: digest('x'), size: 1 }), denied('transfer_closed'));
    assert.equal(artifacts.get(prior).availability, 'available');
    const unrelated = await h.execution(credentials.deviceId); unrelated.sent = true; h.store.put('execution', unrelated.submit.executionId, unrelated);
    assert.ok(artifacts.create(actor, 'project-one', { ...request, sourceExecutionId: unrelated.submit.executionId, sourceRunId: unrelated.submit.runId }));
  } finally { await h.close(); }
});

const incomplete = (executionId: string, routerRunId: string, revision: number): ExecutionResult => ({
  sourceEvidence: 'router_response',
  snapshot: {
    executionId, routerRunId, revision, dispatchState: 'terminal', cancelState: 'none',
    outcome: 'succeeded', resultCompleteness: 'incomplete',
    targetObservation: { state: 'unknown', observedAt: now() }, artifactRefs: [],
    error: { code: 'artifact_upload_failed', category: 'storage', message: 'Output upload failed (HTTP 500); the original host result remains in the journal.', retryPolicy: 'reconcile_first', traceId: 'a1b2c3d4-0000-4000-8000-000000000001', details: { executionId, sourceLayer: 'connector' } },
  },
  report: { success: true, status: 'succeeded', code: '', summary: 'Router execution completed.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [] },
});

/**
 * Replays execution dd9cee85 of run 376868cb: a preview capture that succeeded on the host, whose
 * image upload failed with the same service error on dispatch and again on reconciliation. The run
 * has been pinned in `recovery_required` ever since, because the only offered recovery is the
 * reconcile that already failed twice.
 */
async function brokenTransfer() {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-transfer-closure-'));
  const routerRunId = id();
  let revision = 4;
  // One execution, then the turn ends without completion: exactly the shape of a run whose
  // outputs never arrived.
  const factory = new ManagedPiFactory(async (_manager, callbacks, _context, signal) => {
    await callbacks.execute('capture-tool', call, [], signal).catch(() => undefined);
  });
  const service = serviceAt(directory, factory, true);
  const task = newTask(service);
  let executionId = '';
  const device = await connectedDevice(service, task.project.projectId, (submit, reply) => {
    executionId = submit.executionId;
    reply(incomplete(submit.executionId, routerRunId, ++revision));
  });
  const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, selectedTarget: { kind: 'router_local', deviceId: device.credentials.deviceId } });
  await eventually(() => (service.store.get<ExecutionRecord>('execution', executionId)?.transferAttempts ?? 0) >= 1, 'The first failed transfer was never recorded', 15000);
  // An incomplete storage failure makes the service reconcile once on its own. The Connector
  // answered that reconciliation with the very same failure, which is what left the run with no
  // way forward on 2026-09-14.
  device.send('execution.result', incomplete(executionId, routerRunId, ++revision));
  await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'recovery_required', 'Run never reached the pinned state', 15000);
  await eventually(() => (service.store.get<ExecutionRecord>('execution', executionId)?.transferAttempts ?? 0) >= 2, 'Reconciliation did not repeat the failure');
  return { directory, service, runId: receipt.runId, executionId, device, close: async () => { await service.close(); await device.close(); rmSync(directory, { recursive: true, force: true }); } };
}


test('session close persists its facts before notifying the existing connection', { timeout: 30_000 }, async () => {
  const f = await brokenTransfer();
  try {
    const receipts: Record<string, any>[] = [];
    f.device.socket.on('message', bytes => { const value = JSON.parse(bytes.toString()); if (value.kind === 'result.stored') receipts.push(value); });
    const before = f.service.getRun(actor, f.runId).run;
    f.service.closeTransfer(actor, f.runId, { clientRequestId: id(), expectedRunRevision: before.revision, executionId: f.executionId, acknowledgeMissingOutputs: true });
    assert.ok(f.service.store.require<ExecutionRecord>('execution', f.executionId).snapshot.transferClosed);
    await eventually(() => receipts.length > 0, 'Close never notified the connected peer');
    assert.equal(receipts[0]!.payload.executionId, f.executionId);
    assert.equal(receipts[0]!.payload.transferClosed, undefined, 'the legacy fixture did not negotiate closure extensions');
  } finally { await f.close(); }
});
