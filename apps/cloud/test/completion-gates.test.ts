// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { assertContract } from '@aimo/contracts';
import type { DeviceEnvelope, ExecutionPreference, ExecutionResult, ExecutionSubmit, OperationCapability, OperationOrCode, TargetAddress } from '@aimo/contracts';
import type { PiCallbacks } from '../src/pi.js';
import type { AiMoSessionService } from '../src/sessions.js';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { CloudHttp } from '../src/http.js';
import { CloudError, digest, id, now } from '../src/store.js';
import { actor, eventually, executionResult, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

const operation = { kind: 'operation', name: 'test_write', version: '1.0.0', parameters: {} } as const;
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
/** Actual authenticated WS and SQLite; only the Pi provider and Router response are fixtures. */
async function journey(work: (callbacks: PiCallbacks, service: AiMoSessionService) => Promise<void>, resultFor: (submit: ExecutionSubmit, count: number) => ExecutionResult, grasshopper = false, options: { preference?: ExecutionPreference; extraOperations?: OperationCapability[]; supportsRhinoBinding?: boolean; workers?: boolean; intent?: string } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-tool-boundaries-'));
  let workError: unknown;
  const factory = new ManagedPiFactory(async (_manager, callbacks) => {
    try { await work({ ...callbacks, execute: (id, call, bindings, signal, targetRef, repair, output) => callbacks.execute(id, call, bindings, signal, targetRef, repair, output, true) }, service); } catch (error) { workError = error; throw error; }
  });
  const service = serviceAt(directory, factory, true);
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
  let socket: WebSocket | undefined;
  const submissions: ExecutionSubmit[] = [];
  const errors: unknown[] = [];
  try {
    await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    const task = newTask(service);
    const pairing = service.devices.pairing(actor.principalId, 'Tool boundary device');
    const credentials = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: 'tool-boundary-fixture' });
    const target: TargetAddress = grasshopper
      ? { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Grasshopper', scope: 'GhDocument', documentId: id(), targetGeneration: 7 }
      : { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
    const rhinoOutput: TargetAddress = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: target.hostInstanceId, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
    let epoch = '';
    const send = (kind: DeviceEnvelope['kind'], payload: unknown, commandId: string) => socket!.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload })));
    socket = new WebSocket('ws://127.0.0.1:' + address.port + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
    socket.on('open', () => socket!.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false, supportsRhinoTargetBinding: options.supportsRhinoBinding ?? true }, unsettledExecutions: [] })));
    socket.on('error', error => errors.push(error));
    socket.on('message', bytes => {
      try {
        const envelope = JSON.parse(bytes.toString());
        if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; return; }
        if (envelope.kind === 'discovery.request') send('discovery.result', {
          targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: [target, ...(grasshopper ? [rhinoOutput] : [])].map(target => ({ target, observation: { state: 'available', observedAt: now() }, availability: 'Ready', displayName: 'Bound document' })) },
          capabilities: { deviceId: credentials.deviceId, catalogHash: digest(operation), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [...(options.extraOperations ?? []), { name: operation.name, version: operation.version, source: 'host', targetKind: target.targetKind, scope: target.scope, parameterSchema: { type: 'object', properties: { value: { type: 'integer' } }, additionalProperties: false }, fileParameterPointers: [], description: 'Test write' }], codeLanes: [grasshopper ? 'GhCode' : 'CSharpCode'], supportsHostContinuation: false },
        }, envelope.commandId);
        if (envelope.kind === 'execution.submit') { submissions.push(envelope.payload); send('execution.result', resultFor(envelope.payload, submissions.length), envelope.commandId); }
        if (envelope.kind === 'error') errors.push(envelope.payload);
      } catch (error) { errors.push(error); }
    });
    await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length > 0 || errors.length > 0, 'Authenticated discovery did not arrive');
    assert.deepEqual(errors, []);
    if (grasshopper) service.updateWorkingSet(actor, task.conversation.conversationId, { expectedRevision: 0, routingMode: 'auto', entries: [{ entryId: 'rhino-output', target: rhinoOutput, role: 'output', label: 'Rhino output', provenance: 'user' }] });
    const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, ...(options.intent ? { intent: options.intent } : {}), selectedTarget: target, ...(options.preference ? { preference: options.preference } : {}) });
    await eventually(() => service.store.require<RunRecord>('run', receipt.runId).modelState === 'stopped' || errors.length > 0, 'Pi journey did not stop');
    assert.deepEqual(errors, []); if (workError) throw workError;
    const record = service.store.require<RunRecord>('run', receipt.runId);
    const executions = service.store.all<ExecutionRecord>('execution');
    const mappings = executions.map(execution => service.store.get<string>('tool_call', receipt.runId + ':' + execution.toolCallId));
    return { submissions, executions, record };
  } finally { socket?.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
}

