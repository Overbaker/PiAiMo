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
import type { TaskRecord } from '@aimo/agent-orchestrator';
import { indexWorkerTask } from '../src/subagents/policy-projection.js';
import { workerCallId } from '../src/subagents/worker-host-tools.js';

const operation = { kind: 'operation', name: 'test_write', version: '1.0.0', parameters: {} } as const;
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;

test('an older Connector cannot receive an explicit Rhino binding or silently fall back', async () => {
  const outcome = await journey(async callbacks => {
    const codeArtifactRef = await callbacks.createCode('test.cs', 'Print("test");');
    await assert.rejects(callbacks.execute('old-connector', { kind: 'code', lane: 'GhCode', codeArtifactRef }, []), denied('connector_update_required'));
  }, submit => executionResult(submit.executionId), true, { supportsRhinoBinding: false });
  assert.equal(outcome.submissions.length, 0);
});

/** Actual authenticated WS and SQLite; only the Pi provider and Router response are fixtures. */
async function journey(work: (callbacks: PiCallbacks, service: AiMoSessionService) => Promise<void>, resultFor: (submit: ExecutionSubmit, count: number) => ExecutionResult, grasshopper = false, options: { preference?: ExecutionPreference; extraOperations?: OperationCapability[]; supportsRhinoBinding?: boolean; workers?: boolean; intent?: string } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-tool-boundaries-'));
  let workError: unknown;
  const factory = new ManagedPiFactory(async (_manager, callbacks) => {
    try { await work(callbacks, service); } catch (error) { workError = error; throw error; }
  });
  const service = serviceAt(directory, factory, true, options.workers ? { workers: { policy: { allowed: [workerModel], serviceFastModel: workerModel, revision: 'boundary-v1' } } } : {});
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
    await http.close(); socket.terminate(); socket = undefined;
    const restored = serviceAt(directory, new ManagedPiFactory());
    try {
      assert.deepEqual(restored.store.all<ExecutionRecord>('execution'), executions);
      assert.deepEqual(executions.map(execution => restored.store.get<string>('tool_call', receipt.runId + ':' + execution.toolCallId)), mappings);
      assert.equal((restored.pi as ManagedPiFactory).opens, 0);
    } finally { await restored.close(); }
    return { submissions, executions, record };
  } finally { socket?.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
}

function failed(executionId: string, code: string, phase: 'None' | 'Failed' = 'None'): ExecutionResult {
  const result = executionResult(executionId);
  result.snapshot.outcome = 'failed';
  Object.assign(result.report!, { success: false, status: 'failed', code, summary: 'Authoritative fixture failure.', compilation: { phase, succeeded: false, diagnostics: [code] } });
  return result;
}

for (const failure of ['prepare', 'compile-none', 'compile-failed', 'compile-gh', 'binding', 'generation'] as const) {
  test('H3 safe repair creates a new execution and retains original evidence: ' + failure, async () => {
    const outcome = await journey(async callbacks => {
      const codeArtifactRef = await callbacks.createCode('repair.cs', '// immutable code fixture');
      const call: OperationOrCode = failure.startsWith('compile') ? { kind: 'code', lane: failure === 'compile-gh' ? 'GhCode' : 'CSharpCode', codeArtifactRef } : operation;
      const original = await callbacks.execute('original-call', call, []) as ExecutionResult;
      assert.equal(original.snapshot.outcome, 'failed');
      const corrected: OperationOrCode = call.kind === 'code'
        ? { ...call, codeArtifactRef: await callbacks.createCode('corrected.cs', '// corrected using the original compile diagnostics') }
        : { ...operation, parameters: { value: 1 }, ...(failure === 'generation' ? { expectedGeneration: 1 } : {}) };
      const repaired = await callbacks.execute('repaired-call', corrected, []) as ExecutionResult;
      assert.equal(repaired.snapshot.outcome, 'succeeded');
      assert.notEqual(original.snapshot.executionId, repaired.snapshot.executionId);
      await callbacks.complete('The corrected execution succeeded.', []);
    }, (submit, count) => {
      if (count > 1) return executionResult(submit.executionId);
      const result = failed(submit.executionId, failure === 'binding' ? 'InvalidOperationParameters' : failure === 'generation' ? 'TargetGenerationMismatch' : 'CompileFailed', failure === 'compile-failed' ? 'Failed' : 'None');
      if (failure === 'prepare') { result.sourceEvidence = 'not_dispatched'; result.report = null; }
      return result;
    }, failure === 'compile-gh');
    assert.equal(outcome.submissions.length, 2);
    assert.notDeepEqual(outcome.submissions[0]!.operationOrCode, outcome.submissions[1]!.operationOrCode);
    assert.deepEqual(outcome.executions[0]!.submit, outcome.submissions[0]);
    assert.deepEqual(outcome.executions.map(execution => execution.snapshot.outcome), ['failed', 'succeeded']);
    assert.equal(outcome.record.run.outcome, 'succeeded');
  });
}

