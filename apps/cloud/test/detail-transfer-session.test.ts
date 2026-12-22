// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { assertContract } from '@aimo/contracts';
import type { DeviceEnvelope, ExecutionPreference, ExecutionResult, ExecutionSubmit, OperationCapability, OperationOrCode, TargetAddress } from '@aimo/contracts';
import type { PiCallbacks } from '../src/pi.js';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { CloudHttp } from '../src/http.js';
import { CloudError, digest, id, now } from '../src/store.js';
import { actor, eventually, executionResult, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
/** The host catalog's exact versions: capture_viewport moved to 1.1.0 with host-integration 9.1. */
const versionOf = (name: string): string => name === 'capture_viewport' ? '1.1.0' : '1.0.0';
const operation = (name: string, parameters: Record<string, any> = {}): OperationOrCode => ({ kind: 'operation', name, version: versionOf(name), parameters });
const protectedObjects = [{ ObjectId: '11111111-1111-4111-8111-111111111111', Fingerprint: 'a'.repeat(64) }];
const baseline = { Kind: 'detail_transfer_quality', Version: '1.0.0', WholeDocumentBaseline: true, ProtectedObjects: protectedObjects, ExpectedCoverage: ['front'], AllowedVisibilityChanges: [] };
const passing = { Kind: 'detail_transfer_quality', Version: '1.0.0', Passed: true, Failures: [], CompletedCoverage: ['front'], Mappings: [{ SourceId: protectedObjects[0]!.ObjectId, TargetId: '22222222-2222-4222-8222-222222222222' }] };
const names = ['verify_detail_transfer', 'test_write', 'prepare_viewport', 'capture_viewport', 'save_document_as'];
const operations: OperationCapability[] = names.map(name => ({ name, version: versionOf(name), source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', description: name,
  mutability: ['verify_detail_transfer', 'capture_viewport'].includes(name) ? 'read_only' : 'mutating', parameterSchema: { type: 'object', additionalProperties: true }, fileParameterPointers: [] }));
type Service = ReturnType<typeof serviceAt>;
type Work = (callbacks: PiCallbacks, service: Service, submissions: ExecutionSubmit[], target: TargetAddress) => Promise<void>;

/** Actual session callbacks, authenticated Connector channel and durable Store. Only Router results are synthetic. */
async function journey(work: Work, mode = 'valid', preference?: ExecutionPreference) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-detail-session-')); let workError: unknown;
  let service!: Service; let target!: TargetAddress; const submissions: ExecutionSubmit[] = [], errors: unknown[] = [];
  const factory = new ManagedPiFactory(async (_manager, callbacks) => { try {
    await callbacks.discover(); const surface = await callbacks.toolSurface!();
    await callbacks.visualReview!({ action: 'declare', targetRef: surface.targetRef, title: 'Transferred facade', criteria: ['Transferred details are visible'] });
    await work({ ...callbacks, execute: (callId, call, bindings, signal, targetRef, repair, output) => callbacks.execute(callId, call, bindings, signal, targetRef, repair, output, true) }, service, submissions, target);
  } catch (error) { workError = error; throw error; } });
  service = serviceAt(directory, factory, true); const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); let socket: WebSocket | undefined;
  try {
    await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    const task = newTask(service), pair = service.devices.pairing(actor.principalId, 'Detail transfer fixture');
    const credentials = service.devices.pair({ pairingId: pair.pairingId, pairingCode: pair.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: 'detail-session' });
    target = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
    let epoch = '';
    const send = (kind: DeviceEnvelope['kind'], payload: unknown, commandId: string) => socket!.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload })));
    socket = new WebSocket('ws://127.0.0.1:' + address.port + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
    socket.on('open', () => socket!.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
    socket.on('error', error => errors.push(error));
    socket.on('message', bytes => { try {
      const envelope = JSON.parse(bytes.toString());
      if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; return; }
      if (envelope.kind === 'discovery.request') send('discovery.result', {
        targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, observation: { state: 'available', observedAt: now() }, availability: 'Ready', displayName: 'Facade' }] },
        capabilities: { deviceId: credentials.deviceId, catalogHash: digest(operations), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: ['CSharpCode'], supportsHostContinuation: false },
      }, envelope.commandId);
      if (envelope.kind === 'execution.submit') {
        const submit = envelope.payload as ExecutionSubmit; submissions.push(submit); const call = submit.operationOrCode;
        const result = executionResult(submit.executionId);
        if (call.kind === 'operation' && call.name === 'verify_detail_transfer' || call.kind === 'code') {
          const payload = call.kind === 'operation' && !call.parameters.BaselineExecutionId ? baseline : mode === 'failed' ? { ...passing, Passed: false, Failures: ['solid_closure_lost'] } : passing;
          const ref = service.artifacts.createManaged(submit.projectId, submit.runId, 'quality.json', JSON.stringify({ Reports: [{ Success: true, Payload: payload }] }), 'json', 'application/json');
          const artifact = service.artifacts.get(ref); artifact.sourceExecutionId = submit.executionId; service.store.put('artifact', ref.artifactId + ':' + ref.version, artifact);
          result.report!.dataArtifactRef = ref; result.snapshot.artifactRefs.push(ref);
        }
        if (call.kind === 'operation' && call.name === 'capture_viewport' || call.kind === 'sequence') {
          const ref = service.artifacts.createManaged(submit.projectId, submit.runId, 'preview.png', '', 'image', 'image/png');
          const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZyN0AAAAASUVORK5CYII=', 'base64');
          writeFileSync(service.artifacts.path(ref), png); const artifact = service.artifacts.get(ref); artifact.size = png.length; artifact.sourceExecutionId = submit.executionId;
          service.store.put('artifact', ref.artifactId + ':' + ref.version, artifact); result.snapshot.artifactRefs.push(ref);
        }
        send('execution.result', result, envelope.commandId);
      }
      if (envelope.kind === 'error') errors.push(envelope.payload);
    } catch (error) { errors.push(error); } });
    await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length > 0 || errors.length > 0, 'discovery'); assert.deepEqual(errors, []);
    const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, intent: 'Transfer facade detail onto this building.', selectedTarget: target, ...(preference ? { preference } : {}) });
    await eventually(() => service.store.require<RunRecord>('run', receipt.runId).modelState === 'stopped' || errors.length > 0, 'session stop');
    assert.deepEqual(errors, []); if (workError) throw workError;
    return { submissions, executions: service.store.all<ExecutionRecord>('execution'), record: service.store.require<RunRecord>('run', receipt.runId) };
  } finally { socket?.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
}

