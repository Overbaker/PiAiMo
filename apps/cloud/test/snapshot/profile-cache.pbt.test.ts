// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { canonicalJson, assertContract } from '@aimo/contracts';
import type { CapabilityProfileEvidence, CapabilityCatalog, DiscoveryResult, Device, TargetAddress } from '@aimo/contracts';
import { ProfileCatalogCache, eligibleProfile, profileEvidence, attachCatalog } from '../../src/host/profile-cache.js';
import { catalogPolicyIdentity } from '../../src/host/catalog-policy.js';
import { readFileSync } from 'node:fs';
const policyDigests = JSON.parse(readFileSync(new URL('../../../../packages/contracts/test/data/capability-policy-digests.json', import.meta.url), 'utf8'));
import { catalogHash, normalizeProfile, normalizeCatalog } from '../../src/host/catalog.js';
import { discoverHostInstances } from '../../src/host/instance-discovery.js';
import { instanceCatalogKey } from '../../src/host/instance-catalog.js';
import { DeviceGateway } from '../../src/gateway.js';
import { CachedHostTargets } from '../../src/host/cached-targets.js';
import { capabilityProfileKey } from '../../src/host/catalog.js';
import { instanceCapabilityProfile } from '../../src/host/instance-catalog.js';
import { buildSnapshot } from '../../src/host/snapshot.js';

