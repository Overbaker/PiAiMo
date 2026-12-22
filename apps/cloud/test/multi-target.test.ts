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
import type { AiMoSessionService } from '../src/sessions.js';
import type { PiCallbacks } from '../src/pi.js';
import type { ConversationRecord, ExecutionRecord, RunRecord, TargetReference } from '../src/records.js';
import { CloudHttp } from '../src/http.js';
import { CloudError, digest, id, now } from '../src/store.js';
import { actor, eventually, executionResult, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

const operation = { kind: 'operation', name: 'test_write', version: '1.0.0', parameters: {} } as const;
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;

/** Actual authenticated WS and SQLite; only the Pi provider and Router response are fixtures. */
async function journey(work: (callbacks: PiCallbacks, service: AiMoSessionService) => Promise<void>, resultFor: (submit: ExecutionSubmit, count: number) => ExecutionResult, grasshopper = false, options: { preference?: ExecutionPreference; extraOperations?: OperationCapability[] } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-multi-target-'));
  let workError: unknown;
  const factory = new ManagedPiFactory(async (_manager, callbacks) => {
    try { await work(callbacks, service); } catch (error) { workError = error; throw error; }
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
    const ghTarget: TargetAddress = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Grasshopper', scope: 'GhDocument', documentId: id() };
    let epoch = '';
    const send = (kind: DeviceEnvelope['kind'], payload: unknown, commandId: string) => socket!.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload })));
    socket = new WebSocket('ws://127.0.0.1:' + address.port + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
    socket.on('open', () => socket!.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
    socket.on('error', error => errors.push(error));
    socket.on('message', bytes => {
      try {
        const envelope = JSON.parse(bytes.toString());
        if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; return; }
        if (envelope.kind === 'discovery.request') {
          const address = envelope.payload.target ?? target;
          const selected = address.kind === 'host_handle' ? address.metadata : address;
          send('discovery.result', {
          targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: [target, ghTarget].map(target => ({ target, observation: { state: 'available', observedAt: now() }, availability: 'Ready', displayName: target.targetKind })) },
          capabilities: { deviceId: credentials.deviceId, catalogHash: digest(operation), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [...(options.extraOperations ?? []), { name: operation.name, version: operation.version, source: 'host', targetKind: selected.targetKind, scope: selected.scope, parameterSchema: { type: 'object', properties: { value: { type: 'integer' } }, additionalProperties: false }, fileParameterPointers: [], description: 'Test write' }], codeLanes: [selected.targetKind === 'Grasshopper' ? 'GhCode' : 'CSharpCode'], supportsHostContinuation: false },
        }, envelope.commandId); }
        if (envelope.kind === 'execution.submit') { submissions.push(envelope.payload); send('execution.result', resultFor(envelope.payload, submissions.length), envelope.commandId); }
        if (envelope.kind === 'error') errors.push(envelope.payload);
      } catch (error) { errors.push(error); }
    });
    await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length > 0 || errors.length > 0, 'Authenticated discovery did not arrive');
    assert.deepEqual(errors, []);
    // This journey exercises routing inside a scope the user has confirmed.
    service.updateWorkingSet(actor, task.conversation.conversationId, { expectedRevision: 0, routingMode: 'auto', entries: [target, ghTarget].map((target, index) => ({ entryId: 'confirmed.' + index, target, role: 'edit', label: 'Confirmed document ' + index, provenance: 'user' })) });
    const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, selectedTarget: target, ...(options.preference ? { preference: options.preference } : {}) });
    await eventually(() => service.store.require<RunRecord>('run', receipt.runId).modelState === 'stopped' || errors.length > 0, 'Pi journey did not stop');
    assert.deepEqual(errors, []); if (workError) throw workError;
    const record = service.store.require<RunRecord>('run', receipt.runId);
    const executions = service.store.all<ExecutionRecord>('execution');
    const mappings = executions.map(execution => service.store.get<string>('tool_call', receipt.runId + ':' + execution.toolCallId));
    const references = service.store.require<ConversationRecord>('conversation', task.conversation.conversationId).targetReferences;
    await http.close(); socket.terminate(); socket = undefined;
    const restored = serviceAt(directory, new ManagedPiFactory());
    try {
      assert.deepEqual(restored.store.all<ExecutionRecord>('execution'), executions);
      assert.deepEqual(executions.map(execution => restored.store.get<string>('tool_call', receipt.runId + ':' + execution.toolCallId)), mappings);
      assert.deepEqual(restored.store.require<ConversationRecord>('conversation', task.conversation.conversationId).targetReferences, references);
      assert.equal((restored.pi as ManagedPiFactory).opens, 0);
    } finally { await restored.close(); }
    return { submissions, executions, record };
  } finally { socket?.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
}