for (const boundary of ['sequence', 'compose', 'effects', 'runtime', 'incomplete', 'unknown', 'gh-host-compile'] as const) {
  test('uncertain or document-affecting evidence informs but does not block the next write: ' + boundary, async () => {
    const outcome = await journey(async callbacks => {
      const codeArtifactRef = await callbacks.createCode('original.cs', '// immutable code fixture');
      const code = { kind: 'code', lane: boundary === 'gh-host-compile' ? 'GhCode' : 'CSharpCode', codeArtifactRef } as const;
      const call: OperationOrCode = boundary === 'sequence' ? { kind: 'sequence', steps: [operation, code], onFailure: 'Continue' }
        : boundary === 'compose' ? { kind: 'compose', action: 'ComponentApply', spec: { displayLabel: 'fixture', summary: 'fixture', body: ['// fixture'] } } : code;
      if (boundary === 'unknown') await assert.rejects(callbacks.execute('original-call', call, []), denied('execution_unresolved'));
      else await callbacks.execute('original-call', call, []);
      await callbacks.execute('new-write', operation, []);
    }, submit => {
      const result = failed(submit.executionId, boundary === 'runtime' ? 'RuntimeFailed' : 'CompileFailed', 'Failed');
      if (boundary === 'effects') result.report!.effects = { createdCount: 1, deletedCount: 0, createdIds: [id()], deletedIds: [], createdIdsTruncated: false, deletedIdsTruncated: false };
      if (boundary === 'incomplete') { result.sourceEvidence = 'router_query'; result.snapshot.resultCompleteness = 'incomplete'; }
      if (boundary === 'unknown') { result.sourceEvidence = 'unresolved'; result.report = null; Object.assign(result.snapshot, { dispatchState: 'dispatch_intent', outcome: 'unknown', resultCompleteness: 'pending' }); }
      // GH assembly constructors can fail under CompileFailed after code ran.
      // Router stamps CompileSucceeded=true on every returned host code report.
      if (boundary === 'gh-host-compile') result.report!.compilation = { phase: 'None', succeeded: true, diagnostics: ['Host assembly loading failed.'] };
      return result;
    }, boundary === 'gh-host-compile');
    // An in-flight write still occupies the host's single writer; nothing else refuses the next call.
    assert.equal(outcome.submissions.length, boundary === 'unknown' ? 1 : 2);
    assert.equal(outcome.executions[0]!.snapshot.outcome, boundary === 'unknown' ? 'unknown' : 'failed');
    assert.ok(outcome.record.run.workflowBlockers?.some(fact => fact.executionId === outcome.executions[0]!.submit.executionId));
  });
}

