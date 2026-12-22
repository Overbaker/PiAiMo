// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { RouterAdapter, type RouterPort } from '../src/router.js';
import { FakeArtifacts } from './helpers.js';

const hostInstanceId = '11111111-1111-4111-8111-111111111111', documentId = '22222222-2222-4222-8222-222222222222';
const target = { kind: 'host_selector' as const, deviceId: 'device', hostInstanceId, targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId };

test('runtime observation requires exact advertised read-only capability and remains tied to the requested host', async () => {
  let advertised = true, mutability = 'ReadOnly', version = '1.0.0', calls = 0, malformed = false;
  const router: RouterPort = {
    status: async () => ({}), listInstances: async () => [{ Kind: 'Rhino', HostInstanceId: hostInstanceId, State: 'Ready', Documents: [{ DocumentId: documentId }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }] }],
    describeCapabilities: async () => ({ Operations: [] }),
    execute: async request => {
      if (request.operationName === 'describe_capabilities') return { Success: true, Payload: { Operations: advertised ? [{ Name: 'observe_runtime_environment', Version: version, Scope: 'RhinoDocument', TargetKind: 'Rhino', Mutability: mutability, ParameterSchema: { type: 'object' } }] : [] } };
      assert.equal(request.operationName, 'observe_runtime_environment'); assert.equal(request.hostInstanceId, hostInstanceId); assert.equal((request.target as { rhinoDocumentId: string }).rhinoDocumentId, documentId); calls++;
      return { Success: true, Payload: { Runtime: 'rhino', RuntimeVersion: malformed ? '' : '8.25.1.2', Complete: true, Assemblies: [{ Name: 'Grasshopper', Version: '1.0.0.0' }] } };
    }, sequence: async () => ({}), compose: async () => ({}), getRun: async () => ({}), cancelRun: async () => '',
  };
  const adapter = new RouterAdapter('device', router, new FakeArtifacts());
  const discover = () => adapter.discover({ includeTargets: true, includeCapabilities: true, target });
  const observed = (await discover()).capabilities.runtimeEnvironments!;
  assert.equal(observed.length, 1); assert.equal(observed[0]!.hostInstanceId, hostInstanceId);
  assert.equal(observed[0]!.runtimeVersion, '8.25.1.2'); assert.deepEqual(observed[0]!.assemblies, [{ name: 'Grasshopper', version: '1.0.0.0' }]);
  advertised = false; assert.equal((await discover()).capabilities.runtimeEnvironments, undefined); assert.equal(calls, 1);
  advertised = true; version = '2.0.0'; assert.equal((await discover()).capabilities.runtimeEnvironments, undefined); assert.equal(calls, 1);
  version = '1.0.0'; mutability = 'Mutating'; assert.equal((await discover()).capabilities.runtimeEnvironments, undefined); assert.equal(calls, 1);
  mutability = 'ReadOnly'; malformed = true; assert.equal((await discover()).capabilities.runtimeEnvironments, undefined); assert.equal(calls, 2);
});