const refs = async (callbacks: PiCallbacks) => (await callbacks.discover() as { targetReferences: TargetReference[] }).targetReferences;

test('inspection cannot change focus and removed scope blocks future work while replay retains its revision', async () => {
  const outcome = await journey(async (callbacks, service) => {
    const targets = await refs(callbacks); const [a, b] = targets;
    await callbacks.discover(a!.targetRef);
    const before = await callbacks.toolSurface!();
    await callbacks.discover(b!.targetRef, true);
    assert.equal((await callbacks.toolSurface!()).targetRef, before.targetRef);
    const result = await callbacks.execute('original', operation, [], undefined, a!.targetRef);
    const record = service.store.all<RunRecord>('run').at(-1)!;
    const set = service.getWorkingSet(actor, record.run.conversationId);
    service.updateWorkingSet(actor, record.run.conversationId, { expectedRevision: set.revision, routingMode: 'fixed', entries: [] });
    assert.deepEqual(await callbacks.execute('original', operation, [], undefined, a!.targetRef), result);
    await assert.rejects(callbacks.execute('new', operation, [], undefined, a!.targetRef), denied('working_set_target_required'));
    const execution = service.store.all<ExecutionRecord>('execution')[0]!;
    assert.equal(execution.workingSetRevision, set.revision);
    assert.equal(execution.scopeDigest, digest({ requestDigest: execution.submit.requestDigest, workingSetRevision: set.revision }));
  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 1);
});

test('removing scope during pending discovery prevents dispatch', async () => {
  const outcome = await journey(async (callbacks, service) => {
    const [a] = await refs(callbacks); const original = service.devices.discover.bind(service.devices);
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
    service.devices.discover = async (...args) => { entered(); await gate; return original(...args); };
    try {
      const pending = callbacks.execute('scope-race', operation, [], undefined, a!.targetRef);
      const rejected = assert.rejects(pending, denied('working_set_target_required'));
      await started;
      const run = service.store.all<RunRecord>('run').at(-1)!; const set = service.getWorkingSet(actor, run.run.conversationId);
      service.updateWorkingSet(actor, run.run.conversationId, { expectedRevision: set.revision, routingMode: 'fixed', entries: [] });
      release(); await rejected;
    } finally { release(); service.devices.discover = original; }
  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 0);
});

test('one run executes Rhino and GH references; replay stays on its original target after focus changes and restart', async () => {
  const outcome = await journey(async callbacks => {
    const targets = await refs(callbacks); assert.equal(targets.length, 2);
    const [rhino, gh] = targets;
    assert.deepEqual((await refs(callbacks)).map(value => value.targetRef), targets.map(value => value.targetRef));
    await callbacks.discover(rhino!.targetRef);
    const first = await callbacks.execute('rhino', operation, [], undefined, rhino!.targetRef) as ExecutionResult;
    const ghObservation = await callbacks.discover(gh!.targetRef) as { targetDiscovery: { targetRef: string; capabilities: { codeLanes: string[] } } };
    assert.equal(ghObservation.targetDiscovery.targetRef, gh!.targetRef);
    assert.deepEqual(ghObservation.targetDiscovery.capabilities.codeLanes, ['GhCode']);
    const surface = await callbacks.toolSurface!(); assert.equal(surface.targetRef, gh!.targetRef);
    await assert.rejects(callbacks.execute('rhino', operation, [], undefined, gh!.targetRef), denied('tool_call_conflict'));
    assert.deepEqual(await callbacks.execute('rhino', operation, [], undefined, rhino!.targetRef), first);
    await callbacks.execute('gh', operation, [], undefined, gh!.targetRef);
    await callbacks.complete('Both documents verified.', []);
  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 2);
  assert.equal(outcome.submissions[0]!.target.kind === 'host_selector' && outcome.submissions[0]!.target.targetKind, 'Rhino');
  assert.equal(outcome.submissions[1]!.target.kind === 'host_selector' && outcome.submissions[1]!.target.targetKind, 'Grasshopper');
  assert.equal(outcome.submissions[0]!.runId, outcome.submissions[1]!.runId);
  assert.equal(outcome.record.run.outcome, 'succeeded');
});

test('target references reject forged and foreign conversation IDs, stale observation and revoked ownership', async () => {
  const outcome = await journey(async (callbacks, service) => {
    const [rhino, gh] = await refs(callbacks);
    await assert.rejects(callbacks.discover(id()), denied('target_reference_unknown'));
    const run = service.store.all<RunRecord>('run')[0]!;
    const foreign = service.createConversation(actor, run.projectId, { title: 'Other conversation' });
    const foreignRecord = service.store.require<ConversationRecord>('conversation', foreign.conversationId);
    foreignRecord.targetReferences = [{ targetRef: id(), target: rhino!.target }]; service.store.put('conversation', foreign.conversationId, foreignRecord);
    await assert.rejects(callbacks.execute('foreign', operation, [], undefined, foreignRecord.targetReferences[0]!.targetRef), denied('target_reference_unknown'));
    const observed = service.devices.observed(rhino!.target.deviceId);
    service.store.put('discovery', rhino!.target.deviceId, { ...observed, targets: { ...observed.targets, targets: [] } });
    await assert.rejects(callbacks.execute('stale', operation, [], undefined, rhino!.targetRef), denied('target_not_observed'));
    service.store.put('discovery', rhino!.target.deviceId, observed);
    const device = service.store.require<any>('device', rhino!.target.deviceId);
    device.device.ownerPrincipalId = 'other'; service.store.put('device', rhino!.target.deviceId, device);
    await assert.rejects(callbacks.execute('revoked', operation, [], undefined, gh!.targetRef), error => error instanceof CloudError && error.error.category === 'auth');
    assert.equal((await refs(callbacks)).length, 0, 'revoked default focus must not make discovery throw or expose targets');
  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 0);
});

test('in-flight discovery cannot redirect a call when the run focus changes', async () => {
  const outcome = await journey(async (callbacks, service) => {
    const [rhino, gh] = await refs(callbacks);
    const discover = service.devices.discover.bind(service.devices);
    let enter!: () => void; let release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    service.devices.discover = async (deviceId, target) => { if (target && JSON.stringify(target) === JSON.stringify(rhino!.target)) { enter(); await gate; } return discover(deviceId, target); };
    const pending = callbacks.execute('race', operation, [], undefined, rhino!.targetRef);
    await entered;
    await callbacks.discover(gh!.targetRef);
    release(); await pending;
    service.devices.discover = discover;
    await callbacks.complete('Original target verified.', []);
  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 1);
  assert.equal(outcome.submissions[0]!.target.kind === 'host_selector' && outcome.submissions[0]!.target.targetKind, 'Rhino');
  assert.equal(outcome.record.run.selectedTarget?.kind === 'host_selector' && outcome.record.run.selectedTarget.targetKind, 'Grasshopper');
});

test('an in-flight unknown result on a prior target does not gate another reference; the busy host writer declines to dispatch', async () => {
  const outcome = await journey(async callbacks => {
    const [rhino, gh] = await refs(callbacks);
    await assert.rejects(callbacks.execute('first', operation, [], undefined, rhino!.targetRef), denied('execution_unresolved'));
    const second = await callbacks.execute('second', operation, [], undefined, gh!.targetRef) as ExecutionResult;
    assert.equal(second.snapshot.error?.code, 'connector_busy'); assert.equal(second.sourceEvidence, 'not_dispatched');
  }, submit => {
    const result = executionResult(submit.executionId); result.sourceEvidence = 'unresolved'; result.report = null;
    Object.assign(result.snapshot, { dispatchState: 'dispatch_intent', outcome: 'unknown', resultCompleteness: 'pending' }); return result;
  });
  assert.equal(outcome.submissions.length, 1);
});

test('an already bound run accepts a versioned target clarification without changing earlier execution', async () => {
  const outcome = await journey(async (callbacks, service) => {
    const [rhino, gh] = await refs(callbacks);
    await callbacks.execute('before-answer', operation, [], undefined, rhino!.targetRef);
    const pending = callbacks.requestInput([{ kind: 'target', questionId: 'next-target', prompt: 'Next document?', required: true, targets: [gh!.target] }]);
    const run = service.store.all<RunRecord>('run')[0]!; const input = run.run.inputRequest!;
    service.answer(actor, run.run.runId, { clientRequestId: id(), inputRequestId: input.inputRequestId, inputRevision: input.inputRevision, answers: [{ kind: 'target', questionId: 'next-target', target: gh!.target }] });
    await pending;
    assert.deepEqual((await callbacks.toolSurface!()).target, gh!.target);
    await callbacks.execute('after-answer', operation, [], undefined, gh!.targetRef);
    await callbacks.complete('Both execution targets verified.', []);
  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 2);
  assert.notDeepEqual(outcome.submissions[0]!.target, outcome.submissions[1]!.target);
});

test('a document removed during targeted discovery is rejected before dispatch', async () => {
  const outcome = await journey(async (callbacks, service) => {
    const [rhino] = await refs(callbacks);
    const discover = service.devices.discover.bind(service.devices);
    service.devices.discover = async (deviceId, target) => {
      const observation = await discover(deviceId, target);
      if (target) service.store.put('discovery', deviceId, { ...observation, targets: { ...observation.targets, targets: [] } });
      return observation;
    };
    await assert.rejects(callbacks.execute('closed-during-lookup', operation, [], undefined, rhino!.targetRef), denied('target_not_observed'));
    service.devices.discover = discover;
  }, submit => executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 0);
});

test('scaffold cannot introduce a component handle belonging to another document', async () => {
  const outcome = await journey(async callbacks => {
    const gh = (await refs(callbacks)).find(reference => reference.target.kind === 'host_selector' && reference.target.targetKind === 'Grasshopper')!;
    await callbacks.execute('wrong-document-report', { kind: 'compose', action: 'ComponentScaffold', spec: { displayLabel: 'Test', summary: 'Untrusted child', body: ['// fixture'] } }, [], undefined, gh.targetRef);
    assert.equal((await refs(callbacks)).filter(reference => reference.target.kind === 'host_handle').length, 0);
  }, submit => {
    const result = executionResult(submit.executionId);
    if (submit.target.kind === 'host_selector') result.report!.target = { kind: 'host_handle', deviceId: submit.target.deviceId, opaqueHandle: 'wrong-document', metadata: { hostInstanceId: submit.target.hostInstanceId, targetKind: 'Grasshopper', scope: 'GhComponent', documentId: id(), componentId: id(), targetGeneration: 1 } };
    return result;
  });
  assert.equal(outcome.submissions.length, 1);
});

test('a targeted discovery re-observes its target after a reconnect cleared the stored observation', async () => {
  await journey(async (callbacks, service) => {
    const [rhino] = await refs(callbacks);
    const observed = service.devices.observed(rhino!.target.deviceId);
    service.store.delete('discovery', rhino!.target.deviceId);
    const result = await callbacks.discover(rhino!.targetRef) as { targetDiscovery: { targetRef: string } };
    assert.equal(result.targetDiscovery.targetRef, rhino!.targetRef);
    // Discovery runs first, but the reference is still validated against what it observed.
    const original = service.devices.discover.bind(service.devices);
    service.devices.discover = async deviceId => { const empty = { ...observed, targets: { ...observed.targets, targets: [] } }; service.store.put('discovery', deviceId, empty); return empty; };
    try {
      service.store.delete('discovery', rhino!.target.deviceId);
      await assert.rejects(callbacks.discover(rhino!.targetRef), denied('target_not_observed'));
    } finally { service.devices.discover = original; }
  }, submit => executionResult(submit.executionId));
});
