// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { assertContract } from '@aimo/contracts';
import type { DeviceEnvelope, ExecutionPreference, ExecutionResult, ExecutionSubmit, TargetAddress } from '@aimo/contracts';
import type { PiCallbacks } from '../src/pi.js';
import type { AiMoSessionService } from '../src/sessions.js';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { CloudHttp } from '../src/http.js';
import { CloudError, digest, id, now } from '../src/store.js';
import { actor, eventually, executionResult, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

const write = { kind: 'operation', name: 'test_write', version: '1.0.0', parameters: {} } as const;
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;

/** Authenticated WS and SQLite; only the Pi provider and the host responses are fixtures. The host reports generation 7. */
async function journey(work: (callbacks: PiCallbacks, service: AiMoSessionService, runId: () => string) => Promise<void>, resultFor: (submit: ExecutionSubmit, count: number, target: TargetAddress) => ExecutionResult, preference?: ExecutionPreference) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-notice-actions-'));
  let workError: unknown, runId = '';
  const factory = new ManagedPiFactory(async (_manager, callbacks) => { try { await work(callbacks, service, () => runId); } catch (error) { workError = error; throw error; } });
  const service = serviceAt(directory, factory, true);
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
  let socket: WebSocket | undefined;
  const submissions: ExecutionSubmit[] = [], errors: unknown[] = [];
  try {
    await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    const task = newTask(service);
    const pairing = service.devices.pairing(actor.principalId, 'Notice device');
    const credentials = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: 'notice-fixture' });
    const target: TargetAddress = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id(), targetGeneration: 7 } as TargetAddress;
    const operation = (name: string, mutability: 'read_only' | 'mutating', properties: Record<string, unknown> = {}) => ({ name, version: name === 'select_objects' ? '1.1.0' : '1.0.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', mutability, parameterSchema: { type: 'object', properties, additionalProperties: false }, fileParameterPointers: [], description: name });
    let epoch = '';
    const send = (kind: DeviceEnvelope['kind'], payload: unknown, commandId: string) => socket!.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload })));
    socket = new WebSocket('ws://127.0.0.1:' + address.port + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
    socket.on('open', () => socket!.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false, supportsRhinoTargetBinding: true }, unsettledExecutions: [] })));
    socket.on('error', error => errors.push(error));
    socket.on('message', bytes => {
      try {
        const envelope = JSON.parse(bytes.toString());
        if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; return; }
        if (envelope.kind === 'discovery.request') {
          const operations = [operation('test_write', 'mutating', { value: { type: 'number' } }), operation('undo', 'mutating'), operation('select_objects', 'read_only', { Ids: { type: 'array', items: { type: 'string' } }, Replace: { type: 'boolean' } })];
          send('discovery.result', {
            targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target: { ...target, targetGeneration: 7 }, observation: { state: 'available', observedAt: now() }, availability: 'Ready', displayName: 'wall.3dm' }] },
            capabilities: { deviceId: credentials.deviceId, catalogHash: digest(operations), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: ['CSharpCode'], supportsHostContinuation: false },
          }, envelope.commandId);
        }
        if (envelope.kind === 'execution.submit') { submissions.push(envelope.payload); send('execution.result', resultFor(envelope.payload, submissions.length, target), envelope.commandId); }
        if (envelope.kind === 'error') errors.push(envelope.payload);
      } catch (error) { errors.push(error); }
    });
    await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length > 0 || errors.length > 0, 'Authenticated discovery did not arrive');
    const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, selectedTarget: target, ...(preference ? { preference } : {}) });
    runId = receipt.runId;
    await eventually(() => service.store.require<RunRecord>('run', receipt.runId).modelState === 'stopped' || errors.length > 0, 'Pi journey did not stop');
    assert.deepEqual(errors, []); if (workError) throw workError;
    const events = service.store.replay(task.conversation.conversationId, 0);
    return { submissions, record: service.store.require<RunRecord>('run', receipt.runId), events, view: service.runView(actor, receipt.runId) };
  } finally { socket?.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); }
}

const createdIds = [id(), id(), id()];
function failedAfterCreating(submit: ExecutionSubmit, target: TargetAddress): ExecutionResult {
  const result = executionResult(submit.executionId);
  result.snapshot.outcome = 'failed';
  Object.assign(result.report!, { success: false, status: 'failed', code: 'RuntimeException', summary: 'Script threw after adding objects.', compilation: { phase: 'Succeeded', succeeded: true, diagnostics: [] },
    effects: { createdCount: 3, deletedCount: 0, createdIds, deletedIds: [], createdIdsTruncated: false, deletedIdsTruncated: false, undoRecordComplete: true, countsReliable: true }, target: { ...target, targetGeneration: 7 } });
  return result;
}

