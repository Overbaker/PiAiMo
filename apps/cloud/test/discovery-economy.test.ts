// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeDiscovery } from '../src/execution-tools.js';

/**
 * Shaped after the 2026-09-14 windows-test-host session (transcript 46bf1486, tool result [89]): one
 * device, one catalog, and a focused section that is a verbatim spread of the same observation.
 */
function sample(operationCount = 45) {
  const operations = Array.from({ length: operationCount }, (_, index) => ({
    name: 'gh_operation_' + index,
    version: '1.0.0',
    source: 'host',
    scope: 'GhDocument',
    targetKind: 'Grasshopper',
    mutability: 'mutating',
    fileParameterPointers: [],
    description: 'GH sequences must contain document operations only or component code only.',
    parameterSchema: { type: 'object', properties: Object.fromEntries(Array.from({ length: 8 }, (_, field) => ['Field' + field, { type: 'string', minLength: 1, maxLength: 512, description: 'A parameter that costs real context every time it is repeated.' }])), required: [] },
    resultSchema: { type: 'object', properties: { Ok: { type: 'boolean' } } },
  }));
  const targets = { deviceId: 'device-one', observedAt: '2026-09-14T08:21:21.470Z', completeness: 'complete', targets: [
    { target: { kind: 'router_local', deviceId: 'device-one' }, availability: 'Ready', displayName: 'Local Router', observation: { state: 'unknown', observedAt: null } },
    { target: { kind: 'host_selector', deviceId: 'device-one', hostInstanceId: 'host-one', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: 'document-one' }, availability: 'Ready', displayName: 'unnamed', observation: { state: 'available', observedAt: null } },
  ] };
  targets.targets[1]!.target = { ...targets.targets[1]!.target, targetGeneration: 2 } as typeof targets.targets[1]['target'];
  const capabilities = { deviceId: 'device-one', catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: '2026-09-14T08:21:21.470Z', completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: ['GhCode'], supportsHostContinuation: true };
  const observation = { targets, capabilities };
  return {
    devices: [{ deviceId: 'device-one', displayName: 'windows-test-host', connectionState: 'online' }],
    observations: [structuredClone(observation)],
    targetReferences: [{ targetRef: 'target-one' }],
    selectedTarget: null,
    targetDiscovery: { targetRef: 'target-one', ...structuredClone(observation) },
    workingSet: { conversationId: 'conversation-one', revision: 0, routingMode: 'auto', entries: [] },
  };
}

test('D6 an inspection carries each catalog once and drops parameter schemas', () => {
  const raw = sample();
  const rawSize = JSON.stringify(raw).length;
  const projected = summarizeDiscovery(raw) as Record<string, any>;
  const size = JSON.stringify(projected).length;

  // Every operation appeared twice with a full parameterSchema; that is the 112 KB payload.
  assert.ok(rawSize > 90_000, 'fixture must reproduce the observed magnitude, got ' + rawSize);
  assert.ok(size < 20_000, 'projected inspection must fit the discover-sized budget, got ' + size);

  const operations = projected.observations[0].capabilities.operations;
  assert.equal(operations.length, 45);
  for (const operation of operations) {
    assert.equal(operation.parameterSchema, undefined);
    assert.equal(operation.resultSchema, undefined);
    assert.ok(operation.name && operation.description, 'the readable catalog survives');
  }

  // The focused section points at the observation instead of repeating it.
  assert.equal(projected.targetDiscovery.capabilities.operations, undefined);
  assert.match(projected.targetDiscovery.capabilities.operationsSameAs, /observations/);
  assert.equal(projected.targetDiscovery.targets, undefined);
  assert.match(projected.targetDiscovery.targetsSameAs, /observations/);

  // Identity and the parts that genuinely differ from the broad catalog are kept.
  assert.equal(projected.targetDiscovery.targetRef, 'target-one');
  assert.deepEqual(projected.targetDiscovery.capabilities.codeLanes, ['GhCode']);
  assert.equal(projected.targetDiscovery.capabilities.catalogHash, projected.observations[0].capabilities.catalogHash);
  assert.equal(projected.targetDiscovery.capabilities.hostStatus, 'Ready');
  assert.ok(projected.schemaSelection);
});