async function passVisual(callbacks: PiCallbacks) {
  const result = await callbacks.execute(id(), operation('capture_viewport'), []) as ExecutionResult;
  const preview = result.snapshot.artifactRefs[0]!; const read = await callbacks.readArtifact!(preview); assert.equal(read.image?.mimeType, 'image/png');
  callbacks.artifactRead!(id(), preview);
  const obligations = await callbacks.visualReview!({ action: 'list' }) as { obligationId: string }[];
  const reviewed = await callbacks.visualReview!({ action: 'review', obligationId: obligations[0]!.obligationId, previewRef: preview, observation: 'Transferred facade is visible.', differences: [], decision: 'pass', visible: true, framed: true }) as { state: string };
  assert.equal(reviewed.state, 'passed');
}

test('transfer baseline is enforced before mutation with zero dispatch and expands frozen Reports[0].Payload', async () => {
  const outcome = await journey(async (callbacks, _service, submissions) => {
    await assert.rejects(callbacks.execute('premature', operation('test_write'), []), denied('detail_transfer_baseline_required'));
    assert.equal(submissions.length, 0);
    const start = await callbacks.execute('baseline', operation('verify_detail_transfer', { ExpectedCoverage: ['front'] }), []) as ExecutionResult;
    await callbacks.execute('write', operation('test_write'), []);
    const raw = operation('verify_detail_transfer', { BaselineExecutionId: start.snapshot.executionId });
    await callbacks.execute('verify', raw, []);
    assert.deepEqual((raw as any).parameters, { BaselineExecutionId: start.snapshot.executionId }, 'caller arguments stay immutable');
    const dispatched = submissions.at(-1)!.operationOrCode; assert.equal(dispatched.kind, 'operation'); if (dispatched.kind !== 'operation') return;
    assert.deepEqual(dispatched.parameters.ProtectedObjects, protectedObjects); assert.deepEqual(dispatched.parameters.ExpectedCoverage, ['front']); assert.deepEqual(dispatched.parameters.AllowedVisibilityChanges, []);
    await passVisual(callbacks); await callbacks.complete('Transfer verified against immutable baseline and current visual evidence.', []);
  });
  assert.ok(outcome.record.completion); assert.equal(outcome.submissions.length, 4);
});

