// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { RouterAdapter } from '../src/router.js';
import type { RouterPort } from '../src/router.js';
import { FakeArtifacts } from './helpers.js';

test('discovery preserves declared effects and never infers missing metadata from operation names', async () => {
  const effects = ['ReadOnly', 'Mutating', 0, 1, undefined, 'unexpected'];
  const router: RouterPort = {
    status: async () => ({}), listInstances: async () => [],
    describeCapabilities: async () => ({ Operations: effects.map((Mutability, index) => ({ Name: 'get_example_' + index, Version: '1.0.0', Scope: 'Host', ParameterSchema: { type: 'object' }, ...(Mutability !== undefined ? { Mutability } : {}) })) }),
    execute: async () => { throw Error('No host execution expected'); }, sequence: async () => ({}), compose: async () => ({}), getRun: async () => ({}), cancelRun: async () => '',
  };
  const result = await new RouterAdapter('device-one', router, new FakeArtifacts()).discover({ includeTargets: true, includeCapabilities: true });
  assert.deepEqual(result.capabilities.operations.map(o => o.mutability), ['read_only', 'mutating', 'read_only', 'mutating', 'unknown', 'unknown']);
});

test('a GH host operation is never advertised as a Rhino host operation', async () => {
  const hostInstanceId = '11111111-1111-4111-8111-111111111111'; const documentId = '22222222-2222-4222-8222-222222222222';
  const router: RouterPort = {
    status: async () => ({}),
    listInstances: async () => ['Rhino', 'Grasshopper'].map(Kind => ({ Kind, State: 'Ready', HostInstanceId: hostInstanceId, Documents: Kind === 'Rhino' ? [{ DocumentId: documentId }] : [], Lanes: [{ Name: 'AiMo.' + Kind, State: 'Ready' }] })),
    describeCapabilities: async () => ({ Operations: [] }),
    execute: async () => ({ Success: true, Payload: { Operations: [{ Name: 'gh_create_document', Version: '1.1.0', Scope: 'Host', TargetKind: 'Grasshopper', Mutability: 'Mutating', ParameterSchema: { type: 'object' } }] } }),
    sequence: async () => ({}), compose: async () => ({}), getRun: async () => ({}), cancelRun: async () => '',
  };
  const adapter = new RouterAdapter('device', router, new FakeArtifacts());
  const target = { kind: 'host_selector' as const, deviceId: 'device', hostInstanceId, scope: 'Host' as const };
  const rhino = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: { ...target, targetKind: 'Rhino' } });
  const gh = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: { ...target, targetKind: 'Grasshopper' } });
  assert.equal(rhino.capabilities.operations.length, 0);
  assert.equal(gh.capabilities.operations[0]?.name, 'gh_create_document');
  assert.equal(gh.capabilities.operations[0]?.targetKind, 'Grasshopper');
});