test('D6 the full authorized inventory is still returned, so focus never hides a target', () => {
  const projected = summarizeDiscovery(sample()) as Record<string, any>;
  assert.equal(projected.observations[0].targets.targets.length, 2);
  assert.equal(projected.observations[0].targets.completeness, 'complete');
  assert.equal(projected.devices.length, 1);
});

test('D6 a focused section that genuinely differs is never replaced by a pointer', () => {
  const raw = sample();
  // A second device, and a focus whose catalog really is a different observation.
  raw.targetDiscovery.capabilities.operations = raw.targetDiscovery.capabilities.operations.slice(0, 3);
  raw.targetDiscovery.targets.targets = raw.targetDiscovery.targets.targets.slice(0, 1);
  const projected = summarizeDiscovery(raw) as Record<string, any>;
  assert.equal(projected.targetDiscovery.capabilities.operations.length, 3, 'a narrower focused catalog is preserved');
  assert.equal(projected.targetDiscovery.capabilities.operationsSameAs, undefined);
  assert.equal(projected.targetDiscovery.targets.targets.length, 1);
  assert.equal(projected.targetDiscovery.targetsSameAs, undefined);
});

test('D6 a discovery without a focused section is unchanged in meaning', () => {
  const raw = sample();
  delete (raw as Record<string, unknown>).targetDiscovery;
  const projected = summarizeDiscovery(raw) as Record<string, any>;
  assert.equal(projected.targetDiscovery, undefined);
  assert.equal(projected.observations[0].capabilities.operations.length, 45);
});

test('D6 a focus on another device keeps its own catalog', () => {
  const raw = sample();
  raw.targetDiscovery.capabilities.deviceId = 'device-two';
  raw.targetDiscovery.targets.deviceId = 'device-two';
  const projected = summarizeDiscovery(raw) as Record<string, any>;
  assert.equal(projected.targetDiscovery.capabilities.operations.length, 45, 'another device is not deduplicated against this one');
});

test('D5a projection never strips a reported target generation', () => {
  const projected = summarizeDiscovery(sample()) as Record<string, any>;
  const document = projected.observations[0].targets.targets.find((entry: any) => entry.target.scope === 'GhDocument');
  assert.equal(document.target.targetGeneration, 2, 'the model must see the generation it needs for a first mutating call');
  // The router-local target has none and must not acquire one.
  const router = projected.observations[0].targets.targets.find((entry: any) => entry.target.kind === 'router_local');
  assert.equal(router.target.targetGeneration, undefined);
});

test('D5a a focused section that is deduplicated still leaves the generation reachable', () => {
  const projected = summarizeDiscovery(sample()) as Record<string, any>;
  // The focus points at observations rather than repeating them, so the generation lives there.
  assert.equal(projected.targetDiscovery.targets, undefined);
  assert.match(projected.targetDiscovery.targetsSameAs, /observations/);
  assert.equal(projected.observations[0].targets.targets.find((entry: any) => entry.target.scope === 'GhDocument').target.targetGeneration, 2);
});

test('D7 the same holds for the sessions.ts shape, where the focus shares the observation objects', () => {
  const raw = sample();
  const shared = { ...raw, targetDiscovery: { targetRef: 'target-one', ...raw.observations[0]! } };
  const projected = summarizeDiscovery(shared) as Record<string, any>;
  assert.equal(projected.observations[0].capabilities.operations.length, 45, 'the catalog survives on the observation');
  assert.equal(projected.targetDiscovery.capabilities.operations, undefined);
  assert.match(projected.targetDiscovery.capabilities.operationsSameAs, /observations/);
  assert.equal(projected.observations[0].targets.targets.length, 2, 'the inventory survives on the observation');
  assert.equal(shared.observations[0]!.capabilities.operations.length, 45, 'the raw discovery is untouched');
});
