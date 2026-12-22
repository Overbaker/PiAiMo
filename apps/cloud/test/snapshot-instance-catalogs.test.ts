// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import type { CapabilityCatalog, TargetAddress } from '@aimo/contracts';
import type { HostContext } from '@aimo/host-api';
import type { AiMoSessionService } from '../src/sessions.js';
import { DeviceGateway } from '../src/gateway.js';
import { createCloudSnapshot, scopeView } from '../src/durable/snapshot-adapter.js';
import { CachedHostTargets } from '../src/host/cached-targets.js';
import { instanceCatalogKey, instanceCapabilityProfile } from '../src/host/instance-catalog.js';
import { MAX_SNAPSHOT_INSTANCES_PER_DEVICE } from '../src/host/instance-discovery.js';
import { capabilityProfileKey } from '../src/host/catalog.js';
import { handleSnapshotRefreshHttp, handleSnapshotReloadCommand } from '../src/host/snapshot-refresh.js';
import { HostAdmissionService } from '../src/host/admission-service.js';
import { ConversationGate, success } from '../src/host/conversation-gate.js';
import { ExecutionIdentityLedger } from '../src/host/execution-identity.js';
import { ExecutionLinkReconciler } from '../src/host/link-reconciler.js';
import { context, discovery, fixture, value } from './snapshot-fixture.js';

function instanceFixture(count = 2) {
  const input = discovery(count * 2);
  const observation = input.observations[0]!;
  for (const [index, item] of observation.targets.targets.entries()) {
    if (item.target.kind === 'host_selector') item.target.hostInstanceId = `host-${Math.floor(index / 2)}`;
  }
  observation.capabilities = { ...observation.capabilities, completeness: 'partial', hostStatus: 'Unknown', routerStatus: 'Unknown',
    codeLanes: [], operations: [{ ...observation.capabilities.operations[0]!, name: 'gh_read_gh_file', source: 'router',
      targetKind: 'Any', scope: 'Host', mutability: 'read_only' }] };
  const f = fixture(input);
  f.store.put('device', 'device', { device: input.devices[0] });
  const calls: (TargetAddress | undefined)[] = [];
  const failed = new Set<string>();
  const catalogs = new Map<string, CapabilityCatalog>();
  for (const item of observation.targets.targets) {
    const target = item.target;
    const key = instanceCatalogKey(target);
    if (!catalogs.has(key)) catalogs.set(key, { ...observation.capabilities, completeness: 'complete', hostStatus: 'Ready', routerStatus: 'Ready',
      codeLanes: ['CSharpCode'], operations: [{ ...discovery().observations[0]!.capabilities.operations[0]!, name: `write-${catalogs.size}`, mutability: 'mutating' }],
      runtimeEnvironments: [{ hostInstanceId: target.kind === 'host_selector' ? target.hostInstanceId : '', observedAt: '2026-10-08T00:00:00Z',
        runtime: 'Rhino', runtimeVersion: '8', complete: true, assemblies: [{ name: 'Plugin', version: String(catalogs.size) }] }] });
  }
  f.store.put('discovery', 'device', observation);
  const gateway = {
    list: () => structuredClone(input.devices),
    observed(deviceId: string, target?: TargetAddress) {
      return DeviceGateway.prototype.observed.call({ store: f.store } as DeviceGateway, deviceId, target);
    },
    async discover(deviceId: string, target?: TargetAddress) {
      calls.push(target);
      if (target && failed.has(instanceCatalogKey(target))) throw new Error('discovery_timeout');
      const result = structuredClone(observation);
      if (target) {
        result.capabilities = structuredClone(catalogs.get(instanceCatalogKey(target))!);
        f.store.put('host_capability_catalog', instanceCatalogKey(target), result.capabilities);
      }
      f.store.put('discovery', deviceId, result);
      return result;
    },
  };
  const sessions = { store: f.store, devices: gateway, getWorkingSet: () => ({ revision: 0,
    entries: observation.targets.targets.map(item => ({ target: item.target, role: 'edit' })) }) } as unknown as AiMoSessionService;
  const authority = { authorize: () => success(undefined), device: () => success(undefined), execution: () => success(undefined),
    commitState: (actor: HostContext) => success({ context: actor, scope: scopeView(sessions, actor), frozen: false, epoch: 0, locked: false }) };
  const snapshot = createCloudSnapshot(sessions, authority, () => undefined);
  return { ...f, input, observation, catalogs, gateway, calls, failed, sessions, authority, snapshot };
}

