// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { assertContract, executionDigest } from '@aimo/contracts';
import type { ConnectorCapabilities, ConnectorCredentials, ConnectorHello, DeviceEnvelope, DiscoveryResult, ExecutionResult, ExecutionSnapshot, ExecutionSubmit, TargetAddress, LocalAgentEvent } from '@aimo/contracts';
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

for (const missing of ['supportsArtifacts', 'supportsCancel'] as const) test('H4 v1 refuses a Connector without required ' + missing, async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const peer = await h.peer(credentials);
    peer.hello({ capabilities: { ...capabilities, [missing]: false } });
    await until(() => !!peer.closed, 'Unsupported capability must close before welcome');
    assert.equal(peer.closed!.code, 1008);
    assert.equal(JSON.parse(peer.closed!.reason).code, 'connector_capability_unsupported');
    assert.deepEqual(JSON.parse(peer.closed!.reason).supportedVersions, ['aimo/v1']);
    assert.equal(peer.messages.some(message => message.kind === 'welcome' || message.kind === 'execution.submit'), false);
    assert.equal(h.gateway.list('test-user')[0]!.connectionState, 'offline');
  } finally { await h.close(); }
});

test('H4 incompatible versions have a stable bounded handshake rejection', async () => {
  const h = await rig();
  try {
    const peer = await h.peer(h.pair()); peer.hello({ supportedVersions: ['aimo/v2'] });
    await until(() => !!peer.closed, 'Version rejection did not close the channel');
    const reason = JSON.parse(peer.closed!.reason);
    assert.equal(reason.code, 'protocol_incompatible'); assert.deepEqual(reason.supportedVersions, ['aimo/v1']);
    assert.ok(Buffer.byteLength(peer.closed!.reason) <= 123);
    assert.equal(peer.messages.length, 0);
  } finally { await h.close(); }
});

test('H4 negotiated concurrency rejects only new dispatch and retains an immutable undispatched result', async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const peer = await h.peer(credentials); await peer.welcome();
    const first = await h.execution(credentials.deviceId); h.gateway.submit(first);
    await until(() => peer.messages.some(message => message.kind === 'execution.submit'), 'First dispatch missing');
    const second = await h.execution(credentials.deviceId); h.gateway.submit(second);
    const rejected = h.store.require<ExecutionRecord>('execution', second.submit.executionId);
    assert.equal(rejected.sent, false); assert.equal(rejected.result!.sourceEvidence, 'not_dispatched');
    assert.equal(rejected.snapshot.outcome, 'failed'); assert.equal(rejected.snapshot.resultCompleteness, 'complete');
    assert.equal(rejected.snapshot.error!.code, 'connector_busy');
    assert.deepEqual(await h.gateway.wait(second.submit.executionId), rejected.result);
    h.gateway.control(first, false); h.gateway.control(first, true);
    await until(() => peer.messages.some(message => message.kind === 'execution.cancel') && peer.messages.some(message => message.kind === 'execution.query'), 'Capacity must not block control');
    const originalResult = result(first.submit.executionId); peer.send('execution.result', originalResult);
    assert.deepEqual(await h.gateway.wait(first.submit.executionId), originalResult);
    h.gateway.submit(rejected);
    assert.deepEqual(h.store.require<ExecutionRecord>('execution', second.submit.executionId).result, rejected.result, 'same identity never changes into a new dispatch');
    const third = await h.execution(credentials.deviceId); h.gateway.submit(third);
    await until(() => peer.messages.filter(message => message.kind === 'execution.submit').length >= 2, 'Capacity was not released after the terminal');
    assert.deepEqual(peer.messages.filter(message => message.kind === 'execution.submit').map(message => message.payload.executionId), [first.submit.executionId, third.submit.executionId]);
  } finally { await h.close(); }
});

