// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertContract } from '@aimo/contracts';
import type { DiscoveryResult, TargetAddress } from '@aimo/contracts';
import { modelToolSchema, modelSchemaDocument } from '../src/tool-schema.js';
import { CloudError, digest, id, now } from '../src/store.js';
import { actor, ManagedPiFactory, serviceAt } from './support/round2.js';

test('observed target identity ignores display labels but preserves every address and generation constraint', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-target-label-'));
  const service = serviceAt(directory, new ManagedPiFactory(), true);
  try {
    const project = service.createProject(actor, 'Identity regression');
    const pairing = service.devices.pairing(actor.principalId, 'Test device');
    const device = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, deviceIdentity: id(), connectorInstanceId: id(), connectorVersion: '0.1.0' });
    const record = service.store.require<any>('device', device.deviceId); record.device.connectionState = 'online'; service.store.put('device', device.deviceId, record);
    const target: TargetAddress = { kind: 'host_selector', deviceId: device.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id(), targetGeneration: 4 };
    const discovery: DiscoveryResult = {
      targets: { deviceId: device.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, displayName: 'Rhino document', availability: 'Ready', observation: { state: 'available', observedAt: now() } }] },
      capabilities: { deviceId: device.deviceId, catalogHash: digest([]), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: ['CSharpCode'], supportsHostContinuation: false },
    };
    service.store.put('discovery', device.deviceId, discovery);
    const labelled = { ...target, displayName: 'My castle' };
    assertContract('TargetAddress', labelled);
    const conversation = service.createConversation(actor, project.projectId, { title: 'Castle', selectedTarget: labelled });
    assert.deepEqual(conversation.selectedTarget, labelled);
    for (const mutation of [{ hostInstanceId: id() }, { documentId: id() }, { scope: 'Host' }, { targetGeneration: 5 }]) {
      assert.throws(() => service.createConversation(actor, project.projectId, { title: 'Invalid', selectedTarget: { ...target, ...mutation } as TargetAddress }), (error: unknown) => error instanceof CloudError && error.error.code === 'target_not_observed');
    }
    assert.equal(service.store.all('execution').length, 0);
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('model schema removes misleading type titles and keeps discriminator constants and user properties', () => {
  for (const [name, kind] of [['CodeCall', 'code'], ['OperationCall', 'operation'], ['SequenceCall', 'sequence']] as const) {
    const schema = modelToolSchema(name);
    assert.equal(schema.title, undefined);
    assert.equal((schema.properties as any).kind.const, kind);
  }
  const schema = modelSchemaDocument({ type: 'object', title: 'InternalType', properties: { title: { type: 'string', title: 'DisplayText' } }, required: ['title'] });
  assert.deepEqual(schema, { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] });
});