test('H3 concurrent identical Pi call identities share one dispatch, survive restart, and reject changed arguments', async () => {
  const outcome = await journey(async callbacks => {
    const [first, second] = await Promise.all([callbacks.execute('stable-call', operation, []), callbacks.execute('stable-call', operation, [])]) as ExecutionResult[];
    assert.equal(first!.snapshot.executionId, second!.snapshot.executionId);
    assert.deepEqual(await callbacks.execute('stable-call', operation, []), first);
    await assert.rejects(callbacks.execute('stable-call', { ...operation, description: 'Changed immutable argument' }, []), denied('tool_call_conflict'));
    await callbacks.complete('One genuine execution completed.', []);
  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 1);
  assert.equal(outcome.executions.length, 1);
  assert.equal(outcome.record.run.outcome, 'succeeded');
});

test('H3 Cloud dispatch uses source and scope when Router and host operation names collide', async () => {
  const outcome = await journey(async callbacks => {
    const result = await callbacks.execute('host-operation', operation, []) as ExecutionResult;
    assert.equal(result.snapshot.outcome, 'succeeded'); await callbacks.complete('The exact host operation completed.', []);
  }, submit => executionResult(submit.executionId), false, { extraOperations: [{ name: operation.name, version: operation.version, source: 'router', targetKind: 'Any', scope: 'Host', parameterSchema: { type: 'object', properties: { RouterOnly: { type: 'string' } }, required: ['RouterOnly'], additionalProperties: false }, fileParameterPointers: [], description: 'Different Router operation sharing the name.' }] });
  assert.equal(outcome.submissions.length, 1); assert.deepEqual(outcome.submissions[0]!.operationOrCode, operation);
});

test('H3 Cloud honors explicit Python through the observed operation and refuses C# or ordinary-operation replacement', async () => {
  const python = { kind: 'operation', name: 'execute_rhinoscript_python_code', version: '2.0.0', parameters: { Code: 'print(1)', HumanRequestedPython: true } } as const;
  const outcome = await journey(async callbacks => {
    await assert.rejects(callbacks.execute('wrong-typed-path', operation, []), denied('execution_preference_conflict'));
    const codeArtifactRef = await callbacks.createCode('wrong-language.cs', '// not the requested language');
    await assert.rejects(callbacks.execute('wrong-code-path', { kind: 'code', lane: 'CSharpCode', codeArtifactRef }, []), denied('execution_preference_conflict'));
    await assert.rejects(callbacks.execute('missing-confirmation', { ...python, parameters: { ...python.parameters, HumanRequestedPython: false } }, []), denied('python_confirmation_required'));
    const result = await callbacks.execute('explicit-python', python, []) as ExecutionResult;
    assert.equal(result.snapshot.outcome, 'succeeded'); await callbacks.complete('The requested Python operation completed.', []);
  }, submit => executionResult(submit.executionId), false, { preference: 'python', extraOperations: [{ name: python.name, version: python.version, source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: { type: 'object', properties: { Code: { type: 'string' }, HumanRequestedPython: { type: 'boolean' } }, required: ['Code', 'HumanRequestedPython'], additionalProperties: false }, fileParameterPointers: [], description: 'Observed Python escape hatch.' }] });
  assert.equal(outcome.submissions.length, 1); assert.deepEqual(outcome.submissions[0]!.operationOrCode, python);
  assert.equal(outcome.record.run.frozenInput.preference, 'python'); assert.equal(outcome.record.run.outcome, 'succeeded');
});

test('H3 Cloud honors explicit C# while a same-purpose operation is available', async () => {
  const outcome = await journey(async callbacks => {
    await assert.rejects(callbacks.execute('wrong-operation-path', operation, []), denied('execution_preference_conflict'));
    const codeArtifactRef = await callbacks.createCode('requested.cs', '// explicitly requested C#');
    const result = await callbacks.execute('explicit-code', { kind: 'code', lane: 'CSharpCode', codeArtifactRef }, []) as ExecutionResult;
    assert.equal(result.snapshot.outcome, 'succeeded'); await callbacks.complete('The requested C# execution completed.', []);
  }, submit => executionResult(submit.executionId), false, { preference: 'csharp' });
  assert.equal(outcome.submissions.length, 1); assert.equal(outcome.submissions[0]!.operationOrCode.kind, 'code');
  assert.equal(outcome.record.run.frozenInput.preference, 'csharp'); assert.equal(outcome.record.run.outcome, 'succeeded');
});

for (const boundary of ['sequence', 'code', 'effects', 'incomplete'] as const) {
  test('generation mismatch with uncertain evidence does not block a corrected write: ' + boundary, async () => {
    const outcome = await journey(async callbacks => {
      const codeArtifactRef = await callbacks.createCode('generation.cs', '// fixture');
      const call: OperationOrCode = boundary === 'sequence' ? { kind: 'sequence', steps: [operation], onFailure: 'Abort' }
        : boundary === 'code' ? { kind: 'code', lane: 'CSharpCode', codeArtifactRef } : operation;
      await callbacks.execute('original-generation', call, []);
      await callbacks.execute('generation-repair', { ...operation, expectedGeneration: 1 }, []);
    }, submit => {
      const result = failed(submit.executionId, 'TargetGenerationMismatch');
      if (boundary === 'effects') result.report!.effects = { createdCount: 1, deletedCount: 0, createdIds: [id()], deletedIds: [], createdIdsTruncated: false, deletedIdsTruncated: false };
      if (boundary === 'incomplete') result.snapshot.resultCompleteness = 'incomplete';
      return result;
    });
    assert.equal(outcome.submissions.length, 2);
  });
}

test('a write past its deadline with an unknown outcome is observed before a redo on the same document, without dispatching', async () => {
  const outcome = await journey(async (callbacks, service) => {
    await assert.rejects(callbacks.execute('lost-write', operation, []), denied('execution_unresolved'));
    const lost = service.store.all<ExecutionRecord>('execution')[0]!;
    lost.submit.deadlineUtc = new Date(Date.now() - 1000).toISOString(); service.store.put('execution', lost.submit.executionId, lost);
    const observed = (error: unknown) => denied('observed_before_redo')(error) && /Nothing was dispatched/.test((error as CloudError).message);
    await assert.rejects(callbacks.execute('redo', operation, []), observed);
    // A replay of the same interrupted call gets the persisted observation again instead of dispatching.
    await assert.rejects(callbacks.execute('redo', operation, []), observed);
    // Past the observation nothing gates the call; the lost write still holds the device's single writer until reconciled.
    const next = await callbacks.execute('redo-after-observation', operation, []) as ExecutionResult;
    assert.equal(next.snapshot.error?.code, 'connector_busy'); assert.equal(next.sourceEvidence, 'not_dispatched');
  }, (submit, count) => {
    if (count > 1) return executionResult(submit.executionId);
    const result = failed(submit.executionId, 'CompileFailed');
    result.sourceEvidence = 'unresolved'; result.report = null;
    Object.assign(result.snapshot, { dispatchState: 'dispatch_intent', outcome: 'unknown', resultCompleteness: 'pending' });
    return result;
  });
  assert.equal(outcome.submissions.length, 1);
  assert.match(outcome.executions[0]!.redoObservation?.text ?? '', /Nothing was dispatched/);
});

// Review 6.1 H-F1/H-F2: a stopped worker's saved code is partial evidence, and a stopped worker cannot reach the host.
const workerModel = { provider: 'boundary', id: 'worker' };
function seedWorkerTask(service: AiMoSessionService, state: TaskRecord['state'], candidates: { artifactId: string; version: number }[] = []): TaskRecord {
  const record = service.store.all<RunRecord>('run').find(value => value.run.phase !== 'terminal')!;
  const task: TaskRecord = { id: id(), batchId: id(), submissionKey: 'delegate-1', payloadHash: digest(id()), scope: { principalId: record.principalId, projectId: record.projectId, conversationId: record.run.conversationId, runId: record.run.runId },
    input: { instruction: 'Write the transfer code.', inputRefs: [] }, requestedModel: workerModel, resolvedModel: workerModel, modelPolicyRevision: 'boundary-v1', modelVerification: 'unverified',
    state, revision: 2, acceptance: 'pending', queuedAt: 1, startedAt: 2, ...(state === 'running' ? {} : { finishedAt: 3 }),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: null }, priceIncomplete: false, steering: [] };
  service.store.transaction(() => { service.store.put('worker_task', task.id, task); indexWorkerTask(service.store, task); if (candidates.length) service.store.put('worker_candidates', task.id, candidates); });
  return task;
}
const setWorkerState = (service: AiMoSessionService, task: TaskRecord, state: TaskRecord['state'], extra: Partial<TaskRecord> = {}) =>
  service.store.put('worker_task', task.id, { ...service.store.get<TaskRecord>('worker_task', task.id)!, state, ...extra });