test('H4 revoke between upgrade and hello cannot steal the owner; genuine inflight facts remain writable', async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const original = await h.peer(credentials); await original.welcome();
    const execution = await h.execution(credentials.deviceId); h.gateway.submit(execution);
    await until(() => original.messages.some(message => message.kind === 'execution.submit'), 'Original dispatch missing');
    const pending = await h.peer(credentials);
    h.gateway.revoke(credentials.deviceId); pending.hello();
    await until(() => !!pending.closed, 'Revoked pending handshake must close');
    assert.equal(JSON.parse(pending.closed!.reason).code, 'device_revoked');
    assert.throws(() => h.auth.device(credentials.deviceCredential), denied('device_unauthorized'));
    await assert.rejects(h.gateway.discover(credentials.deviceId), denied('device_revoked'));
    h.gateway.control(execution, true);
    await until(() => original.messages.some(message => message.kind === 'execution.cancel'), 'Revocation must retain original control routing');
    const refused = await h.execution(credentials.deviceId); h.gateway.submit(refused);
    const rejected = h.store.require<ExecutionRecord>('execution', refused.submit.executionId);
    assert.equal(rejected.sent, false); assert.equal(rejected.result!.sourceEvidence, 'not_dispatched');
    const genuine = result(execution.submit.executionId); original.send('execution.result', genuine);
    assert.deepEqual(await h.gateway.wait(execution.submit.executionId), genuine);
    assert.equal(h.gateway.list('test-user')[0]!.connectionState, 'revoked');
    assert.equal(original.messages.filter(message => message.kind === 'execution.submit').length, 1);
  } finally { await h.close(); }
});

test('H4 two live epochs route new commands once and accept only the old connections known results', async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const old = await h.peer(credentials); await old.welcome({ capabilities: { ...capabilities, maxConcurrentExecutions: 2 } });
    const first = await h.execution(credentials.deviceId, Date.now() + 500); h.gateway.submit(first);
    await until(() => old.messages.some(message => message.kind === 'execution.submit'), 'Old dispatch missing');
    const current = await h.peer(credentials); await current.welcome({ capabilities: { ...capabilities, maxConcurrentExecutions: 2 } });
    assert.notEqual(current.epoch, old.epoch);
    const second = await h.execution(credentials.deviceId); h.gateway.submit(second);
    await until(() => current.messages.some(message => message.kind === 'execution.submit'), 'Current dispatch missing');
    old.send('execution.result', result(second.submit.executionId));
    await until(() => old.messages.some(message => message.kind === 'error'), 'Old connection must reject an execution it never knew');
    assert.equal(h.store.require<ExecutionRecord>('execution', second.submit.executionId).result, undefined);
    assert.equal(old.messages.find(message => message.kind === 'error')!.payload.error.code, 'execution_connection_conflict');
    await new Promise(resolve => setTimeout(resolve, Math.max(1, Date.parse(first.submit.deadlineUtc) - Date.now() + 5)));
    const genuine = result(first.submit.executionId); const commandId = id();
    old.send('execution.result', genuine, commandId);
    assert.deepEqual(await h.gateway.wait(first.submit.executionId), genuine, 'a passed deadline does not discard a genuine original result');
    old.send('execution.result', genuine, commandId);
    await until(() => old.messages.filter(message => message.kind === 'result.stored' && message.commandId === commandId).length === 2, 'Duplicate late result must be ACKed');
    assert.equal(h.changes.filter(record => record.submit.executionId === first.submit.executionId && record.result).length, 1);
    assert.equal(old.messages.filter(message => message.kind === 'execution.submit').length, 1);
    current.send('execution.result', result(second.submit.executionId)); await h.gateway.wait(second.submit.executionId);
    h.gateway.close();
    await until(() => !!old.closed && !!current.closed, 'Gateway close must close superseded and current sockets');
  } finally { await h.close(); }
});

test('H4 a device cannot consume another devices pending discovery with an error command', async () => {
  const h = await rig();
  try {
    const firstCredentials = h.pair(); const secondCredentials = h.pair();
    const first = await h.peer(firstCredentials, false); const second = await h.peer(secondCredentials, false);
    await first.welcome(); await second.welcome();
    const pending = h.gateway.discover(firstCredentials.deviceId); pending.catch(() => {});
    await until(() => first.messages.filter(message => message.kind === 'discovery.request').length === 1, 'Explicit discovery should share the identical pending handshake discovery');
    const commandId = first.messages.filter(message => message.kind === 'discovery.request').at(-1)!.commandId;
    second.send('error', { error: new CloudError(400, 'forged_error', 'validation', 'Other device fixture.').error }, commandId);
    await until(() => second.messages.some(message => message.kind === 'error'), 'Foreign command identity must be rejected');
    const expected = discovery(firstCredentials.deviceId);
    first.send('discovery.result', expected, commandId);
    assert.deepEqual(await pending, expected, 'only the matching authenticated discovery can settle this request');
  } finally { await h.close(); }
});

