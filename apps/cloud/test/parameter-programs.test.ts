// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { assertContract, PROGRAM_MEDIA_TYPE } from '@aimo/contracts';
import type { ExecutionSubmit, ExecutionResult, ParameterProgram, TargetAddress } from '@aimo/contracts';
import { CloudHttp } from '../src/http.js';
import { publishParameterProgram } from '../src/parameter-programs.js';
import { publicToolStatus } from '../src/pi.js';
import type { RunRecord } from '../src/records.js';
import { digest, id, now } from '../src/store.js';
import { actor, eventually, executionResult, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

test('tool status uses actual execution outcomes even when the transport wrapper succeeded', () => {
  const parts = (value: unknown) => [{ type: 'text', text: JSON.stringify(value) }];
  assert.equal(publicToolStatus(parts({ snapshot: { outcome: 'failed' }, report: { success: false, summary: 'private details' } }), false), 'failed');
  assert.equal(publicToolStatus(parts({ snapshot: { outcome: 'cancelled' } }), false), 'cancelled');
  assert.equal(publicToolStatus(parts({ snapshot: { outcome: 'unknown' } }), true), 'running');
  assert.equal(publicToolStatus(parts({ verified: true }), false), 'succeeded');
});

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-program-test-')); const factory = new ManagedPiFactory(); const service = serviceAt(directory, factory, true);
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const task = newTask(service);
  const origin = service.submit(actor, task.conversation.conversationId, task.intent); await eventually(() => service.getRun(actor, origin.runId).run.phase === 'terminal', 'origin');
  const published = publishParameterProgram(service.artifacts, task.project.projectId, origin.runId, { title: 'Tower height', template: 'var height = {{aimo:height}}; // FIXED=12', lane: 'CSharpCode', parameters: [{ name: 'height', label: '高度', type: 'number', default: 12, minimum: 1, maximum: 50, step: .5, unit: 'm' }] });
  const pairing = service.devices.pairing(actor.principalId, 'Program test executor'); const credentials = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: 'program-fixture' });
  const target: TargetAddress = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id(), targetGeneration: 4 };
  const socket = new WebSocket('ws://127.0.0.1:' + address.port + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
  const submissions: ExecutionSubmit[] = []; const errors: unknown[] = []; let epoch = ''; let hold = false, reconciliationQueries = 0;
  let reconcileResult: ((submit: ExecutionSubmit, commandId: string) => void) | undefined;
  const send = (kind: string, payload: unknown, commandId = id()) => socket.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload })));
  const routerIds = new Map<string, string>();
  const finish = (submit: ExecutionSubmit, override?: (result: ExecutionResult) => void, commandId = id()) => { const result = executionResult(submit.executionId); const routerId = routerIds.get(submit.executionId) ?? result.snapshot.routerRunId!; routerIds.set(submit.executionId, routerId); result.snapshot.routerRunId = routerId; override?.(result); send('execution.result', result, commandId); };
  socket.on('open', () => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
  socket.on('message', bytes => { try {
    const envelope = JSON.parse(bytes.toString()); if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; return; }
    if (envelope.kind === 'discovery.request') send('discovery.result', { targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, observation: { state: 'available', observedAt: now() }, availability: 'Ready', displayName: 'Program fixture document' }] }, capabilities: { deviceId: credentials.deviceId, catalogHash: digest([]), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [{ name: 'program_test', version: '1.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: { type: 'object', properties: { height: { type: 'number', minimum: 1, maximum: 50 } }, required: ['height'], additionalProperties: false }, fileParameterPointers: [], description: 'Parameter fixture' }], codeLanes: ['CSharpCode'], supportsHostContinuation: false } }, envelope.commandId);
    if (envelope.kind === 'execution.submit') { submissions.push(envelope.payload); if (!hold) finish(envelope.payload); }
    if (envelope.kind === 'execution.query') { reconciliationQueries++; const submit = submissions.find(value => value.executionId === envelope.payload.executionId); if (submit) reconcileResult?.(submit, envelope.commandId); }
    if (envelope.kind === 'execution.cancel') send('execution.cancelAck', { executionId: envelope.payload.executionId, revision: 2, disposition: 'accepted', cancelState: 'acknowledged' }, envelope.commandId);
    if (envelope.kind === 'error') errors.push(envelope.payload);
  } catch (e) { errors.push(e); } }); socket.on('error', e => errors.push(e));
  await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length > 0, 'discovery');
  const submit = (programRef = published.programRef, requestId = id()) => service.submit(actor, task.conversation.conversationId, { ...task.intent, intent: 'Run saved parameters', clientRequestId: requestId, selectedTarget: target, programArtifactRef: programRef, inputArtifactRefs: [programRef] });
  return { service, factory, task, published, target, submissions, errors, submit, finish, setHold: () => { hold = true; }, setReconcileResult: (value: (submit: ExecutionSubmit, commandId: string) => void) => { reconcileResult = value; }, reconciliationQueries: () => reconciliationQueries, close: async () => { socket.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('program changes materialize exact code, freeze inputs, use native transcript and deduplicate receipt retries', async () => {
  const f = await fixture(); try {
    const program = JSON.parse(readFileSync(f.service.artifacts.path(f.published.programRef), 'utf8')) as ParameterProgram; program.values.height = 15.5;
    const ref = f.service.artifacts.createManaged(f.task.project.projectId, f.service.artifacts.get(f.published.programRef).sourceRunId!, 'Height 15.5', JSON.stringify(program), 'json', PROGRAM_MEDIA_TYPE, [f.published.programRef]);
    const requestId = id(); const first = f.submit(ref, requestId); assert.equal(f.submit(ref, requestId).runId, first.runId);
    await eventually(() => f.service.getRun(actor, first.runId).run.phase === 'terminal', 'program finishes');
    const run = f.service.getRun(actor, first.runId).run; assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error)); assert.equal(f.submissions.length, 1);
    assert.equal(run.transcriptBoundary?.attempts, 1); assert.ok(run.transcriptBoundary?.endEntryId, 'the program run is sealed in its transcript');
    const call = f.submissions[0]!.operationOrCode; assert.equal(call.kind, 'code'); if (call.kind !== 'code') throw Error('code expected');
    assert.equal(readFileSync(f.service.artifacts.path(call.codeArtifactRef), 'utf8'), 'var height = 15.5d; // FIXED=12'); assert.equal(call.expectedGeneration, 4);
    assert.ok(run.frozenInputRefs.some(r => r.artifactId === f.published.templateRef.artifactId)); assert.deepEqual(run.frozenInput.programArtifactRef, ref);
    assert.equal(f.factory.prompts.length, 1, 'only the origin called the model factory');
    const history = f.service.conversation(actor, f.task.conversation.conversationId).messages.filter(m => m.runId === run.runId);
    const projections = history.filter(m => ['aimo_delivery', 'aimo_composition'].includes(m.tool?.name ?? ''));
    const executionTools = history.filter(m => m.role === 'tool' && !projections.includes(m));
    assert.ok(history.some(m => m.role === 'user')); assert.equal(executionTools.length, 1); assert.equal(executionTools[0]!.tool?.status, 'succeeded');
    assert.deepEqual(projections.map(m => m.tool!.name).sort(), ['aimo_composition', 'aimo_delivery']);
    for (const message of projections) { assert.equal(message.runId, run.runId); assert.equal(message.tool!.status, 'succeeded'); assert.deepEqual(message.artifactRefs, run.deliverableRefs ?? []); }
    assert.ok(history.find(m => m.tool?.name === 'aimo_delivery')!.text.trim());
    assert.deepEqual(JSON.parse(history.find(m => m.tool?.name === 'aimo_composition')!.text), { primary: [], supporting: run.deliverableRefs ?? [], notes: [], compare: [] });
    assert.ok(!JSON.stringify(history).includes('FIXED=12'), 'raw code arguments do not enter public messages');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('invalid values and cross-project program inputs are rejected before any execution', async () => {
  const f = await fixture(); try {
    const origin = f.service.artifacts.get(f.published.programRef).sourceRunId!;
    const program = JSON.parse(readFileSync(f.service.artifacts.path(f.published.programRef), 'utf8')) as ParameterProgram; program.values.height = 500;
    const invalid = f.service.artifacts.createManaged(f.task.project.projectId, origin, 'invalid', JSON.stringify(program), 'json', PROGRAM_MEDIA_TYPE);
    assert.throws(() => f.submit(invalid), /不得大于/); assert.equal(f.submissions.length, 0);
    const other = newTask(f.service); const otherRun = f.service.submit(actor, other.conversation.conversationId, other.intent); await eventually(() => f.service.getRun(actor, otherRun.runId).run.phase === 'terminal', 'other origin');
    const foreign = f.service.artifacts.createCode(other.project.projectId, otherRun.runId, 'other.cs', 'secret');
    program.values.height = 12; program.execution = { kind: 'code', lane: 'CSharpCode', templateRef: foreign };
    const cross = f.service.artifacts.createManaged(f.task.project.projectId, origin, 'cross', JSON.stringify(program), 'json', PROGRAM_MEDIA_TYPE);
    assert.throws(() => f.submit(cross), /不可用于当前项目/); assert.equal(f.submissions.length, 0);
  } finally { await f.close(); }
});

test('operation programs preserve the exact operation version and apply declared parameter values', async () => {
  const f = await fixture(); try {
    const program = JSON.parse(readFileSync(f.service.artifacts.path(f.published.programRef), 'utf8')) as ParameterProgram;
    program.execution = { kind: 'operation', name: 'program_test', version: '1.0', baseParameters: { height: 0 } }; program.values.height = 18;
    const ref = f.service.artifacts.createManaged(f.task.project.projectId, f.service.artifacts.get(f.published.programRef).sourceRunId!, 'Operation program', JSON.stringify(program), 'json', PROGRAM_MEDIA_TYPE);
    const receipt = f.submit(ref); await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'terminal', 'operation program');
    assert.equal(f.service.getRun(actor, receipt.runId).run.outcome, 'succeeded'); assert.deepEqual(f.submissions[0]!.operationOrCode, { kind: 'operation', name: 'program_test', version: '1.0', parameters: { height: 18 }, expectedGeneration: 4 }); assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('unknown program execution is reconciled and resumed using the same prepared code and execution', async () => {
  const f = await fixture(); try {
    f.setHold(); const receipt = f.submit(); await eventually(() => f.submissions.length === 1, 'submitted'); const submit = f.submissions[0]!;
    f.finish(submit, result => { result.sourceEvidence = 'unresolved'; result.report = null; result.snapshot.outcome = 'unknown'; result.snapshot.resultCompleteness = 'pending'; result.snapshot.dispatchState = 'observed_running'; });
    await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'recovery_required', 'awaiting reconciliation');
    let run = f.service.getRun(actor, receipt.runId).run;
    assert.throws(() => f.service.resume(actor, run.runId, { resumeRequestId: id(), expectedRunRevision: run.revision }), /reconciliation/);
    f.finish(submit, result => { result.sourceEvidence = 'router_response'; result.snapshot.revision = 5; });
    await eventually(() => f.service.getRun(actor, receipt.runId).run.executionSummaries[0]?.outcome === 'succeeded', 'late result');
    run = f.service.getRun(actor, receipt.runId).run; f.service.resume(actor, run.runId, { resumeRequestId: id(), expectedRunRevision: run.revision });
    await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'terminal', 'resumed');
    assert.equal(f.service.getRun(actor, receipt.runId).run.outcome, 'succeeded'); assert.equal(f.submissions.length, 1); assert.deepEqual(f.errors, []);
    const boundary = f.service.getRun(actor, receipt.runId).run.transcriptBoundary; assert.equal(boundary?.attempts, 2, 'the resumed attempt stays in the same run segment'); assert.ok(boundary?.endEntryId);
  } finally { await f.close(); }
});

test('user reconciliation queries one original execution, deduplicates clicks and never replays the write', async () => {
  const f = await fixture(); try {
    f.setHold(); const receipt = f.submit(); await eventually(() => f.submissions.length === 1, 'submitted'); const submit = f.submissions[0]!;
    f.finish(submit, result => { result.sourceEvidence = 'unresolved'; result.report = null; result.snapshot.outcome = 'unknown'; result.snapshot.resultCompleteness = 'pending'; result.snapshot.dispatchState = 'observed_running'; });
    await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'recovery_required' && f.service.getRun(actor, receipt.runId).modelState === 'stopped', 'awaiting user reconciliation');
    f.setReconcileResult((value, commandId) => f.finish(value, result => { result.sourceEvidence = 'router_response'; result.snapshot.revision = 5; }, commandId));
    const before = f.service.getRun(actor, receipt.runId).run, request = { clientRequestId: 'user-reconcile', expectedRunRevision: before.revision, executionId: submit.executionId };
    const firstRequest = f.service.reconcileRun(actor, receipt.runId, request), replayRequest = f.service.reconcileRun(actor, receipt.runId, request);
    await eventually(() => f.reconciliationQueries() === 1, 'reconciliation query missing');
    await eventually(() => f.errors.length > 0 || f.service.getRun(actor, receipt.runId).run.executionSummaries[0]?.outcome === 'succeeded', 'reconciliation result missing');
    assert.deepEqual(f.errors, []);
    const [first, replay] = await Promise.all([firstRequest, replayRequest]);
    assert.equal(first.phase, 'interrupted'); assert.deepEqual(replay, first); assert.equal(f.reconciliationQueries(), 1); assert.equal(f.submissions.length, 1);
    await assert.rejects(f.service.reconcileRun(actor, receipt.runId, { ...request, clientRequestId: 'stale-reconcile' }), /current recovery revision/);
    const current = f.service.getRun(actor, receipt.runId).run; f.service.resume(actor, receipt.runId, { resumeRequestId: id(), expectedRunRevision: current.revision });
    await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'terminal', 'resumed after user reconciliation');
    assert.equal(f.service.getRun(actor, receipt.runId).run.outcome, 'succeeded'); assert.equal(f.submissions.length, 1); assert.equal(f.factory.prompts.length, 1); assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('cancelling a parameter execution preserves the real host terminal result', async () => {
  const f = await fixture(); try {
    f.setHold(); const receipt = f.submit(); await eventually(() => f.submissions.length === 1, 'submitted'); f.service.cancel(actor, receipt.runId, id());
    await eventually(() => f.service.getRun(actor, receipt.runId).run.cancelSummary.modelStopped, 'program stopped waiting');
    assert.notEqual(f.service.getRun(actor, receipt.runId).run.phase, 'terminal');
    f.finish(f.submissions[0]!, result => { result.snapshot.outcome = 'cancelled'; result.snapshot.cancelState = 'acknowledged'; result.snapshot.revision = 5; result.report!.success = false; result.report!.status = 'cancelled'; result.report!.code = 'Cancelled'; });
    await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'terminal', 'cancel result');
    assert.equal(f.service.getRun(actor, receipt.runId).run.outcome, 'cancelled'); assert.equal(f.submissions.length, 1); assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('saved parameter programs use the same project approval snapshot and provenance as model submissions', async () => {
  const f = await fixture();
  try {
    f.service.updateProjectSettings(actor, f.task.project.projectId, { approvalMode: 'yolo', expectedRevision: 0 });
    const requestId = id(), receipt = f.submit(f.published.programRef, requestId);
    f.service.updateProjectSettings(actor, f.task.project.projectId, { approvalMode: 'ask', expectedRevision: 1 });
    assert.equal(f.submit(f.published.programRef, requestId).runId, receipt.runId);
    const run = f.service.getRun(actor, receipt.runId).run;
    assert.equal(run.frozenInput.approvalMode, 'yolo');
    assert.deepEqual(run.approvalResolution, { source: 'project', projectSettingsRevision: 1 });
    await eventually(() => f.service.getRun(actor, receipt.runId).run.phase === 'terminal', 'program finishes');
    assert.equal(f.service.getRun(actor, receipt.runId).run.frozenInput.approvalMode, 'yolo');
  } finally { await f.close(); }
});
