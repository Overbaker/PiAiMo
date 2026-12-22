// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { id } from '../src/store.js';

test('Pi context refresh drops withdrawn experience and does not mutate the system prompt or persist an extra user message', { timeout: 15000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'learning-context-'));
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, modelsStorePath: join(directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
  let steps = 0, allowed = true, originalSystem = '';
  runtime.registerProvider('context-test', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture', models: [{ id: 'm', name: 'm', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 2048 }],
    streamSimple: (model, context) => {
      steps++; const text = JSON.stringify(context.messages);
      if (steps === 1) { assert.match(text, /PRIVATE_EXPERIENCE/); originalSystem = getCurrentSystemPrompt(context.messages) ?? ''; allowed = false; }
      else { assert.doesNotMatch(text, /PRIVATE_EXPERIENCE/); assert.equal(getCurrentSystemPrompt(context.messages), originalSystem); }
      const content = steps === 1 ? [{ type: 'toolCall' as const, id: id(), name: 'aimo_complete', arguments: { summary: 'Done', artifactRefs: [] } }] : [{ type: 'text' as const, text: 'Done' }];
      const message = { role: 'assistant' as const, content, api: 'openai-completions' as const, provider: model.provider, model: model.id, stopReason: steps === 1 ? 'toolUse' as const : 'stop' as const, timestamp: Date.now(), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: message.stopReason, message }); return stream;
    } });
  await runtime.setRuntimeApiKey('context-test', 'fixture');
  const service = new AiMoSessionService({ dataDirectory: join(directory, 'cloud'), initialize: true, publicUrl: 'http://localhost', accounts: [{ principalId: 'u', accountName: 'u', displayName: 'U', credentialHash: credentialHash('fixture') }], pi: { modelRuntime: runtime, provider: 'context-test', model: 'm' }, taskProgress: false,
    learningFactory: () => ({ capture() {}, attach() {}, wrapStream(_r, s) { return s; }, async context() { return allowed ? 'PRIVATE_EXPERIENCE' : null; }, tools() { return []; }, async call() {}, async close() {} }) });
  try {
    const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' }, project = service.createProject(actor, 'Context'), conversation = service.createConversation(actor, project.projectId, { title: 'Text' });
    const run = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'Reply with a text-only greeting.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    const deadline = Date.now() + 10000;
    while (service.getRun(actor, run.runId).run.phase !== 'terminal' && Date.now() < deadline) await new Promise(r => setTimeout(r, 10));
    assert.equal(service.getRun(actor, run.runId).run.outcome, 'succeeded'); assert.equal(steps, 2);
    const transcript = readFileSync(service.conversationRecord(actor, conversation.conversationId).transcriptPath, 'utf8');
    assert.doesNotMatch(transcript, /PRIVATE_EXPERIENCE/);
    assert.match(transcript, /"customType":"aimo.context_reset".*"reason":"experience_revoked"/, 'withdrawal is an explicit, recorded boundary');
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});