test('H4 receipt and cancel acknowledgements retain their original command identities', async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const peer = await h.peer(credentials); await peer.welcome();
    const execution = await h.execution(credentials.deviceId); h.gateway.submit(execution);
    await until(() => peer.messages.some(message => message.kind === 'execution.submit'), 'Dispatch missing');
    const submitCommand = peer.messages.find(message => message.kind === 'execution.submit')!.commandId;
    const receipt = { executionId: execution.submit.executionId, requestDigest: execution.submit.requestDigest, revision: 1, receivedAt: now(), dispatchState: 'pending' };
    peer.send('execution.received', receipt, id());
    await until(() => peer.messages.some(message => message.kind === 'error'), 'Unrelated receipt command must be rejected');
    assert.equal(h.store.require<ExecutionRecord>('execution', execution.submit.executionId).snapshot.revision, 0);
    peer.send('execution.received', receipt, submitCommand);
    await until(() => h.store.require<ExecutionRecord>('execution', execution.submit.executionId).snapshot.revision === 1, 'Correlated receipt missing');
    h.gateway.control(execution, true);
    await until(() => peer.messages.some(message => message.kind === 'execution.cancel'), 'Cancel missing');
    const ack = { executionId: execution.submit.executionId, revision: 2, disposition: 'accepted', cancelState: 'acknowledged' };
    peer.send('execution.cancelAck', ack, submitCommand);
    await until(() => peer.messages.filter(message => message.kind === 'error').length === 2, 'Submit command must not authenticate a cancel ACK');
    assert.equal(h.store.require<ExecutionRecord>('execution', execution.submit.executionId).snapshot.cancelState, 'none');
    peer.send('execution.cancelAck', ack, peer.messages.find(message => message.kind === 'execution.cancel')!.commandId);
    await until(() => h.store.require<ExecutionRecord>('execution', execution.submit.executionId).snapshot.cancelState === 'acknowledged', 'Correlated cancel ACK missing');
    assert.equal(h.store.require<ExecutionRecord>('execution', execution.submit.executionId).snapshot.outcome, 'unknown');
  } finally { await h.close(); }
});

test('H4 superseding a connection invalidates its pending discovery without accepting an old observation', async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const old = await h.peer(credentials, false); await old.welcome();
    const pending = h.gateway.discover(credentials.deviceId); pending.catch(() => {});
    await until(() => old.messages.filter(message => message.kind === 'discovery.request').length === 1, 'Pending discovery missing');
    const oldCommand = old.messages.filter(message => message.kind === 'discovery.request').at(-1)!.commandId;
    const current = await h.peer(credentials, false); await current.welcome();
    await assert.rejects(pending, denied('connection_replaced'));
    old.send('discovery.result', discovery(credentials.deviceId), oldCommand);
    await until(() => old.messages.some(message => message.kind === 'error'), 'Old observation was not rejected');
    assert.equal(h.gateway.observed(credentials.deviceId).capabilities.completeness, 'unknown');
    const expected = discovery(credentials.deviceId);
    current.send('discovery.result', expected, current.messages.find(message => message.kind === 'discovery.request')!.commandId);
    await until(() => h.gateway.observed(credentials.deviceId).capabilities.completeness === 'complete', 'Current observation missing');
    assert.deepEqual(h.gateway.observed(credentials.deviceId), expected);
  } finally { await h.close(); }
});

test('H4 recovery hello can retransmit a known complete result without writing its summary into the ledger', async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const first = await h.peer(credentials); await first.welcome();
    const execution = await h.execution(credentials.deviceId); h.gateway.submit(execution);
    await until(() => first.messages.some(message => message.kind === 'execution.submit'), 'Dispatch missing');
    const genuine = result(execution.submit.executionId); first.send('execution.result', genuine); await h.gateway.wait(execution.submit.executionId);
    const before = h.store.require<ExecutionRecord>('execution', execution.submit.executionId);
    const current = await h.peer(credentials);
    await current.welcome({ unsettledExecutions: [{ ...genuine.snapshot, revision: 100, dispatchState: 'dispatch_intent', outcome: 'unknown', resultCompleteness: 'pending' }] });
    assert.deepEqual(h.store.require<ExecutionRecord>('execution', execution.submit.executionId), before, 'hello summaries are recovery hints, not execution facts');
    const commandId = id(); current.send('execution.result', genuine, commandId);
    await until(() => current.messages.some(message => message.kind === 'result.stored' && message.commandId === commandId), 'Recovery result was not acknowledged');
    assert.equal(current.messages.filter(message => message.kind === 'execution.submit' || message.kind === 'execution.query').length, 0);
  } finally { await h.close(); }
});