test('router-only inventory is followed by one document discovery per instance with distinct host catalogs', async () => {
  const f = instanceFixture();
  try {
    const snapshot = value(await f.snapshot.build(context));
    assert.equal(f.calls.length, 3);
    assert.equal(f.calls[0], undefined);
    assert.equal(new Set(f.calls.slice(1).map(target => instanceCatalogKey(target!))).size, 2);
    assert.equal(snapshot.document.catalogs.length, 2);
    assert.equal(snapshot.document.completeness, 'complete');
    const rows = value(await f.snapshot.contextData(context)).pages.find(page => page.path === '/aimo/conversation/aimo.host_snapshot.jsonl')!
      .content.trim().split('\n').map(row => JSON.parse(row));
    assert.deepEqual(rows.filter(row => row.name), snapshot.operationIndex);
    for (const target of snapshot.targets) {
      assert.equal(rows.find(row => row.targetRef === target.targetRef).profileKey, target.profileKey);
      const page = snapshot.pages.find(page => page.path.includes(`catalog-${target.profileKey.slice(7)}.`))!;
      const catalog = JSON.parse(page.content);
      assert.deepEqual(catalog.catalog.codeLanes, ['CSharpCode']);
      assert.equal(catalog.completeness, 'complete');
      assert.equal(snapshot.operationIndex.filter(operation => operation.profileKey === target.profileKey).length, 1);
      assert.ok(!catalog.catalog.operations.some((operation: { name: string }) => operation.name === 'gh_read_gh_file'));
      value(await new CachedHostTargets(f.snapshot, f.gateway).resolve(context, target.targetRef, true));
    }
    assert.equal(new Set(snapshot.targets.map(target => target.profileKey)).size, 2);
    assert.equal(new Set(snapshot.operationIndex.map(operation => operation.name)).size, 2);
    assert.equal(f.calls.length, 3, 'Admission must use the cached instance catalogs');
  } finally { f.close(); }
});

test('Grasshopper in the same process receives its own catalog and Rhino discovery prefers a document to the host handle', async () => {
  const f = instanceFixture(1);
  try {
    const rhino = f.observation.targets.targets[0]!;
    const gh: TargetAddress = { kind: 'host_handle', deviceId: 'device', opaqueHandle: 'gh-handle', metadata: {
      hostInstanceId: 'host-0', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: 'gh', targetGeneration: 0 } };
    f.observation.targets.targets.push({ ...rhino, target: gh, displayName: 'Grasshopper' }, { ...rhino, target: {
      kind: 'host_handle', deviceId: 'device', opaqueHandle: 'rhino-host', metadata: { hostInstanceId: 'host-0', targetKind: 'Rhino', scope: 'Host' } } });
    f.catalogs.set(instanceCatalogKey(gh), { ...f.catalogs.values().next().value!, codeLanes: ['GhCode'] });
    const snapshot = value(await f.snapshot.build(context));
    assert.equal(f.calls.length, 3);
    assert.ok(f.calls.slice(1).some(target => target?.kind === 'host_selector' && target.scope === 'RhinoDocument'));
    assert.ok(!f.calls.slice(1).some(target => target?.kind === 'host_handle' && target.opaqueHandle === 'rhino-host'));
    const ghRow = snapshot.targets.find(target => target.documentId === 'gh')!;
    const rhinoRow = snapshot.targets.find(target => target.documentId === 'document-0')!;
    assert.notEqual(ghRow.profileKey, rhinoRow.profileKey);
    assert.deepEqual(value(await new CachedHostTargets(f.snapshot, f.gateway).resolve(context, ghRow.targetRef, true)).catalog.codeLanes, ['GhCode']);
  } finally { f.close(); }
});

test('a timed-out instance stays partial while the successful instance keeps its code lane', async () => {
  const f = instanceFixture();
  try {
    f.failed.add(instanceCatalogKey(f.observation.targets.targets[0]!.target));
    const snapshot = value(await f.snapshot.build(context));
    assert.equal(snapshot.document.completeness, 'partial');
    const failed = snapshot.targets.find(target => target.host === 'host-0')!;
    const good = snapshot.targets.find(target => target.host === 'host-1')!;
    const pages = (profileKey: string) => JSON.parse(snapshot.pages.find(page => page.path.includes(`catalog-${profileKey.slice(7)}.`))!.content);
    assert.equal(pages(failed.profileKey).completeness, 'partial');
    assert.deepEqual(pages(failed.profileKey).catalog.codeLanes, []);
    assert.equal(pages(good.profileKey).completeness, 'complete');
    assert.deepEqual(pages(good.profileKey).catalog.codeLanes, ['CSharpCode']);
    value(await new CachedHostTargets(f.snapshot, f.gateway).resolve(context, good.targetRef, true));
  } finally { f.close(); }
});

