// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { assertContract, type DeviceEnvelope, type ExecutionSubmit, type TargetAddress } from '@aimo/contracts';
import { CloudHttp } from '../src/http.js';
import type { RunRecord, TargetReference } from '../src/records.js';
import { CloudError, digest, id, now } from '../src/store.js';
import { actor, eventually, executionResult, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

test('service binds omitted generation from fresh discovery, rejects explicit conflict and preserves unknown without guessing', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-generation-binding-'));
  const submissions: ExecutionSubmit[] = [], socketErrors: unknown[] = [];
  let workError: unknown, discoveryCount = 0, includeGeneration = true;
  const operation = { kind: 'operation', name: 'generation_probe', version: '1.0.0', parameters: {} } as const;
  const factory = new ManagedPiFactory(async (_manager, callbacks) => {
    try {
      const discovery = await callbacks.discover() as { targetReferences: TargetReference[] };
      const reference = discovery.targetReferences[0]!;
      const before = discoveryCount;
      const result = await callbacks.execute('bound', operation, [], undefined, reference.targetRef);
      assert.ok(discoveryCount > before, 'generation comes from an execution-time observation');
      assert.equal(submissions[0]!.operationOrCode.kind === 'operation' && submissions[0]!.operationOrCode.expectedGeneration, 7);
      assert.equal(Object.hasOwn(operation, 'expectedGeneration'), false, 'binding does not mutate original tool arguments or replay identity');
      assert.deepEqual(await callbacks.execute('bound', operation, [], undefined, reference.targetRef), result);
      assert.equal(submissions.length, 1, 'replay of omitted generation uses the original receipt');
      await assert.rejects(callbacks.execute('conflict', { ...operation, expectedGeneration: 6 }, [], undefined, reference.targetRef), (error: unknown) => error instanceof CloudError && error.error.code === 'target_generation_conflict');
      assert.equal(submissions.length, 1, 'explicit conflict is refused before host submission');
      includeGeneration = false;
      const unknownBefore = discoveryCount;
      await assert.rejects(callbacks.execute('stale-reference', operation, [], undefined, reference.targetRef), (error: unknown) => error instanceof CloudError && error.error.code === 'target_not_observed');
      assert.ok(discoveryCount > unknownBefore);
      assert.equal(submissions.length, 1, 'loss of observed generation cannot authorize the old selector');
      const refreshed = await callbacks.discover() as { targetReferences: TargetReference[] };
      const unknown = refreshed.targetReferences.find(value => value.target.kind === 'host_selector' && value.target.targetGeneration === undefined)!;
      assert.ok(unknown, 'fresh discovery offers the exact observed selector');
      await callbacks.execute('unknown', operation, [], undefined, unknown.targetRef);
      assert.equal(submissions.length, 2);
      assert.equal(submissions[1]!.operationOrCode.kind === 'operation' && submissions[1]!.operationOrCode.expectedGeneration, undefined, 'missing observation never reuses frozen generation as current fact');
      await callbacks.complete('Read-only generation probes completed.', []);
    } catch (error) { workError = error; throw error; }
  });
  const service = serviceAt(directory, factory, true), http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
  let socket: WebSocket | undefined;
  try {
    await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    const task = newTask(service);
    const pairing = service.devices.pairing(actor.principalId, 'Generation device');
    const credentials = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: 'generation-binding-fixture' });
    const base: TargetAddress = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
    const target: TargetAddress = { ...base, targetGeneration: 7 };
    let epoch = '';
    const send = (kind: DeviceEnvelope['kind'], payload: unknown, commandId: string) => socket!.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload })));
    socket = new WebSocket(`ws://127.0.0.1:${address.port}/connector/v1/channel`, { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
    socket.on('open', () => socket!.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
    socket.on('error', error => socketErrors.push(error));
    socket.on('message', bytes => {
      try {
        const envelope = JSON.parse(bytes.toString());
        if (envelope.kind === 'welcome') epoch = envelope.connectionEpoch;
        if (envelope.kind === 'discovery.request') {
          discoveryCount++;
          send('discovery.result', { targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target: includeGeneration ? target : base, availability: 'Ready', displayName: 'Isolated generation document', observation: { state: 'available', observedAt: now() } }] }, capabilities: { deviceId: credentials.deviceId, catalogHash: digest(operation), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [{ name: operation.name, version: operation.version, source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', mutability: 'read_only', parameterSchema: { type: 'object', properties: {}, additionalProperties: false }, fileParameterPointers: [], description: 'Read-only generation probe' }], codeLanes: [], supportsHostContinuation: false } }, envelope.commandId);
        }
        if (envelope.kind === 'execution.submit') { submissions.push(envelope.payload); send('execution.result', executionResult(envelope.payload.executionId), envelope.commandId); }
        if (envelope.kind === 'error') socketErrors.push(envelope.payload);
      } catch (error) { socketErrors.push(error); }
    });
    await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length > 0 || socketErrors.length > 0, 'Initial generation discovery');
    assert.deepEqual(socketErrors, []);
    // E7: these are read-only probes; an explicit edit entry would require an actual host write.
    service.updateWorkingSet(actor, task.conversation.conversationId, { expectedRevision: 0, routingMode: 'fixed', entries: [{ entryId: 'fixture', target, role: 'read', label: 'Generation test', provenance: 'user' }] });
    const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, intent: 'Run read-only generation probes.', selectedTarget: target });
    await eventually(() => service.store.require<RunRecord>('run', receipt.runId).modelState === 'stopped' || socketErrors.length > 0, 'Generation run did not stop');
    assert.deepEqual(socketErrors, []); assert.ifError(workError);
    assert.equal(service.getRun(actor, receipt.runId).run.outcome, 'succeeded');
    assert.equal(submissions.length, 2);
  } finally { socket?.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
});