test('H4 heartbeat timeout retires only the silent current connection and preserves a responsive old result channel', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
  const h = await rig();
  try {
    const credentials = h.pair(); const old = await h.peer(credentials); await old.welcome();
    const execution = await h.execution(credentials.deviceId); h.gateway.submit(execution);
    await until(() => old.messages.some(message => message.kind === 'execution.submit'), 'Old dispatch missing');
    const current = await h.peer(credentials, true, false); await current.welcome();
    let oldPings = 0; let currentPings = 0;
    old.socket.on('ping', () => oldPings++); current.socket.on('ping', () => currentPings++);
    t.mock.timers.tick(15_000);
    await until(() => oldPings === 1 && currentPings === 1, 'Both authenticated sockets require heartbeat monitoring');
    await new Promise(resolve => setTimeout(resolve, 10)); // Allow the real socket pong to reach Cloud.
    t.mock.timers.tick(15_000);
    await until(() => oldPings === 2, 'Responsive old socket lost heartbeat tracking');
    await new Promise(resolve => setTimeout(resolve, 10));
    t.mock.timers.tick(30_000);
    await until(() => !!current.closed, 'Silent current socket was not retired');
    assert.equal(old.closed, undefined);
    assert.equal(h.gateway.list('test-user')[0]!.connectionState, 'offline');
    const genuine = result(execution.submit.executionId); old.send('execution.result', genuine);
    assert.deepEqual(await h.gateway.wait(execution.submit.executionId), genuine);
  } finally { await h.close(); t.mock.timers.reset(); }
});

for (const conflict of ['outcome', 'unknown', 'effects', 'router-id', 'target', 'source', 'completeness', 'failure-code', 'compilation-proof'] as const) test('H4 a higher result revision cannot rewrite known execution facts: ' + conflict, async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const first = await h.peer(credentials); await first.welcome();
    const target: TargetAddress = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
    const execution = await h.execution(credentials.deviceId, Date.now() + 60_000, { target, ...(conflict === 'compilation-proof' ? { operationOrCode: { kind: 'code' as const, lane: 'CSharpCode' as const, codeArtifactRef: { artifactId: 'fixture-code', version: 1 } } } : {}) }); h.gateway.submit(execution);
    await until(() => first.messages.some(message => message.kind === 'execution.submit'), 'Initial dispatch missing');
    const known = result(execution.submit.executionId); known.snapshot.routerRunId = id(); known.report!.target = target;
    if (conflict === 'failure-code' || conflict === 'compilation-proof') {
      known.snapshot.outcome = 'failed'; Object.assign(known.report!, { status: 'failed', success: false, code: conflict === 'failure-code' ? 'OperationExecutionFailed' : 'CompileFailed', effects: null });
      known.report!.compilation.succeeded = conflict === 'compilation-proof';
    }
    if (conflict !== 'completeness') known.snapshot.resultCompleteness = 'incomplete';
    first.send('execution.result', known); await h.gateway.wait(execution.submit.executionId);
    const current = await h.peer(credentials); await current.welcome({ unsettledExecutions: [known.snapshot] });
    const changed = structuredClone(known); changed.snapshot.revision++;
    if (conflict === 'outcome') { changed.snapshot.outcome = 'failed'; Object.assign(changed.report!, { status: 'failed', success: false, code: 'RuntimeFailed' }); }
    if (conflict === 'unknown') { Object.assign(changed.snapshot, { outcome: 'unknown', dispatchState: 'dispatch_intent', resultCompleteness: 'pending' }); changed.report = null; changed.sourceEvidence = 'unresolved'; }
    if (conflict === 'effects') { changed.report!.effects!.createdCount++; changed.report!.effects!.createdIds.push(id()); }
    if (conflict === 'router-id') changed.snapshot.routerRunId = id();
    if (conflict === 'target') changed.report!.target = { ...target, documentId: id() };
    if (conflict === 'source') changed.sourceEvidence = 'router_query';
    if (conflict === 'completeness') changed.snapshot.resultCompleteness = 'incomplete';
    if (conflict === 'failure-code') changed.report!.code = 'InvalidOperationParameters';
    if (conflict === 'compilation-proof') changed.report!.compilation.succeeded = false;
    current.send('execution.result', changed);
    await until(() => current.messages.some(message => message.kind === 'error'), 'Contradictory higher revision must be rejected');
    assert.deepEqual(h.store.require<ExecutionRecord>('execution', execution.submit.executionId).result, known);
    assert.equal(current.messages.filter(message => message.kind === 'execution.submit').length, 0);
  } finally { await h.close(); }
});

