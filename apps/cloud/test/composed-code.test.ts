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
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { CloudHttp } from '../src/http.js';
import { CloudError, digest, id, now } from '../src/store.js';
import { actor, eventually, executionResult, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

const operation = { kind: 'operation', name: 'test_write', version: '1.0.0', parameters: {} } as const;
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;

import type { PreparedCodeRun } from '../src/composed-code.js';
/** Actual authenticated WS and SQLite; only the Pi provider and Router response are fixtures. */
async function journey(work: (callbacks: PiCallbacks) => Promise<void>, resultFor: (submit: ExecutionSubmit, count: number) => ExecutionResult, grasshopper = false, options: { preference?: ExecutionPreference; extraOperations?: OperationCapability[]; supportsRhinoBinding?: boolean } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-tool-boundaries-'));
  let workError: unknown;
  const factory = new ManagedPiFactory(async (_manager, callbacks) => {
    try { await callbacks.discover(); const observed = await callbacks.toolSurface!(); await callbacks.visualReview!({ targetRef: observed.targetRef, action: 'declare', title: 'Bounded candidate check', criteria: ['Review actual result'] }); await work(callbacks); } catch (error) { workError = error; throw error; }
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
      ? { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Grasshopper', scope: 'GhComponent', documentId: id(), componentId: id() }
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
          capabilities: { deviceId: credentials.deviceId, catalogHash: digest(operation), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [...(options.extraOperations ?? []), { name: operation.name, version: operation.version, source: 'host', targetKind: target.targetKind, scope: target.scope, parameterSchema: { type: 'object', properties: { value: { type: 'integer' } }, additionalProperties: false }, fileParameterPointers: [], description: 'Test write' }], codeLanes: grasshopper ? ['GhCode'] : ['CSharpCode', 'CSharpCodePackage'], supportsHostContinuation: false },
        }, envelope.commandId);
        if (envelope.kind === 'execution.submit') { submissions.push(envelope.payload); send('execution.result', resultFor(envelope.payload, submissions.length), envelope.commandId); }
        if (envelope.kind === 'error') errors.push(envelope.payload);
      } catch (error) { errors.push(error); }
    });
    await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length > 0 || errors.length > 0, 'Authenticated discovery did not arrive');
    assert.deepEqual(errors, []);
    if (grasshopper) service.updateWorkingSet(actor, task.conversation.conversationId, { expectedRevision: 0, routingMode: 'auto', entries: [{ entryId: 'rhino-output', target: rhinoOutput, role: 'output', label: 'Rhino output', provenance: 'user' }] });
    const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, selectedTarget: target, ...(options.preference ? { preference: options.preference } : {}) });
    await eventually(() => service.store.require<RunRecord>('run', receipt.runId).modelState === 'stopped' || errors.length > 0, 'Pi journey did not stop');
    assert.deepEqual(errors, []); if (workError) throw workError;
    const candidates = service.store.all('composed_code');
    const record = service.store.require<RunRecord>('run', receipt.runId);
    const executions = service.store.all<ExecutionRecord>('execution');
    const mappings = executions.map(execution => service.store.get<string>('tool_call', receipt.runId + ':' + execution.toolCallId));
    await http.close(); socket.terminate(); socket = undefined;
    const restored = serviceAt(directory, new ManagedPiFactory());
    try {
      assert.deepEqual(restored.store.all<ExecutionRecord>('execution'), executions);
      assert.deepEqual(executions.map(execution => restored.store.get<string>('tool_call', receipt.runId + ':' + execution.toolCallId)), mappings);
      assert.equal((restored.pi as ManagedPiFactory).opens, 0);
    } finally { await restored.close(); }
    return { submissions, executions, record, candidates };
  } finally { socket?.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
}

function failed(executionId: string, code: string, phase: 'None' | 'Failed' = 'None'): ExecutionResult {
  const result = executionResult(executionId);
  result.snapshot.outcome = 'failed';
  Object.assign(result.report!, { success: false, status: 'failed', code, summary: 'Authoritative fixture failure.', compilation: { phase, succeeded: false, diagnostics: [code] } });
  return result;
}


const request = { lane: 'CSharpCode' as const, name: 'bounded.cs', content: 'Print("bounded");', inputBindings: [] };
type ComposedResult = ExecutionResult & { prepared: PreparedCodeRun };

