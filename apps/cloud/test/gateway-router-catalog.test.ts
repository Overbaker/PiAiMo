// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { assertContract, type CapabilityProfileEvidence, type DiscoveryResult, type TargetAddress } from '@aimo/contracts';
import { digest, id, now } from '../src/store.js';
import { createCloudSnapshot, scopeView } from '../src/durable/snapshot-adapter.js';
import { CachedHostTargets } from '../src/host/cached-targets.js';
import { catalogHash } from '../src/host/catalog.js';
import { catalogPolicyIdentity } from '../src/host/catalog-policy.js';
import { ConversationGate, success } from '../src/host/conversation-gate.js';
import { HostAdmissionService } from '../src/host/admission-service.js';
import { ExecutionIdentityLedger } from '../src/host/execution-identity.js';
import { ExecutionLinkReconciler } from '../src/host/link-reconciler.js';
import { actor, connectedDevice, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';
import { value } from './snapshot-fixture.js';

async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-router-catalog-'));
  const service = serviceAt(directory, new ManagedPiFactory(), true), task = newTask(service);
  const device = await connectedDevice(service, task.project.projectId, () => assert.fail('No execution dispatch'));
  t.after(async () => { await device.close(); rmSync(directory, { recursive: true, force: true }); });
  const deviceId = device.credentials.deviceId;
  await eventually(() => service.devices.observed(deviceId).capabilities.observedAt !== null, 'Initial discovery');
  const target: TargetAddress = { kind: 'router_local', deviceId };
  const state = { version: 'A', evidence: true, unknown: false, hold: false };
  const replies: (() => void)[] = [];
  const requests: { includeCapabilities: boolean; target?: TargetAddress }[] = [];
  const profile = (): CapabilityProfileEvidence['profile'] => ({ schemaVersion: 'aimo/capability-profile/v1', normalizerVersion: 1,
    targetKind: 'router', host: { product: 'AiMo.Router', productVersion: state.version, runtime: 'net48', runtimeVersion: '4.8' },
    plugins: [], lanes: [], connector: { build: 'build1', connectorPolicyVersion: 'policy1', transportCapabilities: ['supportsArtifacts', 'supportsCancel'] },
    router: { protocol: 3, version: state.version, features: [] }, policies: catalogPolicyIdentity() });
  const receive = (send: (kind: string, payload: unknown, commandId: string) => void) => (bytes: WebSocket.RawData) => {
    const message = JSON.parse(bytes.toString());
    if (message.kind !== 'discovery.request') return;
    requests.push(message.payload);
    // Capture discovery at request time: host probes may delay this reply across a router upgrade.
    const captured = { ...state }, capturedProfile = profile();
    const reply = () => {
      const observedAt = now(), unknown = captured.unknown || !message.payload.includeCapabilities;
      const response: DiscoveryResult = {
        targets: { deviceId, completeness: 'complete', observedAt, targets: [{ target, availability: 'Ready', displayName: 'Router', observation: { state: 'available', observedAt } }] },
        capabilities: { deviceId, catalogHash: digest(captured.version), observedAt, completeness: unknown ? 'unknown' : 'complete',
          routerStatus: 'Ready', hostStatus: 'NotAdvertised', codeLanes: [], supportsHostContinuation: false,
          operations: unknown ? [] : [{ name: 'router_operation', version: '1.0.0', source: 'router', targetKind: 'Any', scope: 'Host',
            mutability: 'read_only', parameterSchema: { type: 'object', properties: { version: { type: 'string', enum: [captured.version] } }, additionalProperties: false },
            fileParameterPointers: [], description: 'Router operation' }] },
        ...(captured.evidence ? { capabilityProfiles: [{ profile: capturedProfile, connectionEpoch: message.connectionEpoch,
          requestId: message.commandId, observedAt, complete: true }] } : {}),
      };
      // Change the catalog itself as well as its independently observed router identity.
      if (!unknown) response.capabilities.operations[0]!.description = `Router ${captured.version}`;
      send('discovery.result', response, message.commandId);
    };
    if (state.hold) replies.push(reply); else reply();
  };
  device.socket.removeAllListeners('message'); device.socket.on('message', receive(device.send));
  const reconnect = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${(device.http.server.address() as { port: number }).port}/connector/v1/channel`,
      { headers: { Authorization: 'Bearer ' + device.credentials.deviceCredential } });
    let epoch = '';
    socket.on('open', () => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId,
      connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: {
        maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
    const handler = receive((kind, payload, commandId) => socket.send(JSON.stringify(assertContract('DeviceEnvelope', {
      schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload }))));
    socket.on('message', bytes => { const message = JSON.parse(bytes.toString()); if (message.kind === 'welcome') epoch = message.connectionEpoch; else handler(bytes); });
    t.after(() => socket.terminate()); await eventually(() => !!epoch, 'Replacement connection'); return socket;
  };
  const context = { tenant: 'tenant', principalId: actor.principalId, projectId: task.project.projectId, conversationId: task.conversation.conversationId };
  const sessions = { store: service.store, devices: service.devices, getWorkingSet: () => ({ revision: 0, entries: [{ target, role: 'edit' }] }) } as unknown as Parameters<typeof createCloudSnapshot>[0];
  const authority = { authorize: () => success(undefined), device: () => success(undefined), execution: () => success(undefined),
    commitState: () => success({ context, scope: scopeView(sessions, context), frozen: false, epoch: 0, locked: false }) };
  const snapshot = createCloudSnapshot(sessions, authority, () => undefined), targets = new CachedHostTargets(snapshot, service.devices);
  const ledger = new ExecutionIdentityLedger(service.store, 'pair');
  const links = new ExecutionLinkReconciler(ledger, { read: async () => ({ pair: ledger.pair(), links: [] }),
    ensureLinkAndTracker: async () => {}, synchronizePair: async () => {}, orphan: async () => {} }, error => { throw error; });
  await links.reconcile();
  const admission = new HostAdmissionService(authority, new ConversationGate(), ledger, links, {
    target: (context, ref, write) => targets.resolve(context, ref, write), discovery: () => service.devices.observed(deviceId),
    scope: async () => success(scopeView(sessions, context)), scopeCurrent: () => success(scopeView(sessions, context)),
    receipt: async () => undefined, code: async () => assert.fail('No code read'), commitIntent: async () => {},
    createExecution: () => assert.fail('Stale catalogs must not allocate executions'),
  });
  const built = value(await snapshot.build(context)), committed = built.targets[0]!;
  const prepared = value(await admission.prepare(context, { taskId: 'task', callId: 'operation' }, {
    targetRef: committed.targetRef, call: { kind: 'operation', name: 'router_operation', version: '1.0.0', parameters: {} },
  }, { operationId: 'router/Any/Host/router_operation@1.0.0', catalogHash: catalogHash(service.devices.observed(deviceId, target).capabilities), hashSchemaVersion: 2 }));
  const reloadRequired = async () => {
    for (const result of [await snapshot.checkTarget(context, committed.targetRef, true),
      await targets.resolve(context, committed.targetRef, true), await admission.admit(context, prepared)]) {
      assert.ok(!result.ok); assert.equal(result.error.code, 'catalog_reload_required');
    }
  };
  return { service, device, deviceId, target, state, replies, requests, reconnect, context, snapshot, committed, built, reloadRequired };
}

for (const targeted of [false, true]) test(`ordinary ${targeted ? 'router-targeted' : 'inventory'} discovery replaces verified A with observed B`, async t => {
  const f = await fixture(t);
  const old = f.service.devices.observed(f.deviceId, f.target).capabilities;
  assert.ok(old.executableProfile);
  assert.equal(catalogHash(old), f.built.document.catalogs[0]!.catalogHash);
  f.state.version = 'B';
  const fresh = await f.service.devices.discover(f.deviceId, targeted ? f.target : undefined, true);
  const installed = f.service.devices.observed(f.deviceId, f.target).capabilities;
  assert.equal(catalogHash(installed), catalogHash(fresh.capabilities));
  assert.equal(installed.executableProfile, undefined, 'Ordinary discovery does not stamp an unverified profile');
  assert.notEqual(catalogHash(installed), catalogHash(old));
  await f.reloadRequired();
  value(await f.snapshot.refresh(f.context, { reason: 'Router upgrade' }));
  value(await f.snapshot.checkTarget(f.context, f.committed.targetRef, true));
  assert.equal(f.service.devices.observed(f.deviceId, f.target).capabilities.executableProfile!.router.version, 'B');
  assert.deepEqual(f.device.errors, []);
});

test('router epoch replacement invalidates A before discovery and then publishes B', async t => {
  const f = await fixture(t), epoch = f.service.devices.connectionEpoch(f.deviceId);
  f.state.version = 'B'; f.state.hold = true;
  await f.reconnect(); await eventually(() => f.replies.length === 1, 'Replacement inventory pending');
  assert.notEqual(f.service.devices.connectionEpoch(f.deviceId), epoch);
  assert.equal(f.service.devices.observed(f.deviceId, f.target).capabilities.completeness, 'unknown');
  assert.equal(f.service.devices.observed(f.deviceId, f.target).capabilities.executableProfile, undefined);
  f.state.hold = false; f.replies.shift()!();
  await eventually(() => f.service.devices.observed(f.deviceId).capabilities.observedAt !== null, 'Replacement inventory');
  await f.reloadRequired();
});

test('unknown router discovery invalidates verified A instead of retaining its write catalog', async t => {
  const f = await fixture(t); f.state.unknown = true; f.state.evidence = false;
  await f.service.devices.discover(f.deviceId, f.target, true);
  assert.equal(f.service.devices.observed(f.deviceId, f.target).capabilities.completeness, 'unknown');
  assert.deepEqual(f.service.devices.observed(f.deviceId, f.target).capabilities.operations, []);
  await f.reloadRequired();
});

test('inventory B invalidates the separate router-targeted A reuse cache', async t => {
  const f = await fixture(t);
  await f.service.devices.discover(f.deviceId, f.target);
  await f.service.devices.discover(f.deviceId, f.target);
  assert.equal(f.requests.at(-1)!.includeCapabilities, false, 'The fixture exercises target-only refresh');
  f.state.version = 'B';
  const fresh = await f.service.devices.discover(f.deviceId, undefined, true);
  const reused = await f.service.devices.discover(f.deviceId, f.target);
  assert.equal(f.requests.at(-1)!.includeCapabilities, true, 'The superseded router cache must refetch');
  assert.equal(catalogHash(reused.capabilities), catalogHash(fresh.capabilities));
  assert.equal(catalogHash(f.service.devices.observed(f.deviceId, f.target).capabilities), catalogHash(fresh.capabilities));
  await f.reloadRequired();
});

test('router identity B during target-only refresh forces a complete B catalog before reusing A', async t => {
  const f = await fixture(t);
  await f.service.devices.discover(f.deviceId, f.target);
  f.state.version = 'B';
  const before = f.requests.length;
  const fresh = await f.service.devices.discover(f.deviceId, f.target);
  assert.deepEqual(f.requests.slice(before).map(request => request.includeCapabilities), [false, true]);
  assert.deepEqual(fresh.capabilities.operations[0]!.parameterSchema.properties!.version.enum, ['B']);
  assert.deepEqual(f.service.devices.observed(f.deviceId, f.target).capabilities.operations, fresh.capabilities.operations);
  await f.reloadRequired();
});

for (const reconnect of [false, true]) test(`delayed snapshot A cannot replace ${reconnect ? 'a new epoch' : 'observed B'}`, async t => {
  const f = await fixture(t);
  const old = f.service.devices.observed(f.deviceId, f.target).capabilities;
  const observation = await f.service.devices.discover(f.deviceId, undefined, true, true);
  const binding = { epoch: f.service.devices.connectionEpoch(f.deviceId), generation: f.service.devices.discoveryGeneration(observation), observation };
  f.state.version = 'B';
  if (reconnect) {
    f.state.hold = true; await f.reconnect(); await eventually(() => f.replies.length === 1, 'Reconnect discovery pending');
    f.service.devices.cacheInstanceCatalog(f.target, old, binding);
    assert.equal(f.service.devices.observed(f.deviceId, f.target).capabilities.completeness, 'unknown');
    f.state.hold = false; f.replies.shift()!();
    await eventually(() => f.service.devices.observed(f.deviceId).capabilities.observedAt !== null, 'Reconnect discovery complete');
  } else await f.service.devices.discover(f.deviceId, f.target, true);
  const newest = f.service.devices.observed(f.deviceId, f.target).capabilities;
  f.service.devices.cacheInstanceCatalog(f.target, old, binding);
  assert.deepEqual(f.service.devices.observed(f.deviceId, f.target).capabilities, newest);
  await f.reloadRequired();
});

for (const olderTargeted of [false, true]) test(`delayed ${olderTargeted ? 'router-targeted' : 'inventory'} A cannot supersede accepted B or admit stale A`, async t => {
  const f = await fixture(t);
  f.state.hold = true;
  const older = f.service.devices.discover(f.deviceId, olderTargeted ? f.target : undefined, true, true);
  const rejected = assert.rejects(older, (error: unknown) => (error as { error: { code: string } }).error.code === 'discovery_superseded');
  await eventually(() => f.replies.length === 1, 'A reply held after discovery');
  f.state.version = 'B'; f.state.hold = false;
  const newer = await f.service.devices.discover(f.deviceId, olderTargeted ? undefined : f.target, true, true);
  const installed = f.service.devices.observed(f.deviceId, f.target).capabilities;
  f.replies.shift()!(); await rejected;
  assert.deepEqual(f.service.devices.observed(f.deviceId, f.target).capabilities, installed);
  assert.equal(catalogHash(f.service.devices.observed(f.deviceId).capabilities), catalogHash(newer.capabilities), 'Delayed A cannot publish an inventory observation');
  await f.reloadRequired();
  const reused = await f.service.devices.discover(f.deviceId, olderTargeted ? f.target : undefined);
  assert.deepEqual(reused.capabilities.operations[0]!.parameterSchema.properties!.version.enum, ['B'], 'Delayed A cannot populate either reuse cache');
  value(await f.snapshot.refresh(f.context, { reason: 'Verify accepted B' }));
  assert.equal(f.service.devices.observed(f.deviceId, f.target).capabilities.executableProfile!.router.version, 'B');
  assert.deepEqual(f.device.errors, []);
});

test('snapshot publication requires the accepted generation even while a newer reply is pending', async t => {
  const f = await fixture(t), verified = f.service.devices.observed(f.deviceId, f.target).capabilities;
  const observation = await f.service.devices.discover(f.deviceId, undefined, true, true);
  const binding = { epoch: f.service.devices.connectionEpoch(f.deviceId), generation: f.service.devices.discoveryGeneration(observation), observation };
  assert.ok(binding.generation);
  assert.equal(f.service.devices.observed(f.deviceId, f.target).capabilities.executableProfile, undefined);
  f.state.hold = true; f.state.version = 'B';
  const newer = f.service.devices.discover(f.deviceId, f.target, true, true);
  await eventually(() => f.replies.length === 1, 'B reply held');
  f.service.devices.cacheInstanceCatalog(f.target, verified, binding);
  assert.equal(f.service.devices.observed(f.deviceId, f.target).capabilities.executableProfile, undefined, 'Pending newer discovery invalidates the older publication token');
  f.replies.shift()!(); await newer;
  f.service.devices.cacheInstanceCatalog(f.target, verified, binding);
  assert.deepEqual(f.service.devices.observed(f.deviceId, f.target).capabilities.operations[0]!.parameterSchema.properties!.version.enum, ['B']);
  await f.reloadRequired();
});
