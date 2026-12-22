// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { actor, assistant, call, connectedDevice, executionResult, ManagedPiFactory, newTask, serviceAt, waitForAbort } from './round2.js';
import type { InputResponseRequest } from '@aimo/contracts';
import type { RunRecord } from '../../src/records.js';
import { id, now } from '../../src/store.js';

const [directory, mode] = process.argv.slice(2);
if (!directory || !mode) throw new Error('Missing crash fixture arguments');
const state: Record<string, unknown> = { pid: process.pid, mode };
const announce = (point: string) => writeFileSync(join(directory, 'barrier.json'), JSON.stringify({ ...state, point }));
const freeze = (point: string): never => { announce(point); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); throw new Error('Crash barrier unexpectedly resumed'); };
const factory = new ManagedPiFactory(async (manager, callbacks, context, signal) => {
  if (mode === 'message-before-projection') {
    manager.appendMessage(assistant([{ type: 'text', text: 'Persisted before product projection.' }])); freeze('message-before-projection');
  }
  if (mode === 'result-before-tool-result' || mode === 'execution-unresolved') {
    manager.appendMessage(assistant([{ type: 'toolCall', id: 'original-execution-tool', name: 'aimo_execute', arguments: { operationOrCode: call, inputBindings: [] } }])); callbacks.syncHistory();
    const result = await callbacks.execute('original-execution-tool', call, [], signal) as any;
    state.executionId = result.snapshot.executionId; freeze('result-before-tool-result');
  }
  if (mode === 'input-before-tool-result' || mode === 'input-waiting') {
    const questions = [{ questionId: 'purpose', kind: 'text' as const, prompt: 'Purpose?', required: true }];
    manager.appendMessage(assistant([{ type: 'toolCall', id: 'original-input-tool', name: 'aimo_request_input', arguments: { questions } }])); callbacks.syncHistory();
    const waiting = (callbacks.requestInput as (questions: typeof questions, signal: AbortSignal, toolCallId: string) => Promise<unknown>)(questions, signal, 'original-input-tool');
    const request = service.store.require<RunRecord>('run', context.runId).run.inputRequest!; state.inputRequest = request; if (mode === 'input-waiting') freeze('input-waiting'); announce('waiting-input'); await waiting;
    freeze('unexpected-input-loop-reached');
  }
  await waitForAbort(signal);
}, false);
const service = serviceAt(join(directory, 'volume'), factory, true);
const task = newTask(service); state.projectId = task.project.projectId; state.conversationId = task.conversation.conversationId;
if (mode === 'result-before-tool-result' || mode === 'execution-unresolved') {
  const device = await connectedDevice(service, task.project.projectId, (submit, respond) => {
    writeFileSync(join(directory, 'dispatch-count'), '1'); state.executionId = submit.executionId;
    if (mode === 'execution-unresolved') freeze('execution-unresolved');
    respond(executionResult(submit.executionId));
  });
  Object.assign(task.intent, { selectedTarget: { kind: 'router_local', deviceId: device.credentials.deviceId } });
}
process.on('message', message => {
  if ((message as { kind?: string }).kind !== 'answer') return;
  const request = (message as { request: InputResponseRequest }).request;
  service.answer(actor, String(state.runId), request); state.answer = request; freeze('input-before-tool-result');
});
const receipt = service.submit(actor, task.conversation.conversationId, task.intent); state.runId = receipt.runId; state.intent = task.intent;
if (mode === 'accept-before-prompt') freeze('accept-before-prompt');