test('H4 a late original aggregate can complete a known query result with its typed data and artifacts', async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const first = await h.peer(credentials); await first.welcome();
    const target: TargetAddress = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
    const execution = await h.execution(credentials.deviceId, Date.now() + 60_000, { target, operationOrCode: { kind: 'sequence', steps: [{ kind: 'operation', name: 'test_write', version: '1.0.0', parameters: {} }], onFailure: 'Abort' } });
    h.gateway.submit(execution); await until(() => first.messages.some(message => message.kind === 'execution.submit'), 'Dispatch missing');
    const queried = result(execution.submit.executionId); queried.sourceEvidence = 'router_query'; queried.snapshot.resultCompleteness = 'incomplete'; queried.snapshot.routerRunId = id(); queried.report!.target = target; queried.report!.summary = 'Basic query report.';
    first.send('execution.result', queried); await h.gateway.wait(execution.submit.executionId);
    const current = await h.peer(credentials); await current.welcome({ unsettledExecutions: [queried.snapshot] });
    const original = structuredClone(queried); original.snapshot.revision++; original.snapshot.resultCompleteness = 'complete'; original.sourceEvidence = 'router_response';
    const artifactRef = { artifactId: 'original-sequence-body', version: 1 };
    original.snapshot.artifactRefs = [artifactRef]; original.report!.dataArtifactRef = artifactRef;
    original.report!.summary = 'Original complete sequence body.'; original.report!.warnings = ['Restored typed response'];
    current.send('execution.result', original);
    await until(() => h.store.require<ExecutionRecord>('execution', execution.submit.executionId).snapshot.resultCompleteness === 'complete', 'Original typed result did not complete the query evidence');
    assert.deepEqual(h.store.require<ExecutionRecord>('execution', execution.submit.executionId).result, original);
    assert.equal(current.messages.filter(message => message.kind === 'execution.submit').length, 0);
  } finally { await h.close(); }
});


test('revoked device can reconnect only to recover its already dispatched result', async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const original = await h.peer(credentials); await original.welcome();
    const execution = await h.execution(credentials.deviceId); h.gateway.submit(execution);
    await until(() => original.messages.some(m => m.kind === 'execution.submit'), 'Dispatch missing');
    h.gateway.revoke(credentials.deviceId); original.socket.terminate();
    await until(() => !!original.closed, 'Old connection did not close');
    const recovering = await h.peer(credentials);
    await recovering.welcome({ unsettledExecutions: [h.store.require<ExecutionRecord>('execution', execution.submit.executionId).snapshot] });
    await until(() => recovering.messages.some(m => m.kind === 'execution.query'), 'Recovery query missing');
    assert.equal(recovering.messages.some(m => m.kind === 'discovery.request' || m.kind === 'execution.submit'), false);
    assert.equal(h.gateway.list('test-user')[0]!.connectionState, 'revoked');
    recovering.send('execution.result', result(execution.submit.executionId));
    assert.equal((await h.gateway.wait(execution.submit.executionId)).snapshot.outcome, 'succeeded');
    assert.throws(() => h.auth.device(credentials.deviceCredential), denied('device_unauthorized'));
  } finally { await h.close(); }
});

test('owner can reauthorize a recovery-only device without replacing its identity or replaying work', async () => {
  const h = await rig();
  try {
    const credentials = h.pair(); const original = await h.peer(credentials); await original.welcome();
    const execution = await h.execution(credentials.deviceId); h.gateway.submit(execution);
    await until(() => original.messages.some(m => m.kind === 'execution.submit'), 'Initial dispatch missing');
    h.gateway.revoke(credentials.deviceId);
    await until(() => original.messages.some(m => m.kind === 'error' && m.payload.error.code === 'device_revoked'), 'Live revocation notice missing');
    original.socket.terminate(); await until(() => !!original.closed, 'Old connection still open');
    const recovery = await h.peer(credentials); await recovery.welcome({ unsettledExecutions: [execution.snapshot] });
    await until(() => recovery.messages.some(m => m.kind === 'error' && m.payload.error.code === 'device_revoked'), 'Recovery-only welcome must disclose revoked authorization');
    const before = h.store.require<ExecutionRecord>('execution', execution.submit.executionId);
    h.auth.accounts.push({ principalId: 'other', accountName: 'other', displayName: 'Other' });
    h.auth.grant('other', 'project-one');
    assert.throws(() => h.gateway.reauthorize('other', credentials.deviceId), denied('device_forbidden'));
    assert.equal(h.gateway.list('test-user')[0]!.connectionState, 'revoked');
    const restored = h.gateway.reauthorize('test-user', credentials.deviceId);
    assert.equal(restored.deviceId, credentials.deviceId); assert.equal(restored.connectionState, 'offline');
    assert.deepEqual(h.store.require<ExecutionRecord>('execution', execution.submit.executionId), before);
    await until(() => !!recovery.closed, 'Recovery channel must re-handshake');
    const ready = await h.peer(credentials); await ready.welcome();
    await until(() => ready.messages.some(m => m.kind === 'discovery.request'), 'Restored device did not discover documents');
    assert.equal(h.gateway.list('test-user')[0]!.connectionState, 'online');
    assert.equal(ready.messages.filter(m => m.kind === 'execution.submit').length, 0);
    assert.equal(h.store.all('device_authorization').length, 1);
    h.gateway.reauthorize('test-user', credentials.deviceId);
    assert.equal(h.store.all('device_authorization').length, 1, 'Repeated request is idempotent');
  } finally { await h.close(); }
});

