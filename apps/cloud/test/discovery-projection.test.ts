// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { CatalogDeliveryLedger, summarizeDiscovery } from '../src/execution-tools.js';

/**
 * Production shape of run 052c6fdf (2026-09-30): sessions.ts builds `targetDiscovery: { targetRef, ...observation }`,
 * so the focused section and `observations[0]` share ONE capabilities object (and one targets object).
 */
function sharedGraph(operationCount = 45, assemblyCount = 223) {
  const operations = Array.from({ length: operationCount }, (_, index) => ({
    name: 'gh_operation_' + String(index).padStart(3, '0'), version: '1.0.0', source: 'host', scope: 'GhDocument', targetKind: 'Grasshopper', mutability: 'read_only',
    fileParameterPointers: [], description: 'Observed operation ' + index,
    parameterSchema: { type: 'object', properties: { Field: { type: 'string' } } }, resultSchema: { type: 'object' },
  }));
  const capabilities = {
    deviceId: 'device-one', catalogHash: 'sha256:' + 'b'.repeat(64), observedAt: '2026-09-30T06:10:00.000Z', completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: ['GhCode'], supportsHostContinuation: true,
    runtimeEnvironments: [{ hostInstanceId: 'host-one', observedAt: '2026-09-30T06:10:00.000Z', runtime: 'net48', runtimeVersion: '4.8.9', complete: true,
      assemblies: Array.from({ length: assemblyCount }, (_, index) => ({ name: 'Assembly.' + index, version: '1.0.' + index })) }],
  };
  const targets = { deviceId: 'device-one', observedAt: '2026-09-30T06:10:00.000Z', completeness: 'complete', targets: [
    { target: { kind: 'host_selector', deviceId: 'device-one', hostInstanceId: 'host-one', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: 'doc-one' }, availability: 'Ready', displayName: 'Cluster.gh' },
  ] };
  const observation = { targets, capabilities };
  return { devices: [{ deviceId: 'device-one' }], observations: [observation], targetReferences: [{ targetRef: 'ref-one' }], selectedTarget: null, targetDiscovery: { targetRef: 'ref-one', ...observation } };
}

test('1.3 a focus sharing its capabilities object with observations[0] still carries the catalog exactly once', () => {
  const raw = sharedGraph();
  assert.equal(raw.targetDiscovery.capabilities, raw.observations[0]!.capabilities, 'fixture reproduces the production alias');
  const before = JSON.stringify(raw);
  const projected = summarizeDiscovery(raw) as Record<string, any>;
  const sides = [projected.observations[0].capabilities, projected.targetDiscovery.capabilities];
  assert.equal(sides.filter(side => Array.isArray(side.operations)).length, 1, 'exactly one side lists the operations');
  assert.equal(sides.filter(side => typeof side.operationsSameAs === 'string').length, 1, 'the other side points at it');
  assert.equal(projected.observations[0].capabilities.operations.length, 45);
  assert.equal(JSON.stringify(raw), before, 'the server-side discovery is byte-identical afterwards');
  assert.notEqual(projected.observations[0].capabilities, projected.targetDiscovery.capabilities, 'the projection shares no capabilities object');
});

test('1.3 the assembly inventory is not repeated to the model; its count is', () => {
  const raw = sharedGraph();
  const projected = summarizeDiscovery(raw) as Record<string, any>;
  const text = JSON.stringify(projected);
  assert.doesNotMatch(text, /"assemblies"/);
  assert.equal(projected.observations[0].capabilities.runtimeEnvironments[0].assemblyCount, 223);
  assert.equal(projected.observations[0].capabilities.runtimeEnvironments[0].runtimeVersion, '4.8.9');
  assert.equal(raw.observations[0]!.capabilities.runtimeEnvironments[0]!.assemblies.length, 223, 'the raw discovery keeps the assemblies');
  assert.ok(text.length < 15_000, 'one focused discovery stays under 15 KB, got ' + text.length);
});

