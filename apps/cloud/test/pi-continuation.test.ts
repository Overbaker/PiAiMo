// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { id } from '../src/store.js';

test('real EmbeddedPi continues a normal stop in the same transcript without another user prompt', { timeout: 15000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-continue-'));
  const provider = 'continuation-test', model = 'configured-alias', actualModel = 'actual-response-model', cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let turns = 0;
  const create = ModelRuntime.create.bind(ModelRuntime);
  t.mock.method(ModelRuntime, 'create', async (options: Parameters<typeof ModelRuntime.create>[0]) => {
    const runtime = await create(options);
    runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: model, name: model, reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 }], streamSimple: (_model, context) => {
      turns++;
      assert.match(JSON.stringify(context.messages), /Configured model for this session/);
      if (turns === 2) assert.match(JSON.stringify(context.messages), /continuation 1\/8/);
      const content: AssistantMessage['content'] = turns === 2 ? [{ type: 'toolCall', id: id(), name: 'aimo_complete', arguments: { summary: 'Delivered after continuation', artifactRefs: [] } }] : [{ type: 'text', text: turns === 1 ? 'I have analyzed the request.' : 'Finished.' }];
      assert.ok(turns <= 3);
      const stopReason = turns === 2 ? 'toolUse' : 'stop';
      const message: AssistantMessage = { role: 'assistant', content, api: 'openai-completions', provider, model: actualModel, stopReason, timestamp: Date.now() + turns, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...cost, total: 0 } } };
      const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
    } }); return runtime;
  });
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost', pi: { provider, model, apiKey: 'test-only' }, accounts: [{ principalId: 'u', accountName: 'u', displayName: 'u', credentialHash: credentialHash('test') }] });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
  const project = service.createProject(actor, 'test'), conversation = service.createConversation(actor, project.projectId, { title: 'test' });
  const run = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'Original user request', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  const deadline = Date.now() + 10000;
  while (service.getRun(actor, run.runId).run.phase !== 'terminal') { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 10)); }
  const result = service.getRun(actor, run.runId).run;
  assert.equal(result.outcome, 'succeeded', JSON.stringify(result.error)); assert.equal(turns, 3);
  assert.deepEqual(result.models, [{ provider, model: actualModel }]);
  const path = service.conversationRecord(actor, conversation.conversationId).transcriptPath;
  const entries = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(entries.filter(e => e.type === 'message' && e.message.role === 'user').length, 1);
  assert.equal(entries.filter(e => e.customType === 'aimo.run').length, 1);
  assert.equal(entries.filter(e => e.customType === 'aimo.continuation').length, 1);
  const publicMessages = service.conversation(actor, conversation.conversationId).messages;
  assert.ok(!publicMessages.some(m => /continuation 1\/8|Configured model/.test(m.text)));
});
