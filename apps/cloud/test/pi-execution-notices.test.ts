// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { AssistantMessage, Context } from '@earendil-works/pi-ai';
import { EmbeddedPi, bundleRef, loadBundle } from '../src/pi.js';
import type { PiCallbacks, PiSession } from '../src/pi.js';
import { id } from '../src/store.js';

const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const providerId = 'aimo-notice-delivery', modelId = 'capture';
function reply(content: AssistantMessage['content'], reason: 'stop' | 'toolUse' = 'stop') {
  const message: AssistantMessage = { role: 'assistant', content, stopReason: reason, api: 'openai-completions', provider: providerId, model: modelId, timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } } };
  const events = createAssistantMessageEventStream(); events.push({ type: 'start', partial: message }); events.push({ type: 'done', reason, message }); return events;
}
const readSkill = () => reply([{ type: 'toolCall', id: id(), name: 'aimo_read_skill', arguments: { name: 'aimo' } }], 'toolUse');
type Item = ReturnType<NonNullable<PiCallbacks['noticeInbox']>>[number];
/** Pi hands custom messages to the provider as user-role context; the item ids identify them. */
const notices = (context: Context) => context.messages.filter(m => m.role === 'user' && /\\"id\\":\\"(notice|user-action):/.test(JSON.stringify(m.content)));

test('a durable notice outbox is drained before every model request (prompt, tool turns, continuation, reopen) and never rewrites earlier input', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-notice-delivery-'));
  let session: PiSession | undefined;
  const inbox: Item[] = [], contexts: Context[] = [], acknowledged: string[] = [];
  const item = (customType: Item['customType'], key: string, body: Record<string, unknown>): Item => ({ id: key, customType, content: JSON.stringify({ id: key, ...body }) });
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(providerId, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: modelId, name: 'capture', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (_model, context) => {
      contexts.push(JSON.parse(JSON.stringify(context)) as Context);
      switch (contexts.length) {
        // A failure notice appears while the first tool call runs.
        case 1: inbox.push(item('aimo.execution-notice', 'notice:a:1', { kind: 'failed', shownToUser: '脚本执行失败，已在 wall.3dm 新增 3 个对象' })); return readSkill();
        // The user undoes it and later evidence changes the notice: both are new appended items.
        case 2: inbox.push(item('aimo.user-action', 'user-action:r1', { action: 'view_changes', state: 'succeeded' }), item('aimo.execution-notice', 'notice:a:2', { kind: 'failed', shownToUser: 'changed' })); return readSkill();
        // A result that finishes during the final request waits for the next request of this session.
        case 3: inbox.push(item('aimo.user-action', 'user-action:r2', { action: 'view_changes', state: 'failed' })); return reply([{ type: 'text', text: 'Done.' }]);
        default: return reply([{ type: 'text', text: 'Continued.' }]);
      }
    } });
    await runtime.setRuntimeApiKey(providerId, 'test-only');
    const bundle = loadBundle();
    const callbacks: PiCallbacks = { toolSurface: async () => ({ target: null, preference: 'auto' }), discover: async () => ({}), execute: async () => ({}), requestInput: async () => [], createCode: async () => ({ artifactId: id(), version: 1 }),
      complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {}, noticeInbox: () => inbox, noticeDelivered: ids => acknowledged.push(...ids) };
    // Something already waiting is delivered with the very first request of prompt().
    inbox.push(item('aimo.execution-notice', 'notice:z:0', { kind: 'unknown', shownToUser: '连接中断' }));
    session = await new EmbeddedPi({ provider: providerId, model: modelId, modelRuntime: runtime }).open({ transcriptPath: join(directory, 'session.jsonl'), workingDirectory: directory, bundle, callbacks });
    await session.prompt('Build it.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Build it.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    assert.equal(contexts.length, 3);
    assert.equal(notices(contexts[0]!).length, 1, 'drained before the first request');
    assert.equal(notices(contexts[1]!).length, 2, 'delivered before the next model request');
    assert.equal(contexts[1]!.messages.at(-2)!.role, 'toolResult', 'appended after the tool result, never between a call and its result');
    assert.equal(notices(contexts[1]!).at(-1), contexts[1]!.messages.at(-1));
    assert.equal(notices(contexts[2]!).length, 4);
    assert.deepEqual(acknowledged, ['notice:z:0', 'notice:a:1', 'user-action:r1', 'notice:a:2'], 'acknowledged only once durably appended');
    // Append-only: every earlier request's messages are an exact prefix of the next one.
    for (let i = 1; i < contexts.length; i++) assert.deepEqual(contexts[i]!.messages.slice(0, contexts[i - 1]!.messages.length).map(m => JSON.stringify(m)), contexts[i - 1]!.messages.map(m => JSON.stringify(m)));
    await session.continue!('Continue.');
    assert.equal(notices(contexts.at(-1)!).length, 5, 'the late result arrives with the next request; a delivered id is never appended again');
    for (let i = 1; i < contexts.length; i++) assert.deepEqual(contexts[i]!.messages.slice(0, contexts[i - 1]!.messages.length).map(m => JSON.stringify(m)), contexts[i - 1]!.messages.map(m => JSON.stringify(m)), 'continuation keeps every sent item in place');
    session.dispose(); session = undefined;
    // A reopened session knows from the transcript what it already delivered.
    const reopened = await new EmbeddedPi({ provider: providerId, model: modelId, modelRuntime: runtime }).open({ transcriptPath: join(directory, 'session.jsonl'), workingDirectory: directory, bundle, callbacks });
    session = reopened; const before = contexts.length; await reopened.continue!('Continue again.');
    assert.equal(notices(contexts.at(-1)!).length, 5); assert.equal(contexts.length, before + 1);
    // The transcript order equals what was sent: the reopened request starts with the same notices at the same places.
    assert.deepEqual(notices(contexts.at(-1)!).map(m => JSON.stringify(m.content)), notices(contexts[before - 1]!).map(m => JSON.stringify(m.content)));
    const transcript = readFileSync(join(directory, 'session.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(transcript.filter(entry => entry.type === 'custom_message' && /aimo\.(execution-notice|user-action)/.test(entry.customType)).length, 5);
  } finally { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});