test('local worker WSS capability, correlated reply, events and superseded epoch use the authenticated device channel',async()=>{
  const h=await rig();try{
    const credentials=h.pair(),peer=await h.peer(credentials);await peer.welcome({capabilities:{...capabilities,supportsLocalAgent:true}});
    assert.equal(h.gateway.supportsLocalAgent(credentials.deviceId),true);
    const pending=h.gateway.agentCommand(credentials.deviceId,{requestId:'inventory',projectId:'project-one',action:'inventory'});
    await until(()=>peer.messages.some(m=>m.kind==='local.agent.command'),'local command delivered');
    const message=peer.messages.find(m=>m.kind==='local.agent.command')!;
    peer.send('local.agent.reply',{requestId:'inventory',inventory:{deviceId:credentials.deviceId,runtime:{available:false,sandbox:'docker',mode:'tool-executor',protocolVersion:2,reason:'No test sandbox'},workspaces:[],servers:[]}},message.commandId);
    assert.equal((await pending).inventory?.runtime.available,false);
    const events: LocalAgentEvent[]=[];
    h.gateway.localAgentEvent=(device,event)=>{assert.equal(device,credentials.deviceId);events.push(event);};
    const event: LocalAgentEvent={jobId:'job',sequence:1,type:'progress',text:'Working',job:{jobId:'job',parentRunId:'run',deviceId:credentials.deviceId,workspaceId:'workspace',revision:1,phase:'running',outcome:null,eventSequence:1,scopeDigest:'scope',runtimeVersion:'test',outputs:[]}};
    peer.send('local.agent.event',event);
    await until(()=>events.length===1,'authenticated event delivered');
    assert.deepEqual(events[0],event);
    const replacement=await h.peer(credentials);await replacement.welcome({capabilities:{...capabilities,supportsLocalAgent:true}});
    const next={...event,sequence:2,job:{...event.job,revision:2,eventSequence:2}};
    peer.send('local.agent.event',next);
    await until(()=>peer.messages.some(m=>m.kind==='error'&&m.payload.error.code==='connection_stale'),'old epoch refused');
    assert.equal(events.length,1,'A superseded epoch cannot publish job events');
    replacement.send('local.agent.event',next);
    await until(()=>events.length===2,'replacement epoch event delivered');
    assert.deepEqual(events[1],next);
  }finally{await h.close();}
});

test('a Connector error for a local agent command settles the caller immediately instead of after the reply timeout',async()=>{
  const h=await rig();try{
    const credentials=h.pair(),peer=await h.peer(credentials);await peer.welcome({capabilities:{...capabilities,supportsLocalAgent:true}});
    const started=Date.now();
    const pending=h.gateway.agentCommand(credentials.deviceId,{requestId:'status',projectId:'project-one',action:'status',jobId:'job'});
    await until(()=>peer.messages.some(m=>m.kind==='local.agent.command'),'local command delivered');
    const message=peer.messages.find(m=>m.kind==='local.agent.command')!;
    peer.send('error',{error:{code:'invalid_contract',category:'validation',message:'Invalid LocalAgentReply.',retryPolicy:'never',traceId:'trace-1'}},message.commandId);
    await assert.rejects(pending,error=>error instanceof CloudError&&error.error.code==='invalid_contract');
    assert.ok(Date.now()-started<10_000,'settled by the error, not by the 60 s reply timeout');
  }finally{await h.close();}
});
