// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { InputQuestion, InputResponseRequest } from '@aimo/contracts';
import type { RunRecord } from '../src/records.js';
import { projectTranscript } from '../src/pi.js';
import { id } from '../src/store.js';
import { actor, assistant, eventually, ManagedPiFactory, newTask, serviceAt, waitForAbort } from './support/round2.js';

const questions: InputQuestion[] = [{ questionId: 'restore-connection', kind: 'text', prompt: '请重新授权后回复“已连接”。', required: true }];

/**
 * A release restart stopped the service while a question was pending. The waiter was rejected with
 * a plain Error, which reached the model as `tool_failed` ("inspect service diagnostics"), the turn
 * aborted into a blank assistant bubble, and the user's question was simply gone — they cancelled
 * the run and retyped "继续" (2026-09-14 [69]-[72], run 235cc20a).
 */
async function stoppedWhileAsking() {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-shutdown-input-'));
  const failures: unknown[] = [];
  const factory = new ManagedPiFactory(async (manager, callbacks, _context, signal) => {
    // Record the pending call exactly as a real turn would, so recovery has a call to bind the
    // answer to after the restart.
    manager.appendMessage(assistant([{ type: 'toolCall', id: 'asking-tool', name: 'aimo_request_input', arguments: { questions } }]));
    callbacks.syncHistory();
    try { await (callbacks.requestInput as (q: InputQuestion[], s: AbortSignal, t: string) => Promise<unknown>)(questions, signal, 'asking-tool'); }
    catch (error) { failures.push(error); }
    await waitForAbort(signal);
  });
  const service = serviceAt(directory, factory, true);
  const task = newTask(service);
  const receipt = service.submit(actor, task.conversation.conversationId, task.intent);
  await eventually(() => service.getRun(actor, receipt.runId).run.inputRequest?.status === 'open', 'Run never reached the question');
  const asked = service.getRun(actor, receipt.runId).run.inputRequest!;
  // A graceful stop, which is what a deploy does. SIGKILL never runs close().
  await service.close();
  return { directory, runId: receipt.runId, conversationId: task.conversation.conversationId, asked, failures, close: () => rmSync(directory, { recursive: true, force: true }) };
}

test('D4 a graceful stop leaves the question open and never reports a tool failure', { timeout: 25000 }, async () => {
  const stopped = await stoppedWhileAsking();
  try {
    assert.equal(stopped.failures.length, 1, 'the pending wait must settle rather than hang the stop');
    const failure = stopped.failures[0] as { error?: { code?: string; retryPolicy?: string }; message?: string };
    assert.equal(failure.error?.code, 'service_stopping', 'a stop is a published condition, not an unattributable tool failure');
    assert.equal(failure.error?.retryPolicy, 'retry_same_request');
    assert.ok(!/Cloud stopping/.test(String(failure.message)), 'the plain Error that became tool_failed is gone');

    const reopened = serviceAt(stopped.directory, new ManagedPiFactory());
    try {
      const run = reopened.getRun(actor, stopped.runId);
      assert.equal(run.run.inputRequest?.status, 'open', 'the question is still answerable');
      assert.equal(run.run.inputRequest?.inputRequestId, stopped.asked.inputRequestId, 'the same request identity, so an answer still binds');
      assert.equal(run.run.cancelSummary.requested, false, 'a stop is not a cancellation');
      assert.equal(run.run.phase, 'interrupted');
      // Stamping an error here made the stop permanent: the run resolved as `failed`, so the
      // question the stop preserved could never be answered to a successful end.
      assert.equal(run.run.error, undefined, 'a stop is not a task outcome');
    } finally { await reopened.close(); }
  } finally { stopped.close(); }
});

test('D4 restart re-announces the open question on the conversation stream', { timeout: 25000 }, async () => {
  const stopped = await stoppedWhileAsking();
  try {
    const reopened = serviceAt(stopped.directory, new ManagedPiFactory());
    try {
      const snapshot = reopened.conversation(actor, stopped.conversationId);
      assert.equal(snapshot.currentRun!.inputRequest!.inputRequestId, stopped.asked.inputRequestId);
      const announced = reopened.store.replay(stopped.conversationId, 0).filter(event => event.type === 'input.requested');
      assert.ok(announced.length >= 1, 'the workbench must be told the question is waiting again');
      assert.equal((announced.at(-1)!.payload as { inputRequestId: string }).inputRequestId, stopped.asked.inputRequestId);
    } finally { await reopened.close(); }
  } finally { stopped.close(); }
});

test('D4 the preserved question can still be answered and the same run continues', { timeout: 25000 }, async () => {
  const stopped = await stoppedWhileAsking();
  try {
    const factory = new ManagedPiFactory(async (_manager, callbacks) => { await callbacks.complete('Continued after the restart.', []); });
    const reopened = serviceAt(stopped.directory, factory);
    try {
      const answer: InputResponseRequest = { clientRequestId: id(), inputRequestId: stopped.asked.inputRequestId, inputRevision: 0, answers: [{ questionId: 'restore-connection', kind: 'text', text: '已连接' }] };
      assert.equal(reopened.answer(actor, stopped.runId, answer).runId, stopped.runId, 'no replacement run');
      await eventually(() => reopened.getRun(actor, stopped.runId).run.phase === 'terminal', 'Answered task did not settle');
      const settled = reopened.getRun(actor, stopped.runId).run;
      assert.equal(settled.outcome, 'succeeded', 'run error: ' + JSON.stringify(settled.error));
      assert.equal(reopened.store.all<RunRecord>('run').length, 1);
    } finally { await reopened.close(); }
  } finally { stopped.close(); }
});

test('D4 an aborted turn that produced nothing is not shown as a message', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-abort-projection-'));
  try {
    const path = join(directory, 'transcript.jsonl');
    const entries = [
      { type: 'session', id: id(), version: 3, timestamp: new Date().toISOString(), cwd: directory },
      { type: 'custom', id: id(), customType: 'aimo.run', data: { runId: 'run-one' } },
      { type: 'message', id: id(), timestamp: new Date().toISOString(), message: { role: 'user', content: '在rhino中建模' } },
      // The exact shape persisted at [72]: empty text, stopReason aborted, zero usage.
      { type: 'message', id: id(), timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: '' }], stopReason: 'aborted' } },
    ];
    writeFileSync(path, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
    const messages = projectTranscript(path);
    assert.deepEqual(messages.map(message => message.role), ['user'], 'no blank assistant bubble');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('D4 an aborted turn that did say something, or did call a tool, is still shown', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-abort-partial-'));
  try {
    const path = join(directory, 'transcript.jsonl');
    const entries = [
      { type: 'session', id: id(), version: 3, timestamp: new Date().toISOString(), cwd: directory },
      { type: 'custom', id: id(), customType: 'aimo.run', data: { runId: 'run-one' } },
      { type: 'message', id: id(), timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: '连接已恢复，正在检查文档' }], stopReason: 'aborted' } },
      { type: 'message', id: id(), timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call-one', name: 'aimo_discover', arguments: {} }], stopReason: 'aborted' } },
    ];
    writeFileSync(path, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
    const messages = projectTranscript(path);
    const assistant = messages.filter(message => message.role === 'assistant');
    assert.equal(assistant.length, 2, 'partial output and an attempted tool call are real evidence');
    assert.equal(assistant[0]!.incomplete, true);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