test('H-F2: the parent cannot execute the candidate of a cancelled or rejected worker; it can once the task succeeded', async () => {
  const outcome = await journey(async (callbacks, service) => {
    const record = service.store.all<RunRecord>('run').find(value => value.run.phase !== 'terminal')!;
    // Saved the way aimo_create_candidate saves: through the worker candidate store, so it never joins the run's results.
    const candidates = (service.workers as unknown as { options: { candidates: typeof service.artifacts } }).options.candidates;
    const codeArtifactRef = candidates.createManaged(record.projectId, record.run.runId, 'transfer.cs', 'Print("half done");', 'code', 'text/plain');
    const worker = seedWorkerTask(service, 'cancelled', [codeArtifactRef]);
    const code = { kind: 'code', lane: 'CSharpCode', codeArtifactRef } as const;
    await assert.rejects(callbacks.execute('partial-code', code, []), denied('candidate_not_executable'));
    setWorkerState(service, worker, 'succeeded', { acceptance: 'rejected', result: { text: 'done' } });
    await assert.rejects(callbacks.execute('rejected-code', code, []), denied('candidate_not_executable'));
    setWorkerState(service, worker, 'succeeded', { acceptance: 'pending', result: { text: 'done' } });
    const result = await callbacks.execute('complete-code', code, []) as ExecutionResult;
    assert.equal(result.snapshot.outcome, 'succeeded');
  }, submit => executionResult(submit.executionId), false, { workers: true });
  assert.equal(outcome.submissions.length, 1, 'only the succeeded candidate reached the host');
});