const host = '11111111-1111-4111-8111-111111111111', document = '22222222-2222-4222-8222-222222222222';
function fixture() {
  const target: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: host, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: document };
  const catalog: CapabilityCatalog = { deviceId: 'device', catalogHash: 'sha256:' + '0'.repeat(64), observedAt: '2026-10-12T00:00:00Z', completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', codeLanes: ['CSharpCode'], supportsHostContinuation: false,
    operations: [{ name: 'write', version: '1', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', mutability: 'mutating', parameterSchema: { type: 'object' }, fileParameterPointers: [], description: 'Write' }] };
  const plugins = [{ name: 'Plugin', version: '1.0.0.0', moduleVersionId: '33333333-3333-4333-8333-333333333333' },
    { name: 'Grasshopper', version: '8.0.0.0', moduleVersionId: '55555555-5555-4555-8555-555555555555' }];
  const evidence: CapabilityProfileEvidence = { profile: { schemaVersion: 'aimo/capability-profile/v1', normalizerVersion: 1, targetKind: 'Rhino', host: { product: 'Rhino', productVersion: '8.25', runtime: 'rhino', runtimeVersion: '8.25.1' }, plugins,
    lanes: [{ name: 'AiMo.Rhino', catalogHash: 'lane-v1' }], connector: { build: 'build1', connectorPolicyVersion: 'aimo/connector-policy/v1', transportCapabilities: ['supportsArtifacts'] }, router: { protocol: 3, version: '1', features: ['ObservedEffects'] }, policies: catalogPolicyIdentity() },
    hostInstanceId: host, processId: 1, processStartUtc: '2026-10-12T00:00:00Z', connectionEpoch: 'epoch', requestId: 'request', observedAt: '2026-10-12T00:00:00Z', complete: true,
    runtimeObservation: { hostInstanceId: host, runtime: 'rhino', runtimeVersion: '8.25.1', observedAt: '2026-10-12T00:00:00Z', complete: true, assemblies: structuredClone(plugins) } };
  evidence.catalogLaneFingerprints = structuredClone(evidence.profile.lanes);
  const observation: DiscoveryResult = { capabilities: catalog, targets: { deviceId: 'device', completeness: 'complete', observedAt: catalog.observedAt, targets: [{ target, displayName: 'Document', availability: 'Ready', observation: { state: 'available', observedAt: catalog.observedAt } }] }, capabilityProfiles: [evidence] };
  const devices: Device[] = [{ deviceId: 'device', displayName: 'Device', connectionState: 'online', connectionEpoch: 'epoch', connectorVersion: '0.1.0', observedAt: null, ownerPrincipalId: 'owner' }];
  let fetches = 0, inventories = 0, epoch = 'epoch';
  const stored = new Map<string, CapabilityCatalog>();
  const gateway = { connectionEpoch: () => epoch,
    observed: (_device: string, selected?: TargetAddress) => ({ ...structuredClone(observation), capabilities: structuredClone(selected ? stored.get(instanceCatalogKey(selected)) ?? catalog : catalog) }),
    cacheInstanceCatalog: (selected: TargetAddress, value: CapabilityCatalog) => { stored.set(instanceCatalogKey(selected), structuredClone(value)); },
    async discover(_device: string, selected?: TargetAddress) { selected ? fetches++ : inventories++; return structuredClone(observation); } };
  return { target, catalog, evidence, observation, devices, gateway, stored, fetches: () => fetches, inventories: () => inventories, reconnect(value: string) { epoch = value; devices[0]!.connectionEpoch = value; evidence.connectionEpoch = value; } };
}

test('P39: complete independently bound profiles reuse across admissions and reconnects with zero targeted fetches', async () => {
  const f = fixture(); assertContract('DiscoveryResult', f.observation);
  const first = buildSnapshot(await discoverHostInstances(f.devices, f.gateway, 'tenant'), 0, 'first');
  assert.equal(f.fetches(), 1);
  f.reconnect('replacement'); f.evidence.requestId = 'fresh-request'; f.evidence.observedAt = '2026-10-13T00:00:00Z';
  f.observation.targets.observedAt = '2026-10-13T00:00:00Z'; f.evidence.runtimeObservation!.observedAt = '2026-10-13T00:00:00Z';
  f.evidence.processId = 2; f.evidence.processStartUtc = '2026-10-13T00:00:00Z';
  const second = buildSnapshot(await discoverHostInstances(f.devices, f.gateway, 'tenant'), 0, 'second');
  assert.equal(f.fetches(), 1); assert.equal(f.inventories(), 2); assert.deepEqual(second.document.catalogs, first.document.catalogs);
  assert.equal(f.stored.get(instanceCatalogKey(f.target))!.runtimeEnvironments![0]!.observedAt, f.evidence.runtimeObservation!.observedAt);
  await discoverHostInstances(f.devices, f.gateway, 'other-tenant'); assert.equal(f.fetches(), 2);
});

test('P39/P40: missing or incomplete evidence never reads or populates reusable catalogs', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom('absent', 'partial', 'mvid', 'epoch', 'process', 'runtime', 'cachedRuntime'), async mutation => {
    const f = fixture(); await discoverHostInstances(f.devices, f.gateway, 'tenant');
    if (mutation === 'absent') delete f.observation.capabilityProfiles;
    if (mutation === 'partial') f.evidence.complete = false;
    if (mutation === 'mvid') delete f.evidence.profile.plugins[0]!.moduleVersionId;
    if (mutation === 'epoch') f.evidence.connectionEpoch = 'obsolete';
    if (mutation === 'process') delete f.evidence.processStartUtc;
    if (mutation === 'cachedRuntime') f.evidence.runtimeObservation!.observedAt = '2026-10-11T00:00:00Z';
    if (mutation === 'runtime') delete f.evidence.runtimeObservation;
    await discoverHostInstances(f.devices, f.gateway, 'tenant');
    await discoverHostInstances(f.devices, f.gateway, 'tenant'); assert.equal(f.fetches(), 3);
  }), { numRuns: 24 });
});

test('P39: a failed inventory cannot substitute cached profile evidence', async () => {
  const f = fixture(); await discoverHostInstances(f.devices, f.gateway, 'tenant');
  const old = f.gateway.discover;
  f.gateway.discover = async (device, target) => { if (!target) throw new Error('inventory failed'); return old(device, target); };
  await discoverHostInstances(f.devices, f.gateway, 'tenant'); assert.equal(f.fetches(), 2);
});