test('composed service call persists and dispatches once across concurrent replay, rejects immutable argument changes', async () => {
  const outcome = await journey(async callbacks => {
    assert.ok(callbacks.runCode);
    const [first, concurrent] = await Promise.all([callbacks.runCode('composed-one', request), callbacks.runCode('composed-one', request)]) as ComposedResult[];
    assert.equal(first!.snapshot.outcome, 'succeeded');
    assert.equal(first!.snapshot.executionId, concurrent!.snapshot.executionId);
    assert.deepEqual(first!.prepared.codeArtifactRef, concurrent!.prepared.codeArtifactRef);
    assert.deepEqual(await callbacks.runCode('composed-one', request), first);
    await assert.rejects(callbacks.runCode('composed-one', { ...request, content: 'Print("changed");' }), denied('tool_call_conflict'));
    await assert.rejects(callbacks.runCode('composed-one', { ...request, expectedGeneration: 4 }), denied('tool_call_conflict'));
    await assert.rejects(callbacks.runCode('composed-one', { ...request, inputBindings: [{ artifactRef: first!.prepared.codeArtifactRef, slot: { kind: 'code' } }] }), denied('tool_call_conflict'));
    await assert.rejects(callbacks.runCode('composed-one', { ...request, targetRef: 'unobserved-target' }));

  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 1); assert.equal(outcome.candidates.length, 1);
  assert.equal(outcome.executions.length, 1);
});

for (const failure of ['predispatch', 'compile'] as const) {
  test('composed code repair retains original execution and explicit repair lineage: ' + failure, async () => {
    const outcome = await journey(async callbacks => {
      const original = await callbacks.runCode!('first', request) as ComposedResult;
      assert.equal(original.snapshot.outcome, 'failed');
      const repaired = await callbacks.runCode!('repair', { ...request, content: 'Print("corrected");', repairsExecutionId: original.snapshot.executionId }) as ComposedResult;
      assert.equal(repaired.snapshot.outcome, 'succeeded');
      assert.notDeepEqual(repaired.prepared.codeArtifactRef, original.prepared.codeArtifactRef);

    }, (submit, count) => {
      if (count > 1) return executionResult(submit.executionId);
      const result = failed(submit.executionId, 'CompileFailed', 'Failed');
      if (failure === 'predispatch') { result.sourceEvidence = 'not_dispatched'; result.report = null; }
      return result;
    });
    assert.equal(outcome.submissions.length, 2);
    assert.equal(outcome.executions[1]!.repairsExecutionId, outcome.executions[0]!.submit.executionId);
    assert.deepEqual(outcome.executions.map(value => value.snapshot.outcome), ['failed', 'succeeded']);
  });
}

test('an in-flight unknown composed result is never redispatched; a new candidate waits for the busy host writer', async () => {
  const outcome = await journey(async callbacks => {
    await assert.rejects(callbacks.runCode!('unknown-first', request), denied('execution_unresolved'));
    const replay = await callbacks.runCode!('unknown-first', request);
    assert.equal(replay.snapshot.outcome, 'unknown');
    const repair = await callbacks.runCode!('unknown-repair', { ...request, content: 'Print("new candidate");' });
    assert.equal(repair.snapshot.error?.code, 'connector_busy'); assert.equal(repair.sourceEvidence, 'not_dispatched');
  }, submit => { const result = executionResult(submit.executionId); result.sourceEvidence = 'unresolved'; result.report = null; Object.assign(result.snapshot, { dispatchState: 'dispatch_intent', outcome: 'unknown', resultCompleteness: 'pending' }); return result; });
  assert.equal(outcome.submissions.length, 1); assert.equal(outcome.executions.length, 2); assert.equal(outcome.executions[1]!.result?.sourceEvidence, 'not_dispatched');
});

test('composed parameter program executes materialized code and returns immutable program/template references', async () => {
  const outcome = await journey(async callbacks => {
    const result = await callbacks.runCode!('parameter-code', { lane: 'CSharpCode', inputBindings: [], program: { title: 'Bounded height', lane: 'CSharpCode', template: 'var height = {{aimo:height}};', parameters: [{ name: 'height', label: 'Height', type: 'number', default: 12, minimum: 1, maximum: 20, unit: 'm' }] } }) as ComposedResult;
    assert.ok(result.prepared.programRef); assert.ok(result.prepared.templateRef);
    assert.notDeepEqual(result.prepared.templateRef, result.prepared.codeArtifactRef);
    assert.deepEqual(result.prepared.call.codeArtifactRef, result.prepared.codeArtifactRef);
    const text = await callbacks.readArtifact!(result.prepared.codeArtifactRef);
    assert.equal(text.text, 'var height = 12d;');

  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 1); assert.equal(outcome.candidates.length, 1);
});

test('Rhino GH routing refusal is recorded, replayable, never dispatched and needs no repair', async () => {
  const outcome = await journey(async callbacks => {
    const input = { ...request, content: 'using Grasshopper.Kernel; GH_Document doc;' };
    const first = await callbacks.runCode!('gh-routing', input) as ComposedResult;
    assert.equal(first.report?.code, 'gh_types_in_rhino_lane');
    assert.equal(first.sourceEvidence, 'not_dispatched');
    assert.equal(first.report?.effects?.modifiedCount, 0);
    assert.deepEqual(await callbacks.runCode!('gh-routing', input), first);
    await callbacks.runCode!('normal-after-routing', request);
  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 1);
  assert.equal(outcome.executions.length, 2);
  assert.equal(outcome.executions[0]!.sent, false);
  assert.equal(outcome.executions[1]!.repairsExecutionId, undefined);
  assert.ok(!outcome.record.run.workflowBlockers?.some(b => b.state === 'requires_repair'));
  assert.ok(outcome.record.run.workflowBlockers?.filter(b => b.code === 'gh_types_in_rhino_lane').every(b => b.state === 'resolved'));
});

test('Rhino reflection warning does not refuse dispatch', async () => {
  const outcome = await journey(async callbacks => {
    const result = await callbacks.runCode!('gh-reflection', { ...request, content: 'Type.GetType("Grasshopper.Instances, Grasshopper");' }) as ComposedResult;
    assert.equal(result.snapshot.outcome, 'succeeded');
    assert.ok(result.report?.warnings.some(w => /reflection.*GH native operations/.test(w)));
    assert.deepEqual(await callbacks.runCode!('gh-reflection', { ...request, content: 'Type.GetType("Grasshopper.Instances, Grasshopper");' }), result);
  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 1);
});

test('saved candidates, support files and sequences cannot bypass Rhino routing validation', async () => {
  const outcome = await journey(async callbacks => {
    const clean = await callbacks.createCode('main.cs', 'Print("normal");');
    const gh = await callbacks.createCode('gh.cs', 'using GH_IO.Serialization;');
    const candidates: OperationOrCode[] = [
      { kind: 'code', lane: 'CSharpCode', codeArtifactRef: gh },
      { kind: 'code', lane: 'CSharpCode', codeArtifactRef: clean, supportFiles: [{ path: 'helper.cs', artifactRef: gh }] },
      { kind: 'sequence', onFailure: 'Continue', steps: [operation, { kind: 'code', lane: 'CSharpCode', codeArtifactRef: gh }] },
    ];
    for (const [index, call] of candidates.entries()) {
      const result = await callbacks.execute('gh-bypass-' + index, call, []) as ExecutionResult;
      assertContract('ExecutionResult', result);
      assert.equal(result.report?.code, 'gh_types_in_rhino_lane');
      assert.equal(result.sourceEvidence, 'not_dispatched');
      assert.equal(result.report?.target, null);
      assert.equal(result.report?.effects?.countsReliable, true);
      assert.deepEqual(result.report?.effects?.unobservedKinds, []);
    }
  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 0);
  assert.equal(outcome.executions.length, 3);
});

test('GH symbols in the GhCode lane retain the original host result', async () => {
  const outcome = await journey(async callbacks => {
    const result = await callbacks.runCode!('gh-correct-lane', { ...request, lane: 'GhCode', content: 'using Grasshopper.Kernel; GH_Document doc;' }) as ComposedResult;
    assert.equal(result.snapshot.outcome, 'succeeded');
    assert.equal(result.sourceEvidence, 'router_response');
    assert.deepEqual(result.report?.warnings, []);
  }, submit => executionResult(submit.executionId), true);
  assert.equal(outcome.submissions.length, 1);
});
