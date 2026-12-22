// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CapabilityCatalog, ConversationWorkingSet, Device, ParameterProgram, TargetAddress, TargetList } from '@aimo/contracts/web';
import { programTargetCandidates } from '../src/design-canvas/program-targets.js';

function fixture() {
  const now = new Date().toISOString();
  const target = (documentId: string): TargetAddress => ({ kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino', scope: 'RhinoDocument', documentId });
  const targets = [target('22222222-2222-4222-8222-222222222222'), target('33333333-3333-4333-8333-333333333333')];
  const scope: ConversationWorkingSet = { conversationId: 'conversation', revision: 1, routingMode: 'auto', updatedAt: now, entries: targets.map((value, index) => ({ entryId: `entry-${index}`, target: value, role: 'edit', label: 'Massing', provenance: 'user' })) };
  const devices: Device[] = [{ deviceId: 'device', displayName: 'Studio', ownerPrincipalId: 'owner', connectionState: 'online', connectorVersion: 'test', observedAt: now }];
  const observations: TargetList[] = [{ deviceId: 'device', observedAt: now, completeness: 'complete', targets: targets.map(value => ({ target: value, displayName: 'Massing', availability: 'Ready', observation: { state: 'available', observedAt: now } })) }];
  const catalogs: CapabilityCatalog[] = [{ deviceId: 'device', observedAt: now, completeness: 'complete', catalogHash: 'sha256:' + 'a'.repeat(64), routerStatus: 'Ready', hostStatus: 'Ready', codeLanes: ['CSharpCode'], operations: [], supportsHostContinuation: false }];
  const program = { schemaVersion: 'aimo/parameter-program/v1', title: 'Study', execution: { kind: 'code', lane: 'CSharpCode', templateRef: { artifactId: 'code', version: 1 } }, parameters: [], values: {}, inputBindings: [] } as ParameterProgram;
  return { scope, devices, observations, catalogs, program, targets };
}

test('same-name authorized documents remain separate candidates and input state is unchanged', () => {
  const f = fixture(), before = structuredClone(f.scope);
  const candidates = programTargetCandidates(f.program, f.scope, f.devices, f.observations, f.catalogs);
  assert.deepEqual(candidates.map(value => value.target), f.targets);
  assert.equal(new Set(candidates.map(value => value.label)).size, 2);
  assert.deepEqual(f.scope, before);
});

test('read-only, offline, stale and incompatible execution lanes cannot become run candidates', () => {
  const f = fixture();
  f.scope.entries[0]!.role = 'read';
  assert.deepEqual(programTargetCandidates(f.program, f.scope, f.devices, f.observations, f.catalogs).map(value => value.target), [f.targets[1]]);
  f.devices[0]!.connectionState = 'offline';
  assert.deepEqual(programTargetCandidates(f.program, f.scope, f.devices, f.observations, f.catalogs), []);
  f.devices[0]!.connectionState = 'online'; f.catalogs[0]!.observedAt = '2000-01-01T00:00:00Z';
  assert.deepEqual(programTargetCandidates(f.program, f.scope, f.devices, f.observations, f.catalogs), []);
  f.catalogs[0]!.observedAt = new Date().toISOString(); f.catalogs[0]!.codeLanes = ['GhCode'];
  assert.deepEqual(programTargetCandidates(f.program, f.scope, f.devices, f.observations, f.catalogs), []);
});