test('targeted discoveries start in parallel within the device fan-out bound', async () => {
  const f = instanceFixture();
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const entered: string[] = [];
  const original = f.gateway.discover;
  f.gateway.discover = async (deviceId, target) => {
    if (target) { entered.push(instanceCatalogKey(target)); await barrier; }
    return original(deviceId, target);
  };
  try {
    const pending = f.snapshot.build(context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(new Set(entered).size, 2);
    release();
    value(await pending);
  } finally { release(); f.close(); }
});

test('fan-out is bounded and excess instances retain partial rows', async () => {
  const f = instanceFixture(MAX_SNAPSHOT_INSTANCES_PER_DEVICE + 2);
  try {
    const snapshot = value(await f.snapshot.build(context));
    assert.equal(f.calls.length, MAX_SNAPSHOT_INSTANCES_PER_DEVICE + 1);
    assert.equal(snapshot.targets.length, (MAX_SNAPSHOT_INSTANCES_PER_DEVICE + 2) * 2);
    assert.equal(snapshot.document.completeness, 'partial');
    assert.equal(snapshot.operationIndex.filter(operation => operation.name.startsWith('write')).length, MAX_SNAPSHOT_INSTANCES_PER_DEVICE);
  } finally { f.close(); }
});

test('reload command, model refresh and HTTP refresh all rebuild targeted catalogs', async () => {
  const f = instanceFixture();
  try {
    value(await f.snapshot.build(context));
    for (const refresh of [
      () => f.snapshot.refresh(context, { reason: 'aimo_reload_host' }),
      async () => { const result = await handleSnapshotReloadCommand(f.snapshot, context, '/reload'); assert.ok(result.handled); return result.result; },
      async () => { const result = await handleSnapshotRefreshHttp(f.snapshot, context, { reason: 'Refresh host' }); assert.equal(result.statusCode, 200); return result.body; },
    ]) {
      const catalog = f.catalogs.values().next().value!;
      catalog.operations[0]!.version += '.1';
      const previous = value(await f.snapshot.read(context));
      value(await refresh());
      assert.notEqual(value(await f.snapshot.read(context)).document.contentHash, previous.document.contentHash);
    }
    assert.equal(f.calls.length, 12);
  } finally { f.close(); }
});

test('CSharpCode admission uses the named instance catalog and refuses a later incompatible instance catalog', async () => {
  const f = instanceFixture();
  try {
    f.catalogs.get(instanceCatalogKey(f.observation.targets.targets[2]!.target))!.codeLanes = [];
    const snapshot = value(await f.snapshot.build(context));
    const target = snapshot.targets[0]!;
    const targets = new CachedHostTargets(f.snapshot, f.gateway);
    const ledger = new ExecutionIdentityLedger(f.store, 'pair');
    const links = new ExecutionLinkReconciler(ledger, { read: async () => ({ pair: ledger.pair(), links: [] }),
      ensureLinkAndTracker: async () => {}, synchronizePair: async () => {}, orphan: async () => {} }, error => { throw error; });
    await links.reconcile();
    const admission = new HostAdmissionService(f.authority, new ConversationGate(), ledger, links, {
      target: (actor, ref, write) => targets.resolve(actor, ref, write), discovery: () => f.gateway.observed('device'),
      scope: async () => success(scopeView(f.sessions, context)), scopeCurrent: () => success(scopeView(f.sessions, context)),
      receipt: async () => undefined, code: async () => { throw new Error('Unexpected code read'); }, commitIntent: async () => {},
      createExecution: () => { f.store.put('execution', 'execution', { executionId: 'execution' }); return 'execution'; },
    });
    const input = { targetRef: target.targetRef, call: { kind: 'code' as const, lane: 'CSharpCode', source: 'return;', description: 'Model', expectedGeneration: 0 } };
    const prepared = value(await admission.prepare(context, { taskId: 'task', callId: 'code' }, input));
    assert.equal(value(await admission.admit(context, prepared)).status, 'admitted');
    const address = f.observation.targets.targets.find(item => item.target.kind === 'host_selector' && item.target.documentId === target.documentId)!.target;
    const installed = f.gateway.observed('device', address).capabilities;
    f.store.put('host_capability_catalog', instanceCatalogKey(address), { ...installed, codeLanes: [] });
    const refused = await targets.resolve(context, target.targetRef, true);
    assert.ok(!refused.ok);
    assert.equal(refused.error.code, 'catalog_reload_required');
    assert.equal(f.calls.length, 3);
  } finally { f.close(); }
});

test('instance profiles ignore runtime observation time and assembly order while binding identity and features', () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: 100000 }), fc.boolean(), (seconds, reverse) => {
    const target = discovery().observations[0]!.targets.targets[0]!.target;
    const catalog = discovery().observations[0]!.capabilities;
    catalog.runtimeEnvironments = [{ hostInstanceId: 'host', observedAt: new Date(0).toISOString(), runtime: 'Rhino', runtimeVersion: '8',
      complete: true, assemblies: [{ name: 'A', version: '1' }, { name: 'B', version: '2' }] }];
    const before = capabilityProfileKey(instanceCapabilityProfile(target, catalog, '1'));
    catalog.runtimeEnvironments[0]!.observedAt = new Date(seconds * 1000).toISOString();
    if (reverse) catalog.runtimeEnvironments[0]!.assemblies.reverse();
    assert.equal(capabilityProfileKey(instanceCapabilityProfile(target, catalog, '1')), before);
    catalog.codeLanes = [];
    assert.notEqual(capabilityProfileKey(instanceCapabilityProfile(target, catalog, '1')), before);
  }), { seed: 20261008, numRuns: 80 });
});