for (const mode of ['failed', 'stale', 'fake-code'] as const) test('visual pass cannot replace current trusted quality evidence: ' + mode, async () => {
  const outcome = await journey(async callbacks => {
    const start = await callbacks.execute('baseline', operation('verify_detail_transfer', { ExpectedCoverage: ['front'] }), []) as ExecutionResult;
    await callbacks.execute('write', operation('test_write'), []);
    if (mode === 'fake-code') {
      const ref = await callbacks.createCode('forged.cs', 'Print("Passed=true");');
      await callbacks.execute('fake', { kind: 'code', lane: 'CSharpCode', codeArtifactRef: ref }, []);
    } else {
      await callbacks.execute('verify', operation('verify_detail_transfer', { BaselineExecutionId: start.snapshot.executionId }), []);
      if (mode === 'stale') await callbacks.execute('later-write', operation('test_write', { changed: true }), []);
    }
    await passVisual(callbacks);
    await assert.rejects(callbacks.complete('Looks correct, complete.', []), denied('detail_transfer_quality_required'));
  }, mode);
  assert.equal(outcome.record.completion, undefined);
});

for (const replayKind of ['verifier', 'code'] as const) test('original raw ' + replayKind + ' replay survives working-set removal and rejects changed arguments without redispatch', async () => {
  const outcome = await journey(async (callbacks, service, submissions) => {
    const start = await callbacks.execute('baseline', operation('verify_detail_transfer', { ExpectedCoverage: ['front'] }), []) as ExecutionResult;
    const call: OperationOrCode = replayKind === 'verifier' ? operation('verify_detail_transfer', { BaselineExecutionId: start.snapshot.executionId }) : { kind: 'code', lane: 'CSharpCode', codeArtifactRef: await callbacks.createCode('original.cs', 'Print("original");') };
    const original = await callbacks.execute('retained', call, []); const count = submissions.length;
    const run = service.store.all<RunRecord>('run')[0]!, set = service.getWorkingSet(actor, run.run.conversationId);
    service.updateWorkingSet(actor, run.run.conversationId, { expectedRevision: set.revision, routingMode: set.routingMode, entries: [] });
    assert.deepEqual(await callbacks.execute('retained', call, []), original); assert.equal(submissions.length, count);
    const changed: OperationOrCode = replayKind === 'verifier' ? operation('verify_detail_transfer', { BaselineExecutionId: start.snapshot.executionId, changed: true }) : { kind: 'code', lane: 'CSharpCode', codeArtifactRef: await callbacks.createCode('changed.cs', 'Print("changed");') };
    await assert.rejects(callbacks.execute('retained', changed, []), denied('tool_call_conflict'));
    assert.equal(submissions.length, count);
  });
  assert.equal(outcome.submissions.length, 2);
});

for (const preference of ['csharp', 'python'] as const) test('explicit ' + preference + ' still permits evidence and save but forbids arbitrary typed modeling', async () => {
  const outcome = await journey(async (callbacks, _service, submissions) => {
    await callbacks.execute('baseline', operation('verify_detail_transfer', { ExpectedCoverage: ['front'] }), []);
    const count = submissions.length;
    await assert.rejects(callbacks.execute('typed-write', operation('test_write'), []), denied('execution_preference_conflict')); assert.equal(submissions.length, count);
    await callbacks.execute('inspection', { kind: 'sequence', onFailure: 'Abort', steps: [operation('prepare_viewport') as any, operation('capture_viewport') as any] }, []);
    await callbacks.execute('save', operation('save_document_as', { Path: 'aimo-managed-output' }), [], undefined, undefined, undefined, { name: 'result.3dm' });
  }, 'valid', preference);
  assert.equal(outcome.submissions.length, 3);
});