test('P22: each executable profile dimension changes semantic catalog hash', () => {
  fc.assert(fc.property(fc.constantFrom('product', 'runtime', 'assemblyName', 'assemblyVersion', 'mvid', 'laneName', 'laneHash', 'build', 'policyVersion', 'protocol', 'routerVersion', 'feature', 'transport', 'filePolicy', 'outputPolicy', 'savePolicy'), fc.integer({ min: 1, max: 10000 }), (dimension, suffix) => {
    const f = fixture(), input = { ...f.catalog, executableProfile: f.evidence.profile }, before = catalogHash(input), profile = structuredClone(f.evidence.profile);
    if (dimension === 'product') profile.host.productVersion += String(suffix);
    if (dimension === 'runtime') profile.host.runtimeVersion += String(suffix);
    if (dimension === 'assemblyName') profile.plugins[0]!.name += String(suffix);
    if (dimension === 'assemblyVersion') profile.plugins[0]!.version += String(suffix);
    if (dimension === 'mvid') profile.plugins[0]!.moduleVersionId = '44444444-4444-4444-8444-444444444444';
    if (dimension === 'laneName') profile.lanes[0]!.name += String(suffix);
    if (dimension === 'laneHash') profile.lanes[0]!.catalogHash += String(suffix);
    if (dimension === 'build') profile.connector.build += String(suffix);
    if (dimension === 'policyVersion') profile.connector.connectorPolicyVersion += String(suffix);
    if (dimension === 'protocol') profile.router.protocol! += suffix;
    if (dimension === 'routerVersion') profile.router.version += String(suffix);
    if (dimension === 'feature') profile.router.features!.push('NewFeature');
    if (dimension === 'transport') profile.connector.transportCapabilities.push('supportsCancel');
    if (dimension === 'filePolicy') profile.policies.fileBinding.ruleDigest += String(suffix);
    if (dimension === 'outputPolicy') profile.policies.managedOutput.ruleDigest += String(suffix);
    if (dimension === 'savePolicy') profile.policies.documentSave.ruleDigest += String(suffix);
    assert.notEqual(catalogHash({ ...input, executableProfile: profile }), before, dimension);
    assert.equal(catalogHash({ ...input, deviceId: 'other', observedAt: null, completeness: 'partial', hostStatus: 'Unknown', runtimeEnvironments: [f.evidence.runtimeObservation!] }), before);
    assert.equal(canonicalJson(normalizeProfile(profile)), canonicalJson(normalizeProfile({ ...profile, plugins: [...profile.plugins].reverse(), lanes: [...profile.lanes].reverse(), router: { ...profile.router, features: [...profile.router.features!].reverse() } })));
  }), { numRuns: 160 });
});

test('cache is isolated, LRU bounded, single-flight and disables conflicting profiles', async () => {
  const cache = new ProfileCatalogCache(), f = fixture();
  for (let i = 0; i < 128; i++) cache.put('tenant', String(i), f.catalog);
  cache.get('tenant', '0'); cache.put('tenant', '128', f.catalog);
  assert.ok(cache.get('tenant', '0')); assert.equal(cache.get('tenant', '1'), undefined); assert.equal(cache.get('other', '0'), undefined);
  let calls = 0;
  const results = await Promise.all(Array.from({ length: 10 }, () => cache.load('tenant', 'flight', async () => { calls++; return f.catalog; })));
  assert.equal(calls, 1); assert.ok(results.every(Boolean));
  cache.put('tenant', 'flight', { ...f.catalog, operations: [] });
  assert.equal(cache.get('tenant', 'flight'), undefined); assert.equal(cache.put('tenant', 'flight', f.catalog), undefined);
  results[0]!.operations.length = 0; assert.ok(cache.get('tenant', '0')!.operations.length);
});

test('Cloud policy digests match the canonical policy fixture', () => { assert.deepEqual(catalogPolicyIdentity(), policyDigests); });

