// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiscoveryResult, TargetAddress } from '@aimo/contracts';
import { digest, id, now } from '../src/store.js';
import { actor, connectedDevice, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

test('gateway persists validated catalogs per instance through other targeted and untargeted discoveries', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-instance-catalog-'));
  const service = serviceAt(directory, new ManagedPiFactory(), true);
  const task = newTask(service);
  const device = await connectedDevice(service, task.project.projectId, () => assert.fail('Discovery must not dispatch'));
  t.after(async () => { await device.close(); rmSync(directory, { recursive: true, force: true }); });
  const deviceId = device.credentials.deviceId;
  await eventually(() => service.devices.observed(deviceId).capabilities.observedAt !== null, 'Initial discovery');
  const targets: TargetAddress[] = Array.from({ length: 2 }, () => ({ kind: 'host_selector', deviceId, hostInstanceId: id(),
    targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id(), targetGeneration: 0 }));
  const requests: (TargetAddress | undefined)[] = [], profileRequests: unknown[] = [];
  device.socket.removeAllListeners('message');
  device.socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (message.kind !== 'discovery.request') return;
    const target = message.payload.target as TargetAddress | undefined;
    requests.push(target); profileRequests.push(message.payload.observeCapabilityProfiles);
    const index = target?.kind === 'host_selector' ? targets.findIndex(candidate =>
      candidate.kind === 'host_selector' && candidate.hostInstanceId === target.hostInstanceId) : -1;
    const response: DiscoveryResult = {
      targets: { deviceId, completeness: 'complete', observedAt: now(), targets: targets.map((address, ordinal) => ({
        target: address, displayName: `Document ${ordinal}`, availability: 'Ready', observation: { state: 'available', observedAt: now() },
      })) },
      capabilities: { deviceId, completeness: !message.payload.includeCapabilities ? 'unknown' : index < 0 ? 'partial' : 'complete', observedAt: now(), catalogHash: digest(index),
        hostStatus: index < 0 ? 'Unknown' : 'Ready', routerStatus: 'Ready', supportsHostContinuation: false,
        codeLanes: index === 0 ? ['CSharpCode'] : [], operations: !message.payload.includeCapabilities ? [] : [{ name: index < 0 ? 'gh_read_gh_file' : `write_${index}`,
          version: '1.0.0', source: index < 0 ? 'router' : 'host', targetKind: index < 0 ? 'Any' : 'Rhino',
          scope: index < 0 ? 'Host' : 'RhinoDocument', parameterSchema: { type: 'object' }, fileParameterPointers: [],
          mutability: index < 0 ? 'read_only' : 'mutating', description: 'Fixture operation' }] },
    };
    device.send('discovery.result', response, message.commandId);
  });
  await service.devices.discover(deviceId, undefined, true, true);
  await Promise.all(targets.map(target => service.devices.discover(deviceId, target, true)));
  await service.devices.discover(deviceId);
  assert.equal(service.devices.observed(deviceId).capabilities.operations[0]!.name, 'gh_read_gh_file');
  for (const [index, target] of targets.entries()) {
    const observed = service.devices.observed(deviceId, target);
    assert.equal(observed.capabilities.operations[0]!.name, `write_${index}`);
    assert.deepEqual(observed.capabilities.codeLanes, index === 0 ? ['CSharpCode'] : []);
    observed.capabilities.operations.length = 0;
    assert.equal(service.devices.observed(deviceId, target).capabilities.operations.length, 1);
  }
  const unseen = { ...targets[0]!, hostInstanceId: id() } as TargetAddress;
  assert.equal(service.devices.observed(deviceId, unseen).capabilities.completeness, 'partial');
  assert.deepEqual(service.devices.observed(deviceId, unseen).capabilities.codeLanes, []);
  const cachedTarget = await service.devices.discover(deviceId, targets[0]);
  assert.equal(cachedTarget.capabilities.operations[0]!.name, 'write_0');
  assert.equal(cachedTarget.capabilities.completeness, 'complete');
  assert.equal(requests.length, 5); assert.ok(profileRequests.every(value => value === undefined));
  assert.deepEqual(device.errors, []);
});

test('production gateway reuses independently observed profiles across admissions', async t => {
  const { discoverHostInstances } = await import('../src/host/instance-discovery.js');
  const { catalogPolicyIdentity } = await import('../src/host/catalog-policy.js');
  const directory = mkdtempSync(join(import.meta.dirname, '.profile-gateway-'));
  const service = serviceAt(directory, new ManagedPiFactory(), true);
  const task = newTask(service), device = await connectedDevice(service, task.project.projectId, () => assert.fail('No execution dispatch'));
  t.after(async () => { await device.close(); rmSync(directory, { recursive: true, force: true }); });
  const deviceId = device.credentials.deviceId;
  await eventually(() => service.devices.observed(deviceId).capabilities.observedAt !== null, 'Initial discovery');
  const target = { kind: 'host_selector', deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() } as const;
  const assemblies = [{ name: 'Plugin', version: '1', moduleVersionId: id() }];
  let targeted = 0; const profileRequests: unknown[] = [];
  device.socket.removeAllListeners('message');
  device.socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (message.kind !== 'discovery.request') return;
    if (message.payload.target) targeted++; profileRequests.push(message.payload.observeCapabilityProfiles);
    const observedAt = now(), lanes = [{ name: 'AiMo.Rhino', catalogHash: 'host-lane' }];
    const response: DiscoveryResult = {
      targets: { deviceId, completeness: 'complete', observedAt, targets: [{ target, displayName: 'Document', availability: 'Ready', observation: { state: 'available', observedAt } }] },
      capabilities: { deviceId, completeness: message.payload.target ? 'complete' : 'partial', catalogHash: digest('catalog'), observedAt, routerStatus: 'Ready', hostStatus: message.payload.target ? 'Ready' : 'Unknown', operations: [], codeLanes: ['CSharpCode'], supportsHostContinuation: false },
      capabilityProfiles: [{ profile: { schemaVersion: 'aimo/capability-profile/v1', normalizerVersion: 1, targetKind: 'Rhino', host: { product: 'Rhino', productVersion: '8.25', runtime: 'rhino', runtimeVersion: '8.25' }, plugins: assemblies, lanes,
        connector: { build: 'build1', connectorPolicyVersion: 'policy1', transportCapabilities: ['supportsArtifacts', 'supportsCancel'] }, router: { protocol: 3, version: '1', features: [] }, policies: catalogPolicyIdentity() },
        hostInstanceId: target.hostInstanceId, processId: 1, processStartUtc: '2026-10-12T00:00:00Z', connectionEpoch: message.connectionEpoch,
        requestId: message.commandId, observedAt, complete: true, ...(message.payload.target ? { catalogLaneFingerprints: lanes } : {}),
        runtimeObservation: { hostInstanceId: target.hostInstanceId, runtime: 'rhino', runtimeVersion: '8.25', complete: true, observedAt, assemblies } }],
    };
    device.send('discovery.result', response, message.commandId);
  });
  const devices = () => service.devices.list(actor.principalId, task.project.projectId);
  await discoverHostInstances(devices(), service.devices, 'tenant');
  await discoverHostInstances(devices(), service.devices, 'tenant');
  assert.equal(profileRequests[0], undefined); assert.ok(profileRequests.slice(1).every(value => value === true));
  assert.equal(targeted, 1); assert.equal(service.devices.observed(deviceId, target).capabilities.executableProfile!.router.protocol, 3);
  assert.deepEqual(device.errors, []);
});
