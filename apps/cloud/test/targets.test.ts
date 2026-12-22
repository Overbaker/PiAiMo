// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertContract, executionDigest } from '@aimo/contracts';
import type { InputResponseRequest, Run, TargetAddress } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import type { Actor, DeviceRecord } from '../src/auth.js';
import type { ConversationRecord, ExecutionRecord, RunRecord } from '../src/records.js';
import { loadBundle } from '../src/pi.js';
import { CloudError, digest, id, now } from '../src/store.js';

const failure = (code: string) => (error: unknown): boolean => error instanceof CloudError && error.error.code === code;
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-target-admission-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('test-only') }], piFactory: { history: () => [], open: async () => { throw new Error('No model is needed for target admission tests.'); } } });
  const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: '', csrfToken: '' };
  const project = service.createProject(actor, 'Targets'); const conversation = service.createConversation(actor, project.projectId, { title: 'Target input' });
  const deviceId = id(); const hostInstanceId = id(); const documentId = id();
  const selector: TargetAddress = { kind: 'host_selector', deviceId, hostInstanceId, targetKind: 'Rhino', scope: 'RhinoDocument', documentId };
  const device: DeviceRecord = { device: { deviceId, ownerPrincipalId: actor.principalId, displayName: 'Paired device', connectionState: 'online', connectorVersion: '0.1.0', observedAt: now(), connectionEpoch: id() }, credentialHash: credentialHash('test-device-only'), deviceIdentity: 'test-device' };
  service.store.put('device', deviceId, device);
  const observe = (target: TargetAddress | null = selector) => service.store.put('discovery', deviceId, { targets: { deviceId, observedAt: now(), completeness: 'complete', targets: target ? [{ target, observation: { state: 'available', observedAt: now() }, availability: 'Ready', displayName: 'Observed document' }] : [] }, capabilities: { deviceId, catalogHash: digest([]), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: ['CSharpCode'], supportsHostContinuation: false } });
  observe();
  const handle = (generation = 4, opaqueHandle = 'recorded-handle'): TargetAddress => ({ kind: 'host_handle', deviceId, opaqueHandle, metadata: { hostInstanceId, documentId, targetKind: 'Rhino', scope: 'RhinoDocument', targetGeneration: generation } });
  const recordReport = async (target = handle(), projectId = project.projectId) => {
    const base = { executionId: id(), projectId, runId: id(), conversationId: conversation.conversationId, agentId: id(), deadlineUtc: new Date(Date.now() + 60_000).toISOString(), target: selector, operationOrCode: { kind: 'code' as const, lane: 'CSharpCode' as const, codeArtifactRef: { artifactId: id(), version: 1 } }, inputBindings: [] };
    const submit = { ...base, requestDigest: await executionDigest(base) };
    const snapshot = { executionId: base.executionId, revision: 2, dispatchState: 'terminal' as const, cancelState: 'none' as const, outcome: 'succeeded' as const, resultCompleteness: 'complete' as const, targetObservation: { state: 'available' as const, observedAt: now() }, artifactRefs: [] };
    const execution: ExecutionRecord = { submit, snapshot, toolCallId: id(), toolDigest: digest([]), sent: true, cancelRequested: false, result: { snapshot, sourceEvidence: 'router_response', report: { success: true, status: 'succeeded', code: '', summary: 'Actual-shaped trusted ledger report.', compilation: { phase: 'Succeeded', succeeded: true, diagnostics: [] }, effects: null, target, warnings: [] } } };
    assertContract('ExecutionResult', execution.result); service.store.put('execution', base.executionId, execution); return execution;
  };
  const waitingRun = (): RunRecord => {
    const runId = id();
    const run = assertContract<Run>('Run', { runId, conversationId: conversation.conversationId, phase: 'waiting_input', outcome: null, acceptedAt: now(), revision: 0, eventCursor: 0, frozenInput: { clientRequestId: id(), intent: 'Pick a document and output format.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: false, executions: [] }, inputRequest: { inputRequestId: id(), runId, inputRevision: 0, createdAt: now(), status: 'open', questions: [{ questionId: 'target', kind: 'target', prompt: 'Document?', required: true, targets: [selector] }, { questionId: 'format', kind: 'choice', prompt: 'Format?', required: true, options: [{ optionId: 'png', label: 'PNG' }] }] } });
    const record: RunRecord = { run, projectId: project.projectId, principalId: 'owner', bundle: loadBundle(), modelState: 'running', metrics: { modelTurns: 0, invalidToolCalls: 0 } };
    service.store.put('run', runId, record); return record;
  };
  return { service, actor, project, conversation, device, selector, handle, observe, recordReport, waitingRun, close: async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('target answer validation and database failure never leave an unaccepted conversation binding', async () => {
  const f = await fixture();
  try {
    const record = f.waitingRun(); const input = record.run.inputRequest!;
    const answer: InputResponseRequest = { clientRequestId: id(), inputRequestId: input.inputRequestId, inputRevision: 0, answers: [{ questionId: 'target', kind: 'target', target: f.selector }, { questionId: 'format', kind: 'choice', optionId: 'invalid-option' }] };
    assert.throws(() => f.service.answer(f.actor, record.run.runId, answer), failure('input_option_invalid'));
    assert.equal(f.service.store.require<ConversationRecord>('conversation', f.conversation.conversationId).selectedTarget, undefined);
    assert.equal(f.service.getRun(f.actor, record.run.runId).run.selectedTarget, undefined);
    answer.answers[1] = { questionId: 'format', kind: 'choice', optionId: 'png' };
    // A failure after the conversation write must roll back target/input/idempotency/event together.
    f.service.store.db.exec("CREATE TRIGGER fail_run_update BEFORE UPDATE ON records WHEN NEW.bucket='run' BEGIN SELECT RAISE(ABORT,'injected run commit failure'); END;");
    assert.throws(() => f.service.answer(f.actor, record.run.runId, answer), /injected run commit failure/);
    assert.equal(f.service.store.require<ConversationRecord>('conversation', f.conversation.conversationId).selectedTarget, undefined);
    assert.equal(f.service.getRun(f.actor, record.run.runId).run.inputRequest!.status, 'open');
    assert.equal(f.service.store.cursor(f.conversation.conversationId), 0);
    assert.equal(f.service.store.get('request', 'input:' + record.run.runId + ':' + answer.clientRequestId), undefined);
    f.service.store.db.exec('DROP TRIGGER fail_run_update;');
    const receipt = f.service.answer(f.actor, record.run.runId, answer);
    assert.equal(receipt.runId, record.run.runId); assert.deepEqual(f.service.store.require<ConversationRecord>('conversation', f.conversation.conversationId).selectedTarget, f.selector);
    assert.deepEqual(f.service.getRun(f.actor, record.run.runId).run.selectedTarget, f.selector);
    assert.equal(f.service.getRun(f.actor, record.run.runId).run.inputRequest!.status, 'answered');
  } finally { await f.close(); }
});

test('closed product task cannot accept a lingering open target question', async () => {
  const f = await fixture();
  try {
    const record = f.waitingRun(); record.run.phase = 'terminal'; record.run.outcome = 'abandoned'; record.modelState = 'stopped'; f.service.store.put('run', record.run.runId, record);
    const input = record.run.inputRequest!;
    assert.throws(() => f.service.answer(f.actor, record.run.runId, { clientRequestId: id(), inputRequestId: input.inputRequestId, inputRevision: 0, answers: [{ questionId: 'target', kind: 'target', target: f.selector }, { questionId: 'format', kind: 'choice', optionId: 'png' }] }), failure('input_stale'));
    assert.equal(f.service.store.require<ConversationRecord>('conversation', f.conversation.conversationId).selectedTarget, undefined);
    assert.equal(f.service.getRun(f.actor, record.run.runId).run.outcome, 'abandoned');
  } finally { await f.close(); }
});

test('recorded host handle is admitted only with trusted project/device/selector provenance and current instance observation', async () => {
  const f = await fixture();
  try {
    const known = f.handle();
    assert.throws(() => f.service.createConversation(f.actor, f.project.projectId, { title: 'Unknown', selectedTarget: known }), failure('target_handle_untrusted'));
    await f.recordReport(known, 'different-project');
    assert.throws(() => f.service.createConversation(f.actor, f.project.projectId, { title: 'Foreign source', selectedTarget: known }), failure('target_handle_untrusted'));
    await f.recordReport(known);
    const accepted = f.service.createConversation(f.actor, f.project.projectId, { title: 'Recorded handle', selectedTarget: known }); assert.deepEqual(accepted.selectedTarget, known);
    const altered = { ...known, metadata: { ...(known as Extract<TargetAddress, { kind: 'host_handle' }>).metadata, documentId: id() } } as TargetAddress;
    assert.throws(() => f.service.createConversation(f.actor, f.project.projectId, { title: 'Altered metadata', selectedTarget: altered }), failure('target_handle_untrusted'));
    const otherDeviceId = id();
    f.service.store.put('device', otherDeviceId, { ...f.device, device: { ...f.device.device, deviceId: otherDeviceId } });
    f.service.store.put('discovery', otherDeviceId, { ...f.service.devices.observed(f.device.device.deviceId), targets: { deviceId: otherDeviceId, observedAt: now(), completeness: 'complete', targets: [{ target: { ...f.selector, deviceId: otherDeviceId }, observation: { state: 'available', observedAt: now() }, availability: 'Ready', displayName: 'Another paired device' }] } });
    assert.throws(() => f.service.createConversation(f.actor, f.project.projectId, { title: 'Foreign device', selectedTarget: { ...known, deviceId: otherDeviceId } as TargetAddress }), failure('target_handle_untrusted'));
    f.observe({ ...f.selector, hostInstanceId: id() } as TargetAddress);
    assert.throws(() => f.service.createConversation(f.actor, f.project.projectId, { title: 'Replaced host instance', selectedTarget: known }), failure('target_not_observed'));
    f.observe(null);
    assert.throws(() => f.service.createConversation(f.actor, f.project.projectId, { title: 'Missing host', selectedTarget: known }), failure('target_not_observed'));
    f.observe(); f.device.device.connectionState = 'offline'; f.service.store.put('device', f.device.device.deviceId, f.device);
    assert.throws(() => f.service.createConversation(f.actor, f.project.projectId, { title: 'Offline', selectedTarget: known }), failure('target_not_observed'));
    f.device.device.connectionState = 'revoked'; f.service.store.put('device', f.device.device.deviceId, f.device);
    assert.throws(() => f.service.createConversation(f.actor, f.project.projectId, { title: 'Revoked', selectedTarget: known }), failure('device_revoked'));
  } finally { await f.close(); }
});

test('a known newer observed or reported generation rejects an older genuine handle', async () => {
  const f = await fixture();
  try {
    const old = f.handle(4, 'old-real-handle'); await f.recordReport(old);
    f.observe({ ...f.selector, targetGeneration: 5 } as TargetAddress);
    assert.throws(() => f.service.createConversation(f.actor, f.project.projectId, { title: 'Old observation', selectedTarget: old }), failure('target_stale'));
    f.observe(); const newer = f.handle(5, 'new-real-handle'); await f.recordReport(newer);
    assert.throws(() => f.service.createConversation(f.actor, f.project.projectId, { title: 'Superseded', selectedTarget: old }), failure('target_stale'));
    assert.deepEqual(f.service.createConversation(f.actor, f.project.projectId, { title: 'Current report', selectedTarget: newer }).selectedTarget, newer);
  } finally { await f.close(); }
});
