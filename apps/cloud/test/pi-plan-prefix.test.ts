// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { collapseSystemMessages } from '@earendil-works/pi-ai/utils/transcript';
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


/** Plan snapshots appear as user-role context carrying their fixed prefix. */
const plans = (context: Context) => context.messages.filter(m => m.role === 'user' && JSON.stringify(m.content).includes('Current persisted task state for this run'));

test('a plan snapshot changed inside the tool loop reaches the next request and never rewrites earlier input', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-plan-prefix-'));
  let session: PiSession | undefined;
  const contexts: Context[] = [];
  let plan = 0;
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(providerId, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: modelId, name: 'capture', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (_model, context) => {
      contexts.push(JSON.parse(JSON.stringify(collapseSystemMessages(context))) as Context);
      plan++;
      return contexts.length < 4 ? readSkill() : reply([{ type: 'text', text: 'Done.' }]);
    } });
    await runtime.setRuntimeApiKey(providerId, 'test-only');
    const bundle = loadBundle();
    const callbacks: PiCallbacks = { toolSurface: async () => ({ target: null, preference: 'auto' }), discover: async () => ({}), execute: async () => ({}), requestInput: async () => [], createCode: async () => ({ artifactId: id(), version: 1 }),
      complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {}, todoState: () => ({ revision: plan }) };
    session = await new EmbeddedPi({ provider: providerId, model: modelId, modelRuntime: runtime }).open({ transcriptPath: join(directory, 'session.jsonl'), workingDirectory: directory, bundle, callbacks });
    await session.prompt('Build it.', { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Build it.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    assert.equal(contexts.length, 4);
    for (let i = 1; i < contexts.length; i++) {
      assert.deepEqual(contexts[i]!.messages.slice(0, contexts[i - 1]!.messages.length).map(m => JSON.stringify(m)), contexts[i - 1]!.messages.map(m => JSON.stringify(m)), `request ${i} rewrote earlier input`);
      assert.ok(plans(contexts[i]!).length > plans(contexts[i - 1]!).length, `request ${i} carries the plan changed during the previous tool round`);
    }
  } finally { session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
});
