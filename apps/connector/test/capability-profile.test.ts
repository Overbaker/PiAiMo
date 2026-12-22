// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { RouterAdapter, type RouterPort } from '../src/router.js';
import { readFileSync } from 'node:fs';
import { catalogPolicyIdentity } from '../src/capability-profile.js';
import { FakeArtifacts } from './helpers.js';

const host = '11111111-1111-4111-8111-111111111111', gh = '33333333-3333-4333-8333-333333333333', doc = '22222222-2222-4222-8222-222222222222';
const mvid = '44444444-4444-4444-8444-444444444444';
const context = { connectionEpoch: 'epoch', requestId: 'request', build: 'sha256:build', transportCapabilities: ['supportsArtifacts'] };
function fixture() {
  const status: Record<string, unknown> = { Version: '0.1.0', StartedUtc: '2026-10-12T00:00:00Z' };
  const rhino = { HostInstanceId: host, Kind: 'Rhino', State: 'Ready', ProductVersion: '8.25', ProcessId: 123,
    ProcessStartUtc: '2026-10-12T00:00:00Z', Documents: [{ DocumentId: doc }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready', CatalogHash: 'rhino-hash' }] };
  const grasshopper = { ...rhino, HostInstanceId: gh, Kind: 'Grasshopper', Lanes: [{ Name: 'AiMo.Grasshopper', State: 'Ready', CatalogHash: 'gh-hash' }] };
  const payload = { Runtime: 'rhino', RuntimeVersion: '8.25', Complete: true, Assemblies: [{ Name: 'Plugin', Version: '1.0.0.0', ModuleVersionId: mvid }] };
  let failed = false, probes = 0, fetches = 0, version = '1.1.0';
  const router: RouterPort = { validatedControlVersion: 3, status: async () => { if (failed) throw new Error('offline'); return status; }, listInstances: async () => [rhino, grasshopper],
    describeCapabilities: async () => ({ Operations: [] }), describeLane: async () => { fetches++; return { CatalogHash: 'rhino-hash', Operations: [{ Name: 'observe_runtime_environment', Version: version, Scope: 'RhinoDocument', TargetKind: 'Rhino', Mutability: 'ReadOnly', ParameterSchema: '{"type":"object"}' }] }; },
    execute: async request => { assert.equal(request.operationVersion, version); probes++; return { Success: true, Payload: payload }; },
    sequence: async () => ({}), compose: async () => ({}), getRun: async () => ({}), cancelRun: async () => '' };
  const adapter = new RouterAdapter('device', router, new FakeArtifacts());
  return { status, rhino, grasshopper, payload, router, adapter, fail: () => { failed = true; }, setProbeVersion: (value: string) => { version = value; }, probes: () => probes, fetches: () => fetches,
    discover: () => adapter.discover({ includeTargets: true, includeCapabilities: true, observeCapabilityProfiles: true }, context) };
}

test('P41: real RouterStatus without Features means none; protocol is validated frame evidence', async () => {
  const f = fixture(), profiles = (await f.discover()).capabilityProfiles!;
  assert.equal(profiles[1]!.profile.router.protocol, 3); assert.deepEqual(profiles[1]!.profile.router.features, []);
  assert.equal(profiles[1]!.complete, true); assert.equal(profiles[2]!.complete, true);
  assert.deepEqual(profiles[1]!.profile.plugins, [{ name: 'Plugin', version: '1.0.0.0', moduleVersionId: mvid }]);
  f.status.Features = ['ObservedEffects', 'OperationKeepInputs'];
  assert.deepEqual((await f.discover()).capabilityProfiles![1]!.profile.router.features, f.status.Features);
  assert.equal(f.probes(), 2); assert.equal(f.fetches(), 1);
});

test('P41: failed status, absent documents, partial capture and unmatched GH process are incomplete', async () => {
  const failed = fixture(); failed.fail();
  assert.equal((await failed.discover()).capabilityProfiles![0]!.complete, false);
  const missing = fixture(); missing.rhino.Documents = [];
  assert.equal((await missing.discover()).capabilityProfiles![1]!.complete, false); assert.equal(missing.probes(), 0);
  const partial = fixture(); partial.payload.Complete = false;
  assert.equal((await partial.discover()).capabilityProfiles![1]!.complete, false);
  const missingMvid = fixture(); delete (missingMvid.payload.Assemblies[0] as { ModuleVersionId?: string }).ModuleVersionId;
  assert.equal((await missingMvid.discover()).capabilityProfiles![1]!.complete, false);
  const mismatch = fixture(); mismatch.grasshopper.ProcessId++;
  assert.equal((await mismatch.discover()).capabilityProfiles![2]!.complete, false);
  const reusedPid = fixture(); reusedPid.grasshopper.ProcessStartUtc = '2026-10-13T00:00:00Z';
  assert.equal((await reusedPid.discover()).capabilityProfiles![2]!.complete, false);
});

test('P41: a Router DateTimeOffset process start is normalized to the contract UTC form', async () => {
  const f = fixture(); f.rhino.ProcessStartUtc = '2026-10-13T03:34:12.3123033+00:00'; f.grasshopper.ProcessStartUtc = f.rhino.ProcessStartUtc;
  const profiles = (await f.discover()).capabilityProfiles!;
  assert.equal(profiles[1]!.processStartUtc, '2026-10-13T03:34:12.312Z'); assert.equal(profiles[2]!.processStartUtc, '2026-10-13T03:34:12.312Z');
  assert.equal(profiles[2]!.complete, true);
});

test('P41: direct execution discovery never collects profiles or probes unadvertised versions', async () => {
  const f = fixture();
  await f.adapter.discover({ includeTargets: true, includeCapabilities: false });
  assert.equal(f.probes(), 0); assert.equal(f.fetches(), 0);
  delete (f.router as { validatedControlVersion?: number }).validatedControlVersion;
  assert.equal((await f.discover()).capabilityProfiles![1]!.complete, false);
});

test('P41: generated client exposes only an accepted Router frame version', async () => {
  const { createServer } = await import('node:net');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { RouterClient } = await import('../src/generated/router-client.js');
  const directory = mkdtempSync(join(import.meta.dirname, '.profile-frame-')), path = join(directory, 'router.sock');
  let version = 4;
  const server = createServer(socket => socket.once('data', () => {
    const body = Buffer.from(JSON.stringify({ V: version, Kind: 'Status', Router: { Version: '1' } }));
    const header = Buffer.alloc(4); header.writeUInt32LE(body.length); socket.end(Buffer.concat([header, body]));
  }));
  try {
    await new Promise<void>(resolve => server.listen(path, resolve));
    const client = new RouterClient(undefined, path);
    await assert.rejects(client.status()); assert.equal(client.validatedControlVersion, undefined);
    version = 3;
    await client.status(); assert.equal(client.validatedControlVersion, 3);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(directory, { recursive: true, force: true }); }
});

test('P41: advertised 1.0.0 contributes partial facts; unknown versions never execute', async () => {
  const legacy = fixture(); legacy.setProbeVersion('1.0.0');
  const observed = (await legacy.discover()).capabilityProfiles![1]!;
  assert.equal(observed.complete, false); assert.equal(observed.profile.host.runtime, 'rhino');
  assert.equal(observed.profile.plugins[0]!.moduleVersionId, undefined); assert.equal(legacy.probes(), 1);
  const unknown = fixture(); unknown.setProbeVersion('2.0.0');
  assert.equal((await unknown.discover()).capabilityProfiles![1]!.complete, false); assert.equal(unknown.probes(), 0);
});

test('reconnect and ordinary discovery make zero runtime probes until admission explicitly requests them', async () => {
  const { DeviceSession } = await import('../src/channel.js');
  const { ConnectorEngine } = await import('../src/engine.js');
  const { harness } = await import('./helpers.js');
  const h = harness(), f = fixture(), engine = new ConnectorEngine('device', h.journal, f.adapter);
  const messages: string[] = [];
  let session: InstanceType<typeof DeviceSession> | undefined;
  try {
    for (const epoch of ['first-connection', 'reconnected']) {
      session = new DeviceSession({ credentials: { deviceId: 'device', deviceCredential: 'secret', channelUrl: 'wss://cloud.test/connector/v1/channel', protocolVersion: 'aimo/v1' }, connectorInstanceId: host, cloudUrl: 'https://cloud.test', engine }, text => messages.push(text));
      session.welcome({ schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device', protocolVersion: 'aimo/v1', connectionEpoch: epoch, heartbeatIntervalMs: 1000, maxMessageBytes: 4 * 1024 * 1024, serverTime: new Date().toISOString() });
      await session.receive(JSON.stringify({ schemaVersion: 'aimo/v1', kind: 'discovery.request', connectionEpoch: epoch, commandId: 'inventory', sentAt: new Date().toISOString(), payload: { includeTargets: true, includeCapabilities: true } }));
    }
    assert.equal(f.probes(), 0); assert.equal(f.fetches(), 0);
    const ordinary = JSON.parse(messages.at(-1)!);
    assert.equal(ordinary.payload.capabilityProfiles[1].complete, false);
    await session!.receive(JSON.stringify({ schemaVersion: 'aimo/v1', kind: 'discovery.request', connectionEpoch: 'reconnected', commandId: 'admission', sentAt: new Date().toISOString(), payload: { includeTargets: true, includeCapabilities: true, observeCapabilityProfiles: true } }));
    assert.equal(f.probes(), 1); assert.equal(JSON.parse(messages.at(-1)!).payload.capabilityProfiles[1].complete, true);
  } finally { session?.close(); h.close(); }
});

test('Connector policy digests match the canonical policy fixture', () => {
  const expected = JSON.parse(readFileSync(new URL('../../../packages/contracts/test/data/capability-policy-digests.json', import.meta.url), 'utf8'));
  assert.deepEqual(catalogPolicyIdentity(), expected);
});

test('router-only completeness never promotes an inventory-only response used for cached merging', async () => {
  const f = fixture();
  const full = await f.adapter.discover({ includeTargets: true, includeCapabilities: true }, context);
  assert.equal(full.capabilities.completeness, 'complete'); assert.equal(full.capabilities.operations.some(operation => operation.source === 'host'), false);
  const inventory = await f.adapter.discover({ includeTargets: true, includeCapabilities: false }, context);
  assert.equal(inventory.capabilities.completeness, 'unknown'); assert.equal(f.probes(), 0);
});