test('H-F1: a worker cancelled while its host call awaits discovery never dispatches', async () => {
  const outcome = await journey(async (callbacks, service) => {
    await callbacks.discover(); const surface = await callbacks.toolSurface!();
    await callbacks.visualReview!({ targetRef: surface.targetRef, action: 'declare', title: 'Worker write', criteria: ['Review the actual result'] });
    const record = service.store.all<RunRecord>('run').find(value => value.run.phase !== 'terminal')!;
    const execute = (service as unknown as { execute(runId: string, toolCallId: string, call: OperationOrCode, bindings: [], signal?: AbortSignal, targetRef?: string, repair?: string, output?: undefined, agentDriven?: boolean): Promise<ExecutionResult> }).execute.bind(service);
    const discover = service.devices.discover.bind(service.devices);
    let gate!: () => void; const released = new Promise<void>(resolve => { gate = resolve; });
    let entered!: () => void; const waiting = new Promise<void>(resolve => { entered = resolve; });
    service.devices.discover = async (...args: Parameters<typeof discover>) => { entered(); await released; return discover(...args); };
    const cancelled = seedWorkerTask(service, 'running');
    const pending = execute(record.run.runId, workerCallId(cancelled.id, 'c1'), operation, [], undefined, undefined, undefined, undefined, true);
    await waiting;
    setWorkerState(service, cancelled, 'cancelled', { finishedAt: 4 }); // cancelled while the call awaited discovery
    gate();
    await assert.rejects(pending, denied('worker_not_running'));
    // A worker that is still running dispatches through the same path.
    const live = seedWorkerTask(service, 'running');
    const result = await execute(record.run.runId, workerCallId(live.id, 'c1'), operation, [], undefined, undefined, undefined, undefined, true);
    assert.equal(result.snapshot.outcome, 'succeeded');
  }, submit => executionResult(submit.executionId), false, { workers: true });
  assert.equal(outcome.submissions.length, 1, 'the cancelled worker never reached the host');
  assert.equal(outcome.executions.length, 1, 'no execution record was admitted for the cancelled call');
});