test('P39: lane changes during fetch retry once; unstable or superseded results are partial and uncached', async () => {
  const f = fixture(), original = f.gateway.discover;
  let changes = 0;
  f.gateway.discover = async (device, target) => {
    if (target && changes++ < 1) { f.evidence.profile.lanes[0]!.catalogHash = 'changed'; f.evidence.catalogLaneFingerprints = structuredClone(f.evidence.profile.lanes); }
    return original(device, target);
  };
  const result = await discoverHostInstances(f.devices, f.gateway, 'tenant'); assert.equal(f.fetches(), 2); assert.equal(result.profiles[0]!.catalog!.completeness, 'complete');
  const unstable = fixture(), fetch = unstable.gateway.discover;
  unstable.gateway.discover = async (device, target) => { if (target) { unstable.evidence.profile.lanes[0]!.catalogHash += 'x'; unstable.evidence.catalogLaneFingerprints = structuredClone(unstable.evidence.profile.lanes); } return fetch(device, target); };
  assert.equal((await discoverHostInstances(unstable.devices, unstable.gateway, 'tenant')).profiles[0]!.catalog!.completeness, 'partial'); assert.equal(unstable.fetches(), 2);
  const stale = fixture(), discover = stale.gateway.discover;
  stale.gateway.discover = async (device, target) => { const value = await discover(device, target); if (target) stale.reconnect('superseded'); return value; };
  assert.equal((await discoverHostInstances(stale.devices, stale.gateway, 'tenant')).profiles[0]!.catalog!.completeness, 'partial');
  assert.equal(eligibleProfile(stale.target, profileEvidence(stale.target, stale.observation.capabilityProfiles), 'epoch'), false);
});

test('cached missing mutability preserves the default-write catalog identity', () => {
  const f = fixture(); delete f.catalog.operations[0]!.mutability;
  const input = { ...f.catalog, executableProfile: f.evidence.profile };
  assert.equal(catalogHash(attachCatalog(normalizeCatalog(input), f.catalog, f.evidence)), catalogHash(input));
});

test('P39: incomplete evidence reporting B evicts cached A and disables A-to-B-to-A reuse', async () => {
  const f = fixture();
  const first = await discoverHostInstances(f.devices, f.gateway, 'tenant');
  assert.equal(first.profiles[0]!.catalog!.operations[0]!.name, 'write'); assert.equal(f.fetches(), 1);
  f.evidence.complete = false; f.catalog.operations[0]!.name = 'changed';
  const second = await discoverHostInstances(f.devices, f.gateway, 'tenant');
  assert.equal(second.profiles[0]!.catalog!.operations[0]!.name, 'changed'); assert.equal(f.fetches(), 2);
  f.evidence.complete = true;
  const third = await discoverHostInstances(f.devices, f.gateway, 'tenant');
  assert.equal(third.profiles[0]!.catalog!.operations[0]!.name, 'changed'); assert.equal(f.fetches(), 3);
  f.catalog.operations[0]!.name = 'write';
  await discoverHostInstances(f.devices, f.gateway, 'tenant'); assert.equal(f.fetches(), 4);
  await discoverHostInstances(f.devices, f.gateway, 'tenant'); assert.equal(f.fetches(), 5);
});

test('partial evidence never seeds an entry even when its targeted catalog is complete', async () => {
  const f = fixture(); f.evidence.complete = false;
  await discoverHostInstances(f.devices, f.gateway, 'tenant'); assert.equal(f.fetches(), 1);
  f.evidence.complete = true;
  await discoverHostInstances(f.devices, f.gateway, 'tenant'); assert.equal(f.fetches(), 2);
  await discoverHostInstances(f.devices, f.gateway, 'tenant'); assert.equal(f.fetches(), 2);
});

test('a contradictory partial fetch prevents an already pending cache hit from restoring A', async () => {
  const f = fixture(); await discoverHostInstances(f.devices, f.gateway, 'tenant');
  const cachedAdmission = discoverHostInstances(f.devices, f.gateway, 'tenant');
  f.evidence.complete = false; f.catalog.operations[0]!.name = 'changed';
  const partialAdmission = discoverHostInstances(f.devices, f.gateway, 'tenant');
  const [cached, partial] = await Promise.all([cachedAdmission, partialAdmission]);
  assert.equal(partial.profiles[0]!.catalog!.operations[0]!.name, 'changed');
  assert.equal(cached.profiles[0]!.catalog!.operations[0]!.name, 'changed');
  assert.equal(f.fetches(), 3);
});

