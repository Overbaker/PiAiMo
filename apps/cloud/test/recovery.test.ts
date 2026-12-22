// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import type { ExecutionResult, InputResponseRequest, RunIntent } from '@aimo/contracts';
import type { ConversationRecord, RunRecord } from '../src/records.js';
import { CloudError, id } from '../src/store.js';
import { actor, call, connectedDevice, eventually, executionResult, ManagedPiFactory, newTask, serviceAt, waitForAbort } from './support/round2.js';

const matchError = (code: string) => (error: unknown): boolean => error instanceof CloudError && error.error.code === code;
interface Barrier { pid: number; point: string; projectId: string; conversationId: string; runId: string; intent: RunIntent; executionId?: string; inputRequest?: { inputRequestId: string; inputRevision: number }; answer?: InputResponseRequest; }
async function crashed(mode: string) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-sigkill-recovery-'));
  const child = fork(fileURLToPath(new URL('./support/crash-worker.ts', import.meta.url)), [directory, mode], { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let stderr = ''; child.stderr?.on('data', bytes => { if (stderr.length < 32000) stderr += bytes.toString(); }); child.stdout?.resume();
  let exited = false; child.once('exit', () => { exited = true; });
  const barrier = (): Barrier | undefined => { try { return JSON.parse(readFileSync(join(directory, 'barrier.json'), 'utf8')); } catch { return undefined; } };
  try {
    const initial = mode === 'input-before-tool-result' ? 'waiting-input' : mode;
    await eventually(() => barrier()?.point === initial || exited, 'Crash child did not reach ' + initial, 15000);
    if (exited) throw new Error('Child exited before barrier: ' + stderr);
    let answer: InputResponseRequest | undefined;
    if (mode === 'input-before-tool-result') {
      const state = barrier()!; answer = { clientRequestId: id(), inputRequestId: state.inputRequest!.inputRequestId, inputRevision: state.inputRequest!.inputRevision, answers: [{ questionId: 'purpose', kind: 'text', text: 'Museum entrance' }] };
      child.send({ kind: 'answer', request: answer }); await eventually(() => barrier()?.point === mode || exited, 'Child did not commit answer before crash', 5000);
      if (exited) throw new Error('Child exited before answer barrier: ' + stderr);
    }
    const state = barrier()!; assert.equal(state.pid, child.pid);
    const stopped = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
    assert.equal(child.kill('SIGKILL'), true); const exit = await stopped; assert.equal(exit.signal, 'SIGKILL'); assert.equal(exit.code, null);
    return { directory, volume: join(directory, 'volume'), state, answer, close: () => rmSync(directory, { recursive: true, force: true }) };
  } catch (error) { if (!exited) child.kill('SIGKILL'); await new Promise(resolve => { if (exited) resolve(undefined); else child.once('exit', resolve); }); rmSync(directory, { recursive: true, force: true }); throw error; }
}
const toolMessages = (path: string, toolCallId: string) => SessionManager.open(path).getEntries().filter(entry => entry.type === 'message' && entry.message.role === 'toolResult' && entry.message.toolCallId === toolCallId);

test('first stale board is rejected and accepted input/prompt remain frozen after caller and board changes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-input-freeze-')); const factory = new ManagedPiFactory(async (_manager, _callbacks, _context, signal) => waitForAbort(signal)); const service = serviceAt(directory, factory, true);
  try {
    const task = newTask(service);
    assert.throws(() => service.submit(actor, task.conversation.conversationId, { ...task.intent, expectedBoardRevision: 9 }), matchError('board_revision_conflict'));
    assert.equal(service.store.all('run').length, 0); assert.equal(service.store.all('request').length, 0); assert.equal(factory.opens, 0);
    const original = structuredClone(task.intent); const receipt = service.submit(actor, task.conversation.conversationId, task.intent);
    task.intent.intent = 'Mutated after acceptance'; task.intent.expectedBoardRevision = 999;
    service.patchBoard(actor, task.project.defaultBoardId, { expectedRevision: 0, operations: [{ kind: 'rename', name: 'New board version' }] });
    await eventually(() => factory.prompts.length === 1, 'Accepted model turn did not start');
    assert.equal(factory.prompts[0], original.intent);
    // A missing approval mode is frozen as ask (aimo-run-latency-economy D12).
    const frozen = { ...original, approvalMode: 'ask' };
    assert.deepEqual(service.getRun(actor, receipt.runId).run.frozenInput, frozen); assert.deepEqual(factory.contexts[0]!.frozenInput, frozen);
    assert.equal(service.submit(actor, task.conversation.conversationId, original).runId, receipt.runId);
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('SIGKILL after durable acceptance before prompt does not auto-run and explicit resume delivers original intent once', { timeout: 25000 }, async () => {
  const f = await crashed('accept-before-prompt'); const factory = new ManagedPiFactory(); const service = serviceAt(f.volume, factory);
  try {
    const snapshot = service.conversation(actor, f.state.conversationId); assert.equal(snapshot.currentRun!.phase, 'interrupted'); assert.equal(snapshot.messages.length, 0); assert.equal(factory.opens, 0);
    assert.equal(service.submit(actor, f.state.conversationId, f.state.intent).runId, f.state.runId); assert.equal(factory.opens, 0);
    const request = { resumeRequestId: id(), expectedRunRevision: snapshot.currentRun!.revision };
    service.resume(actor, f.state.runId, request); await eventually(() => service.getRun(actor, f.state.runId).run.phase === 'terminal', 'Resumed task did not finish');
    assert.equal(service.getRun(actor, f.state.runId).run.outcome, 'succeeded'); assert.equal(factory.prompts.length, 1); assert.equal(factory.prompts[0], f.state.intent.intent);
    const projected = service.conversation(actor, f.state.conversationId); assert.equal(projected.messages.filter(m => m.role === 'user' && m.text === f.state.intent.intent).length, 1);
    service.resume(actor, f.state.runId, request); assert.equal(factory.prompts.length, 1);
  } finally { await service.close(); f.close(); }
});

test('SIGKILL after real Pi JSONL write before SQLite projection replays one stable message without prompting', { timeout: 25000 }, async () => {
  const f = await crashed('message-before-projection'); const factory = new ManagedPiFactory(); const service = serviceAt(f.volume, factory);
  try {
    const before = service.store.all('message_projection').length;
    const first = service.conversation(actor, f.state.conversationId); const cursor = first.eventCursor;
    assert.equal(first.messages.filter(m => m.text === 'Persisted before product projection.').length, 1); assert.equal(first.messages.filter(m => m.text === f.state.intent.intent).length, 1);
    assert.equal(service.store.all('message_projection').length, before + 1); assert.equal(factory.opens, 0);
    const second = service.conversation(actor, f.state.conversationId); assert.deepEqual(second.messages, first.messages); assert.equal(second.eventCursor, cursor); assert.equal(factory.opens, 0);
  } finally { await service.close(); f.close(); }
});

test('SIGKILL after completed execution ledger but before Pi toolResult restores the paired result and never redispatches', { timeout: 25000 }, async () => {
  const f = await crashed('result-before-tool-result'); const factory = new ManagedPiFactory(async (manager, callbacks) => {
    const completed = manager.getEntries().filter(entry => entry.type === 'message' && entry.message.role === 'toolResult' && entry.message.toolCallId === 'original-execution-tool');
    assert.equal(completed.length, 1, 'Durable execution must complete its original Pi tool call before continuing the model');
    const cached = await callbacks.execute('original-execution-tool', call, []) as ExecutionResult;
    assert.equal(cached.snapshot.executionId, f.state.executionId); await callbacks.complete('Reused the completed original execution.', cached.snapshot.artifactRefs);
  }); const service = serviceAt(f.volume, factory);
  try {
    const record = service.getRun(actor, f.state.runId); assert.equal(record.run.executionSummaries[0]!.outcome, 'succeeded'); assert.equal(factory.opens, 0);
    const transcript = service.store.require<ConversationRecord>('conversation', f.state.conversationId).transcriptPath; assert.equal(toolMessages(transcript, 'original-execution-tool').length, 0);
    service.conversation(actor, f.state.conversationId); assert.equal(factory.opens, 0);
    service.resume(actor, f.state.runId, { resumeRequestId: id(), expectedRunRevision: record.run.revision }); await eventually(() => service.getRun(actor, f.state.runId).run.phase === 'terminal', 'Recovered execution task did not settle');
    assert.equal(service.getRun(actor, f.state.runId).run.outcome, 'succeeded', JSON.stringify(service.getRun(actor, f.state.runId).run.error));
    assert.equal(toolMessages(transcript, 'original-execution-tool').length, 1); assert.equal(factory.recovered.length, 1); assert.equal(service.store.all('execution').length, 1); assert.equal(readFileSync(join(f.directory, 'dispatch-count'), 'utf8'), '1');
    service.conversation(actor, f.state.conversationId); assert.equal(toolMessages(transcript, 'original-execution-tool').length, 1);
  } finally { await service.close(); f.close(); }
});

test('SIGKILL with unknown execution rejects explicit resume and never starts a model', { timeout: 25000 }, async () => {
  const f = await crashed('execution-unresolved'); const factory = new ManagedPiFactory(); const service = serviceAt(f.volume, factory);
  try {
    const snapshot = service.conversation(actor, f.state.conversationId); assert.equal(snapshot.currentRun!.phase, 'recovery_required');
    assert.throws(() => service.resume(actor, f.state.runId, { resumeRequestId: id(), expectedRunRevision: snapshot.currentRun!.revision }), matchError('execution_unresolved'));
    assert.equal(factory.opens, 0); assert.equal(service.store.all('execution').length, 1); assert.equal(readFileSync(join(f.directory, 'dispatch-count'), 'utf8'), '1');
  } finally { await service.close(); f.close(); }
});

test('SIGKILL after answer commit retains answer text and recovers the original input tool call in the same run', { timeout: 25000 }, async () => {
  const f = await crashed('input-before-tool-result'); const factory = new ManagedPiFactory(async (manager, callbacks) => {
    const messages = manager.getEntries().filter(entry => entry.type === 'message' && entry.message.role === 'toolResult' && entry.message.toolCallId === 'original-input-tool');
    assert.equal(messages.length, 1, 'Accepted answer must survive before Pi persistence');
    assert.match(JSON.stringify(messages[0]), /Museum entrance/); await callbacks.complete('Used the durable accepted answer.', []);
  }); const service = serviceAt(f.volume, factory);
  try {
    const snapshot = service.conversation(actor, f.state.conversationId); assert.equal(snapshot.currentRun!.phase, 'interrupted'); assert.equal(snapshot.currentRun!.inputRequest!.status, 'answered');
    assert.equal(service.store.all('input_answer').length, 1, 'Input acceptance needs a durable body, not only its hash');
    assert.equal(service.answer(actor, f.state.runId, f.answer!).runId, f.state.runId); assert.equal(factory.opens, 0);
    assert.throws(() => service.answer(actor, f.state.runId, { ...f.answer!, answers: [{ questionId: 'purpose', kind: 'text', text: 'Conflicting reply' }] }), matchError('request_conflict'));
    service.resume(actor, f.state.runId, { resumeRequestId: id(), expectedRunRevision: snapshot.currentRun!.revision }); await eventually(() => service.getRun(actor, f.state.runId).run.phase === 'terminal', 'Answered task did not settle');
    assert.equal(service.getRun(actor, f.state.runId).run.outcome, 'succeeded'); assert.equal(factory.recovered.length, 1);
  } finally { await service.close(); f.close(); }
});

test('waiting input survives SIGKILL and refresh; stale/conflicting answers reject and one answer resumes the same run', { timeout: 25000 }, async () => {
  const f = await crashed('input-waiting'); const factory = new ManagedPiFactory(async (manager, callbacks) => {
    assert.equal(manager.getEntries().filter(entry => entry.type === 'message' && entry.message.role === 'toolResult' && entry.message.toolCallId === 'original-input-tool').length, 1);
    await callbacks.complete('Continued the original question.', []);
  }); const service = serviceAt(f.volume, factory);
  try {
    const snapshot = service.conversation(actor, f.state.conversationId); assert.equal(snapshot.currentRun!.inputRequest!.status, 'open'); assert.equal(factory.opens, 0);
    assert.equal(service.conversation(actor, f.state.conversationId).currentRun!.inputRequest!.inputRequestId, f.state.inputRequest!.inputRequestId); assert.equal(factory.opens, 0); assert.equal(service.store.all('execution').length, 0);
    const answer: InputResponseRequest = { clientRequestId: id(), inputRequestId: f.state.inputRequest!.inputRequestId, inputRevision: 0, answers: [{ questionId: 'purpose', kind: 'text', text: 'Museum' }] };
    assert.throws(() => service.answer(actor, f.state.runId, { ...answer, inputRevision: 99 }), matchError('input_stale'));
    const record = service.getRun(actor, f.state.runId); record.run.inputRequest!.expiresAt = new Date(0).toISOString(); service.store.put('run', f.state.runId, record);
    assert.throws(() => service.answer(actor, f.state.runId, answer), matchError('input_stale'));
    delete record.run.inputRequest!.expiresAt; service.store.put('run', f.state.runId, record);
    assert.equal(service.answer(actor, f.state.runId, answer).runId, f.state.runId);
    assert.equal(service.answer(actor, f.state.runId, answer).runId, f.state.runId);
    assert.throws(() => service.answer(actor, f.state.runId, { ...answer, answers: [{ questionId: 'purpose', kind: 'text', text: 'Different' }] }), matchError('request_conflict'));
    await eventually(() => service.getRun(actor, f.state.runId).run.phase === 'terminal', 'Resumed input task did not finish');
    assert.equal(service.getRun(actor, f.state.runId).run.outcome, 'succeeded'); assert.equal(factory.opens, 1); assert.equal(service.store.all('run').length, 1); assert.equal(service.store.all('execution').length, 0);
  } finally { await service.close(); f.close(); }
});

test('abandoned task preserves late real-transport execution result without restarting Pi; unauthorized/active close reject', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-abandoned-late-')); const factory = new ManagedPiFactory(async (_manager, callbacks, _context, signal) => { await callbacks.execute('late-result-tool', call, [], signal); }); const service = serviceAt(directory, factory, true);
  const task = newTask(service); let pending: { executionId: string; reply: (result: ExecutionResult) => void } | undefined;
  const device = await connectedDevice(service, task.project.projectId, (submit, reply) => { pending = { executionId: submit.executionId, reply }; });
  try {
    const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, selectedTarget: { kind: 'router_local', deviceId: device.credentials.deviceId } });
    await eventually(() => !!pending, 'Execution was not submitted');
    let record = service.getRun(actor, receipt.runId);
    assert.throws(() => service.closeTracking(actor, receipt.runId, { clientRequestId: id(), expectedRunRevision: record.run.revision, acknowledgeUnresolved: true, reason: 'Still running' }), matchError('close_tracking_conflict'));
    pending!.reply({ sourceEvidence: 'unresolved', report: null, snapshot: { executionId: pending!.executionId, revision: 1, dispatchState: 'dispatch_intent', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] } });
    await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'recovery_required', 'Unknown result did not stop the model');
    record = service.getRun(actor, receipt.runId); const close = { clientRequestId: id(), expectedRunRevision: record.run.revision, acknowledgeUnresolved: true as const, reason: 'Close product tracking with unknown host result' };
    assert.throws(() => service.closeTracking({ ...actor, principalId: 'other' } as typeof actor, receipt.runId, close), matchError('project_forbidden'));
    assert.equal(service.closeTracking(actor, receipt.runId, close).outcome, 'abandoned'); assert.equal(service.closeTracking(actor, receipt.runId, close).outcome, 'abandoned');
    assert.equal(service.getExecutionResult(actor, pending!.executionId).snapshot.outcome, 'unknown');
    const prompts = factory.prompts.length; pending!.reply(executionResult(pending!.executionId));
    await eventually(() => service.getExecutionResult(actor, pending!.executionId).snapshot.outcome === 'succeeded', 'Late result was not recorded');
    assert.equal(service.getRun(actor, receipt.runId).run.outcome, 'abandoned'); assert.equal(factory.prompts.length, prompts); assert.equal(service.store.all('execution').length, 1); assert.deepEqual(device.errors, []);
  } finally { await device.close(); rmSync(directory, { recursive: true, force: true }); }
});