/** Park–Miller, as in worker-property-fixture.ts (inlined: that fixture pulls in the worker orchestrator). */
function random(seed: number) {
  let state = seed % 2147483647 || 1;
  const next = () => (state = state * 16807 % 2147483647) / 2147483647;
  for (let index = 0; index < 4; index++) next();
  return { int: (n: number) => Math.floor(next() * n), pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!, chance: (p: number) => next() < p };
}
type Rng = ReturnType<typeof random>;
const SEEDS = [3, 17, 101, 997, 4099, 16411, 65537, 262147];
const NAMES = ['gh_get_document_info', 'gh_capture_preview', 'gh_save_document', 'get_document_summary', 'capture_viewport', 'query_objects', 'save_document_as', 'draw', 'gh_add_component', 'run_command'];

function catalog(rng: Rng, deviceId: string, assemblies: 'missing' | 'empty' | 'large' | 'random') {
  const count = rng.int(40);
  const operations = Array.from({ length: count }, (_, index) => ({
    name: rng.chance(.3) ? rng.pick(NAMES) : 'op_' + deviceId + '_' + rng.int(60), version: '1.0.' + index, source: 'host', scope: rng.pick(['Host', 'GhDocument', 'RhinoDocument']), targetKind: rng.pick(['Rhino', 'Grasshopper', 'Any']),
    mutability: rng.pick(['read_only', 'mutating']), fileParameterPointers: [], description: 'd' + index, parameterSchema: { type: 'object', properties: { X: { type: 'number' } } }, resultSchema: { type: 'object' },
  }));
  const size = assemblies === 'missing' ? -1 : assemblies === 'empty' ? 0 : assemblies === 'large' ? 1000 + rng.int(1048) : rng.int(3) - 1 < 0 ? -1 : rng.int(300);
  const environments = Array.from({ length: 1 + rng.int(2) }, (_, index) => ({ hostInstanceId: 'host-' + index, observedAt: '2026-09-30T06:00:00.000Z', runtime: 'net48', runtimeVersion: '4.8.' + index, complete: rng.chance(.5),
    ...(size < 0 ? {} : { assemblies: Array.from({ length: size }, (_, a) => ({ name: 'A' + a, version: '1' })) }) }));
  return { deviceId, catalogHash: 'sha256:' + deviceId.padEnd(64, '0').slice(0, 64), observedAt: '2026-09-30T06:00:00.000Z', completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: [], supportsHostContinuation: false,
    ...(rng.chance(.85) ? { runtimeEnvironments: environments } : {}) };
}
function observationFor(rng: Rng, deviceId: string, assemblies: 'missing' | 'empty' | 'large' | 'random' = 'random') {
  return { targets: { deviceId, observedAt: '2026-09-30T06:00:00.000Z', completeness: 'complete', targets: [{ target: { kind: 'router_local', deviceId }, availability: 'Ready' }] }, capabilities: catalog(rng, deviceId, assemblies) };
}
/** Shared, independent, multi-device, differing-focus and focus-on-another-device discovery graphs. */
function discoveryGraph(rng: Rng, assemblies: 'missing' | 'empty' | 'large' | 'random' = 'random') {
  const devices = Array.from({ length: 1 + rng.int(3) }, (_, index) => 'device-' + index);
  const observations = devices.map(device => observationFor(rng, device, assemblies));
  const shape = rng.pick(['shared', 'independent', 'differs', 'other-device', 'none'] as const);
  const base = rng.pick(observations);
  const targetDiscovery = shape === 'shared' ? { targetRef: 'ref', ...base }
    : shape === 'independent' ? { targetRef: 'ref', ...structuredClone(base) }
    : shape === 'differs' ? { targetRef: 'ref', ...structuredClone(base), capabilities: { ...structuredClone(base.capabilities), operations: base.capabilities.operations.slice(0, rng.int(base.capabilities.operations.length + 1)) } }
    : shape === 'other-device' ? { targetRef: 'ref', ...observationFor(rng, 'device-other', assemblies) } : undefined;
  return { shape, raw: { devices: devices.map(deviceId => ({ deviceId })), observations, targetReferences: [], selectedTarget: null, ...(targetDiscovery ? { targetDiscovery } : {}) } as Record<string, any> };
}
const namesOf = (operations: { name: string }[]) => [...new Set(operations.map(operation => operation.name))].sort();
/** The operation names a model can read for a section: its own list, or the observation its pointer names. */
function reachable(projected: Record<string, any>, section: Record<string, any>): string[] {
  if (Array.isArray(section.capabilities.operations)) return namesOf(section.capabilities.operations);
  assert.equal(typeof section.capabilities.operationsSameAs, 'string', 'a catalog without operations must carry a pointer');
  const twin = projected.observations.find((observation: any) => observation.capabilities?.deviceId === section.capabilities.deviceId);
  assert.ok(twin && Array.isArray(twin.capabilities.operations), 'the pointer resolves to an observation with the list');
  return namesOf(twin.capabilities.operations);
}

