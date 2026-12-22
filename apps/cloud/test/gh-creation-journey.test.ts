// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocket } from 'ws';
import { assertContract } from '@aimo/contracts';
import type { DeviceEnvelope, ExecutionSubmit, TargetAddress } from '@aimo/contracts';
import type { RunRecord, ExecutionRecord, TargetReference } from '../src/records.js';
import { CloudHttp } from '../src/http.js';
import { CloudError, digest, id, now } from '../src/store.js';
import { executionToolSelection } from '../src/execution-tools.js';
import { actor, eventually, executionResult, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

for (const allow of [true, false]) test(`two protected GH projects: ${allow ? 'compound request creates a separate document' : 'no creation request grants no Host permission'}`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-gh-create-'));
  const submissions: ExecutionSubmit[] = []; const errors: unknown[] = [];
  let workError: unknown; let finished = false;
  const factory = new ManagedPiFactory(async (_manager, callbacks) => {
    try {
      const lookup = await callbacks.discover() as { targetReferences: TargetReference[] };
      const hostRef = lookup.targetReferences.find(ref => ref.target.kind === 'host_selector' && ref.target.scope === 'Host')!;
      const selected = await callbacks.discover(firstRef(lookup.targetReferences));
      assert.ok(selected);
      const selection = executionToolSelection(await callbacks.toolSurface!(), ['gh_create_document']);
      assert.equal(selection.reason, 'host_required');
      if (!allow) {
        await assert.rejects(callbacks.discover(hostRef.targetRef), (error: unknown) => error instanceof CloudError && error.error.code === 'working_set_target_required');
        await assert.rejects(callbacks.execute('unrequested', { kind: 'operation', name: 'gh_create_document', version: '1.1.0', parameters: {} }, [], undefined, hostRef.targetRef), (error: unknown) => error instanceof CloudError && error.error.code === 'working_set_target_required');
      } else {
        await callbacks.discover(hostRef.targetRef);
        const ready = executionToolSelection(await callbacks.toolSurface!(), ['gh_create_document']);
        assert.equal(ready.reason, 'ready');
        const result = await callbacks.execute('create', { kind: 'operation', name: 'gh_create_document', version: '1.1.0', parameters: {} }, [], undefined, hostRef.targetRef);
        assert.equal(result.snapshot.outcome, 'succeeded');
        const refreshed = await callbacks.discover() as { targetReferences: TargetReference[] };
        const created = refreshed.targetReferences.find(ref => ref.target.kind === 'host_selector' && ref.target.scope === 'GhDocument' && ref.target.documentId === newDocumentId)!;
        assert.ok(created); await callbacks.discover(created.targetRef);
        const set = service.getWorkingSet(actor, task.conversation.conversationId);
        assert.equal(set.entries.length, 3);
        assert.deepEqual(set.entries.slice(0, 2), protectedEntries);
        assert.equal(set.entries[2]!.role, 'edit');
        await callbacks.complete('Created an independent blank GH document.', []);
      }
      finished = true;
    } catch (error) { workError = error; throw error; }
  });
  const service = serviceAt(directory, factory, true); const task = newTask(service);
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
  const pairing = service.devices.pairing(actor.principalId, 'GH creation fixture');
  const credentials = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: 'gh-creation-fixture' });
  const host: TargetAddress = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Grasshopper', scope: 'Host' };
  const first: TargetAddress = { ...host, scope: 'GhDocument', documentId: id() };
  const second: TargetAddress = { ...first, documentId: id() };
  const rhino: TargetAddress = { ...host, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
  const newDocumentId = id();
  const targets: TargetAddress[] = [first, second, host, rhino];
  // E7: person-authored scope persists explicit provenance, including read-only entries.
  const protectedEntries = [first, second].map((target, index) => ({ entryId: 'protected.' + index, target, role: 'read' as const, label: 'Existing project ' + index, provenance: 'explicit' as const }));
  const firstRef = (refs: TargetReference[]) => refs.find(ref => ref.target.kind === 'host_selector' && ref.target.scope === 'GhDocument' && ref.target.documentId === first.documentId)!.targetRef;
  let socket: WebSocket | undefined; let epoch = '';
  try {
    await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    socket = new WebSocket('ws://127.0.0.1:' + address.port + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
    const send = (kind: DeviceEnvelope['kind'], payload: unknown, commandId: string) => socket!.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload })));
    socket.on('open', () => socket!.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false, supportsRhinoTargetBinding: true }, unsettledExecutions: [] })));
    socket.on('error', error => errors.push(error));
    socket.on('message', bytes => {
      try {
        const envelope = JSON.parse(bytes.toString());
        if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; return; }
        if (envelope.kind === 'discovery.request') send('discovery.result', {
          targets: { deviceId: host.deviceId, observedAt: now(), completeness: 'complete', targets: targets.map(target => ({ target, availability: 'Ready', displayName: 'Observed GH/Rhino', observation: { state: 'available', observedAt: now() } })) },
          capabilities: { deviceId: host.deviceId, catalogHash: digest('creation'), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', codeLanes: ['GhCode'], supportsHostContinuation: false, operations: [{ name: 'gh_create_document', version: '1.1.0', source: 'host', targetKind: 'Grasshopper', scope: 'Host', mutability: 'mutating', parameterSchema: { type: 'object', properties: {}, additionalProperties: false }, fileParameterPointers: [], description: '' }] },
        }, envelope.commandId);
        if (envelope.kind === 'execution.submit') {
          const submit = envelope.payload as ExecutionSubmit; submissions.push(submit);
          assert.equal(submit.target.kind, 'host_selector');
          assert.equal(submit.target.kind === 'host_selector' && submit.target.scope, 'Host');
          const result = executionResult(submit.executionId);
          const ref = service.artifacts.createManaged(task.project.projectId, submit.runId, 'created.json', JSON.stringify({ DocumentId: newDocumentId, RhinoDocumentId: rhino.documentId }), 'json', 'application/json');
          const artifact = service.artifacts.get(ref); service.store.put('artifact', ref.artifactId + ':1', { ...artifact, sourceExecutionId: submit.executionId });
          result.report!.dataArtifactRef = ref;
          result.report!.target = structuredClone(submit.target);
          targets.push({ ...first, documentId: newDocumentId });
          send('execution.result', result, envelope.commandId);
        }
        if (envelope.kind === 'error') errors.push(envelope.payload);
      } catch (error) { errors.push(error); }
    });
    await eventually(() => service.devices.observed(host.deviceId).targets.targets.length > 0 || errors.length > 0, 'discovery unavailable'); assert.deepEqual(errors, []);
    service.updateWorkingSet(actor, task.conversation.conversationId, { expectedRevision: 0, routingMode: 'auto', entries: protectedEntries });
    const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, selectedTarget: first, intent: allow ? '使用独立新GH文件，不修改已有两个项目。' : '读取已有文件，不要新建GH文件。' });
    await eventually(() => finished || workError !== undefined || errors.length > 0, 'creation journey did not finish');
    assert.deepEqual(errors, []); if (workError) throw workError;
    assert.equal(submissions.length, allow ? 1 : 0);
    const set = service.getWorkingSet(actor, task.conversation.conversationId);
    assert.deepEqual(set.entries.slice(0, 2), protectedEntries);
    if (allow) {
      assert.equal(service.store.all<ExecutionRecord>('execution')[0]!.submit.operationOrCode.kind, 'operation');
      assert.equal(service.store.require<RunRecord>('run', receipt.runId).taskIntent?.newDocuments[0], 'Grasshopper');
      await eventually(() => service.getRun(actor, receipt.runId).modelState === 'stopped', 'creation run did not stop');
      assert.equal(service.getRun(actor, receipt.runId).run.outcome, 'succeeded');
    }
  } finally { socket?.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('compound creation cannot complete with only a plan or existing documents', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-gh-create-proof-'));
  const service = serviceAt(directory, new ManagedPiFactory(async (_manager, callbacks) => { await callbacks.complete('Use the old project instead.', []); }), true);
  try {
    const task = newTask(service);
    const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, intent: '使用独立新GH文件重建立面，不修改已有两个项目。' });
    await eventually(() => service.getRun(actor, receipt.runId).modelState === 'stopped', 'completion check did not stop');
    assert.equal(service.getRun(actor, receipt.runId).completionFailure, 'creation_unverified');
    assert.equal(service.getRun(actor, receipt.runId).run.outcome, 'failed');
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});
