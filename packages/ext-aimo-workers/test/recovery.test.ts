// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { WorkerStops, WorkerResults } from '../src/index.js';
import { fixture, context } from './support.js';
for (const action of ['resume', 'retry_fresh'] as const) test(`bounded ${action} uses attempt 2 and records all child usage`, async () => {
  let choices = 0;
  const f = await fixture({ services: { stopDecision: async () => { choices++; return action; } }, response: [async () => { throw new Error('provider failure'); }, fauxAssistantMessage('reconciled')] });
  try {
    await f.delegate(); f.harness.resume(); await f.conversation.waitForIdle(context);
    const worker = (await f.storage.scanTasks({ kind: 'aimo.worker' }, 100, undefined, context)).items[0]!;
    const children = await f.storage.scanConversations({ ownerTaskId: worker.id }, 100, undefined, context);
    assert.equal(children.items.length, action === 'resume' ? 1 : 2); assert.equal(choices, 1);
    const submissions = await f.storage.scanSubmissions({}, 100, undefined, context);
    assert.equal(submissions.items.length, 2); assert.ok(submissions.items.some(record => record.requestId?.endsWith(':2')));
    assert.equal(worker.state.status === 'terminal' && worker.state.outcome.status, 'completed');
    assert.equal((await f.harness.snapshot(WorkerStops, f.conversation.id, context))!.decisions[String(worker.id)]!.automaticAttempts, 1);
    const result = (await f.harness.snapshot(WorkerResults, f.conversation.id, context))!.tasks[String(worker.id)]!;
    assert.equal(result.state, 'completed'); assert.ok(Object.keys(result.usage.models as object).length);
    // The parent receives the worker's final answer, not its serialized transcript.
    assert.equal(result.text, 'reconciled');
  } finally { await f.harness.close(context); }
});
test('a second stop reports to the parent without a new child or submission', async () => {
  let choices = 0;
  const f = await fixture({ services: { stopDecision: async () => { choices++; return 'retry_fresh'; } }, response: Array.from({ length: 4 }, () => async () => { throw new Error('provider failed'); }) });
  try {
    await f.delegate(); f.harness.resume(); await f.conversation.waitForIdle(context);
    assert.equal(choices, 1);
    const worker = (await f.storage.scanTasks({ kind: 'aimo.worker' }, 100, undefined, context)).items[0]!;
    assert.equal((await f.storage.scanConversations({ ownerTaskId: worker.id }, 100, undefined, context)).items.length, 2);
    assert.equal((await f.storage.scanSubmissions({}, 100, undefined, context)).items.length, 2);
    assert.equal(worker.state.status === 'terminal' && worker.state.outcome.status, 'failed');
  } finally { await f.harness.close(context); }
});

import { defineTool } from '@earendil-works/pi-durable';
import { guardWorkerHost } from '@aimo/durable-host';
import { Type } from '@aimo/host-api';
import { fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { IdentityDoc } from '../src/index.js';
test('automatic recovery denies new host effects through the L0 admission port', async () => {
  let guard: ReturnType<typeof guardWorkerHost>, prepares = 0, refused = 0;
  const tool = defineTool({ name: 'aimo_execute', parameters: Type.Object({}), replay: 'unsafe', async execute(_args, api, ctx) {
    const identity = await api.snapshot(IdentityDoc, api.conversationId, ctx);
    const result = await guard.admission.prepare({ ...identity!, durableConversationId: String(api.conversationId) } as never, { taskId: String(api.taskId), callId: api.callId }, { targetRef: 'A', call: { kind: 'operation', name: 'read', version: '1' } });
    if (!result.ok) refused++;
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  } });
  const f = await fixture({ tools: [tool], services: { stopDecision: async () => 'resume' }, response: [async () => { throw new Error('transport failure'); },
    fauxAssistantMessage(fauxToolCall('aimo_execute', {}), { stopReason: 'toolUse' }), fauxAssistantMessage('reconciled')] });
  guard = guardWorkerHost({ ...f.host, admission: { prepare: async () => { prepares++; throw new Error('must not enter host prepare'); }, admit: async () => { throw new Error('must not enter host admit'); } } }, {
    harness: f.harness, models: { roles: {}, health: {} } as never, runKey: () => 'run-1', authorize: () => true });
  try { await f.delegate(); f.harness.resume(); await f.conversation.waitForIdle(context); assert.equal(prepares, 0); assert.equal(refused, 1); }
  finally { await f.harness.close(context); }
});