test('RC-1: an aimo_run_code replay returns the original execution even when the run no longer accepts new calls', async () => {
  const outcome = await journey(async (callbacks, service) => {
    const request = { lane: 'CSharpCode' as const, name: 'replay.cs', content: 'Print("once");', inputBindings: [] };
    await callbacks.discover(); const surface = await callbacks.toolSurface!();
    await callbacks.visualReview!({ targetRef: surface.targetRef, action: 'declare', title: 'Replay', criteria: ['Review the actual result'] });
    const first = await callbacks.runCode!('run-code-once', request) as ExecutionResult;
    assert.equal(first.snapshot.outcome, 'succeeded');
    const runId = service.store.all<RunRecord>('run').find(value => value.run.phase !== 'terminal')!.run.runId;
    const flip = (requested: boolean) => { const latest = service.store.require<RunRecord>('run', runId); latest.run.cancelSummary.requested = requested; service.store.put('run', runId, latest); };
    flip(true);
    try {
      const replay = await callbacks.runCode!('run-code-once', request) as ExecutionResult;
      assert.equal(replay.snapshot.executionId, first.snapshot.executionId);
      await assert.rejects(callbacks.runCode!('run-code-new', request), denied('run_not_dispatchable'), 'a new call is still refused');
    } finally { flip(false); }
  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 1);
});

// Review 6.1 DT-1: GH writes that can bake into the editable Rhino output fall under the same detail-transfer gate.
const transferIntent = 'Transfer the facade detail from bay A onto bay B.';
const declared = async (callbacks: PiCallbacks) => {
  await callbacks.discover(); const surface = await callbacks.toolSurface!();
  await callbacks.visualReview!({ targetRef: surface.targetRef, action: 'declare', title: 'Bounded candidate check', criteria: ['Review actual result'] });
};
for (const lane of ['CSharpCode', 'GhCode'] as const) {
  test('DT-1: a detail-transfer write without a pre-write baseline is refused before dispatch on the ' + lane + ' lane', async () => {
    const outcome = await journey(async callbacks => {
      await declared(callbacks);
      await assert.rejects(callbacks.runCode!('transfer', { lane, name: 'transfer.cs', content: 'Print("copy detail");', inputBindings: [] }), denied('detail_transfer_baseline_required'));
    }, submit => executionResult(submit.executionId), lane === 'GhCode', { intent: transferIntent });
    assert.equal(outcome.submissions.length, 0);
  });
}
test('DT-1: a GH write without transfer intent still dispatches and records the Rhino document it can bake into', async () => {
  const outcome = await journey(async callbacks => {
    await declared(callbacks);
    const result = await callbacks.runCode!('gh', { lane: 'GhCode', name: 'bake.cs', content: 'Print("bake");', inputBindings: [] }) as ExecutionResult;
    assert.equal(result.snapshot.outcome, 'succeeded');
  }, submit => executionResult(submit.executionId), true);
  assert.equal(outcome.submissions.length, 1);
  const [execution] = outcome.executions;
  assert.equal(execution!.mutatesGh, true);
  assert.equal(execution!.mutatesRhino, false);
  assert.equal(execution!.writesRhinoDocument?.kind === 'host_selector' && execution!.writesRhinoDocument.targetKind, 'Rhino');
});