test('1.4 property: every catalog stays reachable and the input is never modified', () => {
  for (const seed of SEEDS) {
    const rng = random(seed);
    for (let round = 0; round < 60; round++) {
      const { shape, raw } = discoveryGraph(rng);
      const before = JSON.stringify(raw);
      const projected = summarizeDiscovery(raw) as Record<string, any>;
      const context = `seed ${seed} round ${round} shape ${shape}`;
      assert.equal(JSON.stringify(raw), before, context + ': input modified');
      raw.observations.forEach((observation: any, index: number) => assert.deepEqual(reachable(projected, projected.observations[index]), namesOf(observation.capabilities.operations), context));
      if (raw.targetDiscovery) assert.deepEqual(reachable(projected, projected.targetDiscovery), namesOf(raw.targetDiscovery.capabilities.operations), context);
      const catalogs = [...projected.observations, ...(projected.targetDiscovery ? [projected.targetDiscovery] : [])].map((section: any) => section.capabilities);
      assert.equal(new Set(catalogs).size, catalogs.length, context + ': projected sections share a capabilities object');
      for (const operations of catalogs.map((c: any) => c.operations).filter(Array.isArray)) assert.doesNotMatch(JSON.stringify(operations), /parameterSchema|resultSchema/);
    }
  }
});

test('1.5 property: no assembly inventory reaches the model; the count does, and the raw view keeps the list', () => {
  const hasAssemblies = (value: unknown): boolean => Array.isArray(value) ? value.some(hasAssemblies) : !!value && typeof value === 'object' && Object.entries(value).some(([key, child]) => key === 'assemblies' || hasAssemblies(child));
  for (const seed of SEEDS) {
    const rng = random(seed);
    for (let round = 0; round < 40; round++) {
      const mode = rng.pick(['missing', 'empty', 'large', 'random'] as const);
      const { raw } = discoveryGraph(rng, mode);
      const before = JSON.stringify(raw);
      const projected = summarizeDiscovery(raw) as Record<string, any>;
      const context = `seed ${seed} round ${round} mode ${mode}`;
      assert.equal(hasAssemblies(projected), false, context);
      const pairs: [any, any][] = raw.observations.map((observation: any, index: number) => [observation, projected.observations[index]]);
      if (raw.targetDiscovery) pairs.push([raw.targetDiscovery, projected.targetDiscovery]);
      for (const [original, view] of pairs) {
        const environments = original.capabilities.runtimeEnvironments;
        if (!environments) { assert.equal(view.capabilities.runtimeEnvironments, undefined, context); continue; }
        environments.forEach((environment: any, index: number) => {
          const projectedEnvironment = view.capabilities.runtimeEnvironments[index];
          if (Array.isArray(environment.assemblies)) assert.equal(projectedEnvironment.assemblyCount, environment.assemblies.length, context);
          else assert.equal('assemblyCount' in projectedEnvironment, false, context + ': a missing list has no count');
          for (const key of ['hostInstanceId', 'runtime', 'runtimeVersion', 'complete']) assert.equal(projectedEnvironment[key], environment[key], context + ': ' + key);
        });
      }
      assert.equal(JSON.stringify(raw), before, context + ': the server view keeps its assemblies');
    }
  }
});