test('a failed write that added objects produces a live notice; the agent keeps working and 查看变化 selects exactly the reported ids', { timeout: 20_000 }, async () => {
  const outcome = await journey(async (callbacks, service, runId) => {
    const failure = await callbacks.execute('script', write, []) as ExecutionResult;
    assert.equal(failure.snapshot.outcome, 'failed');
    // Nothing waits: the run is still running and the next write is admitted at once.
    const running = service.store.require<RunRecord>('run', runId());
    assert.equal(running.run.phase, 'running'); assert.equal(running.run.inputRequest, undefined);
    const [notice] = service.runView(actor, runId()).executionNotices!;
    assert.equal(notice!.headline, '操作执行失败，执行期间 wall.3dm 新增 3 个对象，可在 Rhino 中按 Ctrl+Z 撤销');
    assert.deepEqual(notice!.actions.map(a => a.action), ['view_changes'], 'no automated undo is offered');
    assert.throws(() => service.noticeAction(actor, runId(), failure.snapshot.executionId, { action: 'undo_execution' as never, clientRequestId: id() }));
    const clientRequestId = id();
    const accepted = service.noticeAction(actor, runId(), failure.snapshot.executionId, { action: 'view_changes', clientRequestId });
    assert.equal(accepted.actionResults!.at(-1)!.state, 'running');
    await eventually(() => service.notices.record(failure.snapshot.executionId)!.notice.actionResults!.at(-1)!.state !== 'running', 'the view action did not finish');
    assert.equal(service.notices.record(failure.snapshot.executionId)!.notice.actionResults!.at(-1)!.message, '已在 Rhino 中选中变化的对象');
    const items = service.notices.modelItems(runId());
    assert.deepEqual(items.map(item => item.customType), ['aimo.execution-notice', 'aimo.user-action']);
    assert.match(items[1]!.content, /"initiatedBy":"user"/);
    const next = await callbacks.execute('continue', { ...write, parameters: { value: 1 } }, []) as ExecutionResult;
    assert.equal(next.snapshot.outcome, 'succeeded');
    await callbacks.complete('Continued after the failed script.', []);
  }, (submit, count, target) => count === 1 ? failedAfterCreating(submit, target) : executionResult(submit.executionId));
  assert.equal(outcome.submissions.length, 3);
  const view = outcome.submissions[1]!;
  assert.deepEqual(view.operationOrCode, { kind: 'operation', name: 'select_objects', version: '1.1.0', parameters: { Ids: createdIds, Replace: true }, expectedGeneration: 7 });
  assert.equal(outcome.record.run.outcome, 'succeeded');
  assert.ok(!outcome.events.some(event => event.type === 'input.requested'));
  assert.ok(outcome.events.some(event => event.type === 'execution.notice'));
  assert.ok(!outcome.view.executionNotices![0]!.actions.length, 'a finished run offers nothing');
  // This fixture model never made another request, so the finished result is reported as undelivered, not dropped.
  assert.equal(outcome.view.executionNotices![0]!.actionResults![0]!.modelDelivery, 'undelivered');
});

test('the user\'s read-only 查看变化 is not blocked by an explicit C# preference; the model\'s own select call still is', { timeout: 20_000 }, async () => {
  const outcome = await journey(async (callbacks, service, runId) => {
    const codeArtifactRef = await callbacks.createCode('script.cs', '// fixture');
    const failure = await callbacks.execute('script', { kind: 'code', lane: 'CSharpCode', codeArtifactRef }, []) as ExecutionResult;
    await assert.rejects(callbacks.execute('model-select', { kind: 'operation', name: 'select_objects', version: '1.1.0', parameters: { Ids: createdIds, Replace: true } }, []), denied('execution_preference_conflict'));
    assert.deepEqual(service.runView(actor, runId()).executionNotices![0]!.actions.map(a => a.label), ['查看变化']);
    service.noticeAction(actor, runId(), failure.snapshot.executionId, { action: 'view_changes', clientRequestId: id() });
    await eventually(() => service.notices.record(failure.snapshot.executionId)!.notice.actionResults!.at(-1)!.state !== 'running', 'the view action did not finish');
    assert.equal(service.notices.record(failure.snapshot.executionId)!.notice.actionResults!.at(-1)!.state, 'succeeded');
    await callbacks.complete('Continued after the failed script.', []);
  }, (submit, count, target) => count === 1 ? failedAfterCreating(submit, target) : executionResult(submit.executionId), 'csharp');
  assert.deepEqual(outcome.submissions.map(submit => submit.operationOrCode.kind === 'operation' ? submit.operationOrCode.name : submit.operationOrCode.kind), ['code', 'select_objects']);
});