const capability = (name: string, version = '1.0.0'): OperationCapability => ({ name, version, source: 'host', targetKind: 'Grasshopper', scope: 'GhDocument', mutability: 'read_only', parameterSchema: { type: 'object', properties: { Path: { type: 'string' } } }, fileParameterPointers: [], description: name });
const query = { kind: 'operation', name: 'gh_get_graph', version: '1.0.0', parameters: {} } as const;
const snapshot = { kind: 'operation', name: 'gh_export_snapshot', version: '1.0.0', parameters: { Path: 'aimo-managed-output' } } as const;

// Drive the actual dispatch method (including agentDriven=true), with authenticated discovery and durable SQLite.
test('E9 blocked visual evidence permits catalog queries and guards code with observed alternatives', async () => {
  const outcome = await journey(async (callbacks, service) => {
    await callbacks.execute('no-declaration-query', query, []);
    const record = service.store.all<RunRecord>('run')[0]!;
    const target = record.run.selectedTarget!;
    const obligation = service.visual.declare(record, { action: 'declare', title: 'Model', criteria: ['Visible'], referenceRefs: [] }, target);
    await service.visual.review(record, { action: 'review', obligationId: obligation.obligationId, decision: 'blocked', acquisition: 'no_capture_operation', observation: 'No capture available', differences: ['Cannot inspect model'], nextAction: 'Restore capture capability' });
    await callbacks.execute('blocked-query', query, []);
    await callbacks.execute('blocked-query-sequence', { kind: 'sequence', onFailure: 'Abort', steps: [query, query] }, []);
    const codeArtifactRef = await callbacks.createCode('inspection.cs', '// read only\nreturn null;');
    await assert.rejects(callbacks.execute('blocked-code', { kind: 'code', lane: 'GhCode', codeArtifactRef }, []), error => {
      assert.ok(error instanceof CloudError);
      assert.equal(error.error.code, 'visual_review_blocked');
      assert.match(error.error.message, /gh_get_graph@1\.0\.0/);
      assert.match(error.error.message, /gh_get_document_info@1\.0\.0/);
      assert.doesNotMatch(error.error.message, /wrong_scope/);
      return true;
    });
  }, submit => executionResult(submit.executionId), true, { intent: 'Build a model', extraOperations: [capability(query.name), capability('gh_get_document_info'), { ...capability('wrong_scope'), scope: 'GhComponent' }] });
  assert.equal(outcome.submissions.length, 3);
  assert.ok(outcome.executions.every(execution => execution.visualChange === false));
});

test('E10 snapshot admission reports specific causes, preserves generation and deduplicates seeded call IDs', async () => {
  const outcome = await journey(async callbacks => {
    await assert.rejects(callbacks.execute('missing', snapshot, []), denied('managed_output_missing'));
    await assert.rejects(callbacks.execute('suffix', snapshot, [], undefined, undefined, undefined, { name: 'bad.ghx' }), denied('managed_output_name_invalid'));
    await assert.rejects(callbacks.execute('version', { ...snapshot, version: '9.9.9' }, [], undefined, undefined, undefined, { name: 'backup.gh' }), denied('managed_output_unsupported_version'));
    await assert.rejects(callbacks.execute('path', { ...snapshot, parameters: { Path: 'D:\\source.gh' } }, [], undefined, undefined, undefined, { name: 'backup.gh' }), denied('managed_output_path_forbidden'));
    let seed = 521;
    for (let i = 0; i < 24; i++) {
      seed = seed * 16807 % 2147483647;
      const expectedGeneration = seed % 3 === 0 ? 7 : seed % 100 + 8;
      const call = { ...snapshot, expectedGeneration };
      const callId = 'snapshot-' + seed % 4;
      if (expectedGeneration !== 7) {
        await assert.rejects(callbacks.execute('stale-' + i, call, [], undefined, undefined, undefined, { name: 'backup.gh' }), denied('target_generation_conflict'));
      } else {
        await callbacks.execute(callId, call, [], undefined, undefined, undefined, { name: 'backup.gh' });
        await callbacks.execute(callId, call, [], undefined, undefined, undefined, { name: 'backup.gh' });
      }
    }
    await callbacks.execute('backup', snapshot, [], undefined, undefined, undefined, { name: 'Original_Backup.gh' });
    await callbacks.execute('backup', snapshot, [], undefined, undefined, undefined, { name: 'Original_Backup.gh' });
    await assert.rejects(callbacks.execute('backup', snapshot, [], undefined, undefined, undefined, { name: 'Changed.gh' }), denied('tool_call_conflict'));
  }, submit => executionResult(submit.executionId), true, { extraOperations: [capability(snapshot.name)] });
  assert.ok(outcome.submissions.length > 1);
  assert.equal(new Set(outcome.executions.map(e => e.toolCallId)).size, outcome.submissions.length);
  for (const submit of outcome.submissions) {
    assert.equal(submit.operationOrCode.kind, 'operation');
    assert.equal((submit.operationOrCode as typeof snapshot).parameters.Path, 'aimo-managed-output');
    assert.equal((submit.operationOrCode as any).expectedGeneration, 7);
  }
});