test('1.8 property: every catalogUnchanged pointer resolves to a full catalog delivered in the same context epoch', () => {
  const deviceOfRef: Record<string, string> = { 'ref-a': 'device-0', 'ref-b': 'device-1', 'ref-c': 'device-0' };
  let pointers = 0, full = 0;
  for (const seed of SEEDS) {
    const rng = random(seed);
    let ledger = new CatalogDeliveryLedger();
    let epoch = 0;
    const delivered = new Set<string>();
    const hashes: Record<string, string> = { 'device-0': 'sha256:d0-0', 'device-1': 'sha256:d1-0' };
    let changes = 0;
    const observation = (deviceId: string) => ({ targets: { deviceId, observedAt: 't', completeness: 'complete', targets: [] }, capabilities: { deviceId, catalogHash: hashes[deviceId], observedAt: 't', completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready',
      operations: [{ name: 'op_' + hashes[deviceId], version: '1', source: 'host', scope: 'Host', targetKind: 'Any', parameterSchema: {} }], codeLanes: [] } });
    for (let step = 0; step < 250; step++) {
      const action = rng.pick(['discover', 'discover', 'discover', 'inspect', 'fail-before', 'fail-after', 'reconnect', 'catalog-change', 'compaction', 'continuation'] as const);
      const context = `seed ${seed} step ${step} ${action}`;
      if (action === 'compaction') { ledger.advance(); epoch++; continue; }
      if (action === 'continuation') { ledger = new CatalogDeliveryLedger(); ledger.advance(); epoch++; continue; }
      if (action === 'catalog-change' || action === 'reconnect' && rng.chance(.5)) { const device = rng.pick(['device-0', 'device-1']); hashes[device] = 'sha256:' + device + '-' + ++changes; continue; }
      if (action === 'reconnect' || action === 'fail-before') continue;
      const ref = action === 'inspect' ? rng.pick(Object.keys(deviceOfRef)) : rng.chance(.3) ? undefined : rng.pick(Object.keys(deviceOfRef));
      const forceFull = rng.chance(.15);
      // sessions.ts shape: a targeted lookup observes only the target's device and spreads that observation as the focus.
      const observations = (ref ? [deviceOfRef[ref]!] : ['device-0', 'device-1']).map(observation);
      const raw = { devices: [], observations, ...(ref ? { targetDiscovery: { targetRef: ref, ...observations[0]! } } : {}) };
      const { value, commit } = ledger.elide(summarizeDiscovery(raw), forceFull);
      const result = value as Record<string, any>;
      const returned: string[] = [];
      for (const section of [...result.observations, ...(result.targetDiscovery ? [result.targetDiscovery] : [])]) {
        const catalog = section.capabilities, device = catalog.deviceId as string;
        const key = `${epoch}|${device}|${ref && deviceOfRef[ref] === device ? ref : ''}`;
        if (catalog.catalogUnchanged) {
          pointers++;
          assert.equal(forceFull, false, context + ': fullCatalog must return the list');
          assert.equal(catalog.catalogUnchanged.catalogHash, hashes[device], context + ': pointer names the current catalog');
          assert.ok(delivered.has(key + '|' + hashes[device]), context + ': pointer without a delivered full catalog in this epoch');
          assert.equal(catalog.operations, undefined);
        } else if (Array.isArray(catalog.operations)) {
          full++;
          if (!forceFull) assert.equal(delivered.has(key + '|' + hashes[device]), false, context + ': an already delivered, unchanged catalog is resent');
          returned.push(key + '|' + hashes[device]);
        }
      }
      if (action === 'fail-after') continue;
      commit();
      for (const entry of returned) delivered.add(entry);
    }
  }
  assert.ok(pointers > 100 && full > 100, `both paths are exercised (${pointers} pointers, ${full} full)`);
});