test('partial descriptors can be fingerprinted for integrity checks without shared-cache reads or verified persistence', async () => {
  const f = fixture(); f.evidence.complete = false;
  const original = ProfileCatalogCache.prototype.get;
  let reads = 0, persisted = 0;
  ProfileCatalogCache.prototype.get = function(tenant, key) { reads++; return original.call(this, tenant, key); };
  f.gateway.cacheInstanceCatalog = () => { persisted++; };
  try {
    const first = await discoverHostInstances(f.devices, f.gateway, 'tenant');
    const second = await discoverHostInstances(f.devices, f.gateway, 'tenant');
    assert.equal(reads, 0); assert.equal(persisted, 0); assert.equal(f.fetches(), 2);
    assert.equal(first.profiles[0]!.catalog!.executableProfile, undefined);
    assert.equal(second.profiles[0]!.profile.semanticProfile, undefined);
  } finally { ProfileCatalogCache.prototype.get = original; }
});

test('ineligible complete evidence never stamps or persists an executable profile', async () => {
  for (const cause of ['epoch', 'process', 'mvid', 'runtime', 'time'] as const) {
    const f = fixture(); let persisted = 0; f.gateway.cacheInstanceCatalog = () => { persisted++; };
    if (cause === 'epoch') f.evidence.connectionEpoch = 'obsolete';
    if (cause === 'process') delete f.evidence.processStartUtc;
    if (cause === 'mvid') delete f.evidence.profile.plugins[0]!.moduleVersionId;
    if (cause === 'runtime') delete f.evidence.runtimeObservation;
    if (cause === 'time') f.evidence.runtimeObservation!.observedAt = '2026-10-11T00:00:00Z';
    const result = await discoverHostInstances(f.devices, f.gateway, 'tenant');
    assert.equal(persisted, 0, cause); assert.equal(result.profiles[0]!.catalog!.executableProfile, undefined, cause);
  }
});


test('router snapshots and installed target checks share the verified catalog and profile, including evidence removal', async () => {
  const f = fixture();
  const target: TargetAddress = { kind: 'router_local', deviceId: 'device' };
  f.observation.targets.targets[0]!.target = target;
  f.catalog.codeLanes = [];
  f.catalog.operations = [{ ...f.catalog.operations[0]!, source: 'router', targetKind: 'Any', scope: 'Host' }];
  f.evidence.profile.targetKind = 'router';
  delete f.evidence.hostInstanceId; delete f.evidence.processId; delete f.evidence.processStartUtc; delete f.evidence.runtimeObservation;
  f.gateway.observed = (deviceId, selected) => DeviceGateway.prototype.observed.call({ store: {
    get(bucket, key) {
      if (bucket === 'discovery') return structuredClone(f.observation);
      if (bucket === 'device') return { device: f.devices[0] };
      if (bucket === 'router_capability_catalog') return { epoch: f.devices[0]!.connectionEpoch, capabilities: structuredClone(f.stored.get(key)) };
      return structuredClone(f.stored.get(key));
    },
  } } as never, deviceId, selected);
  for (const verified of [true, false]) {
    if (!verified) delete f.observation.capabilityProfiles;
    const snapshot = buildSnapshot(await discoverHostInstances(f.devices, f.gateway, 'tenant'), 0, 'router');
    const committed = snapshot.targets[0]!;
    const installed = f.gateway.observed('device', target).capabilities;
    assert.equal(!!installed.executableProfile, verified);
    assert.equal(catalogHash(installed), snapshot.document.catalogs[0]!.catalogHash);
    assert.equal(capabilityProfileKey(instanceCapabilityProfile(target, installed, '0.1.0')), committed.profileKey);
    const targets = new CachedHostTargets({ checkTarget: async () => ({ ok: true, value: committed }) } as never, f.gateway);
    const resolved = await targets.resolve({ tenant: 'tenant', projectId: 'project', principalId: 'owner', conversationId: 'conversation' }, committed.targetRef, true);
    assert.ok(resolved.ok);
    assert.equal(catalogHash(resolved.value.catalog), snapshot.document.catalogs[0]!.catalogHash);
    assert.equal(f.fetches(), 0, 'router inventory already contains its catalog');
  }
});
