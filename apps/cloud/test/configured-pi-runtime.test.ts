// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentTools, getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage, type Context } from '@earendil-works/pi-ai';
import { credentialHash } from '../src/auth.js';
import { EmbeddedPi, loadBundle } from '../src/pi.js';
import { AiMoSessionService } from '../src/sessions.js';
import { digest, id } from '../src/store.js';

const providerId = 'aimo-configured-runtime-acceptance';
const modelId = 'scripted-reasoning-provider';
// D6: the execution tools are registered once, with fixed schemas, for the whole session.
const allowedTools = ['aimo_annotate', 'aimo_complete', 'aimo_confirm_anchor', 'aimo_create_code', 'aimo_create_program', 'aimo_create_visual', 'aimo_decide', 'aimo_declare_delivery', 'aimo_discover', 'aimo_execute', 'aimo_inspect_target', 'aimo_read_artifact', 'aimo_read_history', 'aimo_read_skill', 'aimo_reconcile', 'aimo_request_input', 'aimo_run_code', 'aimo_visual_review', 'aimo_working_set'];
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const markers = { first: 'FIRST_PRIVATE_RUNTIME_RESOURCE', second: 'SECOND_PRIVATE_RUNTIME_RESOURCE' };

function reply(content: AssistantMessage['content'], stopReason: 'stop' | 'toolUse' = 'stop') {
  const message: AssistantMessage = { role: 'assistant', content, api: 'openai-completions', provider: providerId, model: modelId, stopReason, timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  stream.push({ type: 'start', partial: message });
  stream.push({ type: 'done', reason: stopReason, message });
  return stream;
}

function publication(root: string, marker: string) {
  const bundle = loadBundle();
  const { contentHash: _old, ...base } = bundle.manifest;
  const relativePath = base.skills[0]!.relativePath;
  const content = `Registered session resource: ${marker}`;
  mkdirSync(join(root, 'aimo-cloud'), { recursive: true });
  writeFileSync(join(root, relativePath), content);
  const path = join(root, 'manifest.json');
  writeFileSync(path, JSON.stringify({ ...base, contentHash: digest({ ...base, contents: { [relativePath]: content } }) }));
  return path;
}

// Only provider replies are scripted: the configured ModelRuntime, EmbeddedPi,
// AgentSession/tool loop, resource loader, JSONL, Cloud service and SQLite are real.
test('H2/H3 configured Pi runtime forwards high thinking and keeps two sessions resources separate', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-configured-runtime-'));
  const contexts: Record<keyof typeof markers, Context[]> = { first: [], second: [] };
  const reasoning: unknown[] = [];
  try {
    const runtime = await ModelRuntime.create({ authPath: join(directory, 'fixture-auth.json'), modelsPath: null, modelsStorePath: join(directory, 'fixture-models.json'), allowModelNetwork: false, refreshOnCreate: false });
    runtime.registerProvider(providerId, {
      api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
      models: [{ id: modelId, name: 'Configured runtime fixture', reasoning: true, input: ['text'], cost: zeroCost, contextWindow: 32768, maxTokens: 1024 }],
      streamSimple: (_model, context, options) => {
        const encoded = JSON.stringify(context);
        const scope = encoded.includes('FIRST_TASK_INTENT') ? 'first' : 'second';
        const other = scope === 'first' ? 'second' : 'first';
        assert.match(encoded, scope === 'first' ? /FIRST_TASK_INTENT/ : /SECOND_TASK_INTENT/);
        assert.doesNotMatch(encoded, scope === 'first' ? /SECOND_TASK_INTENT/ : /FIRST_TASK_INTENT/);
        assert.ok(!encoded.includes(markers[other]), 'a shared model runtime must not share session skills or tool results');
        assert.doesNotMatch(getCurrentSystemPrompt(context.messages) ?? '', /UNREGISTERED_WORKSPACE_CONTEXT/);
        assert.deepEqual(getCurrentTools(context.messages)?.map(tool => tool.name).sort(), allowedTools);
        contexts[scope].push(JSON.parse(encoded) as Context);
        reasoning.push(options?.reasoning);
        const call = (name: string, args: Record<string, unknown>) => reply([{ type: 'toolCall', id: id(), name, arguments: args }], 'toolUse');
        switch (contexts[scope].length) {
          case 1: return call('aimo_read_skill', { name: 'aimo-cloud' });
          case 2:
            assert.ok(encoded.includes(markers[scope]), 'the tool must read this session immutable bundle');
            return call('aimo_discover', {});
          case 3: return call('aimo_complete', { summary: `${scope} task verified through its own tools.`, artifactRefs: [] });
          case 4: return reply([{ type: 'text', text: `${scope} configured runtime completed.` }]);
          default: throw new Error('Unexpected extra model turn');
        }
      },
    });
    await runtime.setRuntimeApiKey(providerId, 'test-only-runtime-auth');
    assert.equal(runtime.hasConfiguredAuth(providerId), true);

    for (const scope of ['first', 'second'] as const) {
      const dataDirectory = join(directory, scope);
      const skillManifest = publication(join(directory, `${scope}-release`), markers[scope]);
      const service = new AiMoSessionService({
        dataDirectory, initialize: true, publicUrl: 'http://127.0.0.1:3000', skillManifest,
        accounts: [{ principalId: 'runtime-user', accountName: 'runtime-user', displayName: 'Runtime test', credentialHash: credentialHash('test-only') }],
        pi: { provider: providerId, model: modelId, modelRuntime: runtime, thinkingLevel: 'high' },
      });
      try {
        assert.ok(service.pi instanceof EmbeddedPi, 'use the production factory without an injected Pi session mock');
        writeFileSync(join(dataDirectory, 'AGENTS.md'), 'UNREGISTERED_WORKSPACE_CONTEXT');
        const login = service.auth.login('runtime-user', 'test-only');
        const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
        const project = service.createProject(actor, `${scope} runtime project`);
        const conversation = service.createConversation(actor, project.projectId, { title: `${scope} runtime session` });
        const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: scope === 'first' ? 'FIRST_TASK_INTENT' : 'SECOND_TASK_INTENT', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
        const deadline = Date.now() + 5_000;
        while (service.getRun(actor, receipt.runId).run.phase !== 'terminal') {
          assert.ok(Date.now() < deadline, 'Configured runtime task did not reach its bounded terminal');
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        const run = service.getRun(actor, receipt.runId).run;
        assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error));
        assert.equal(contexts[scope].length, 4);
        const transcript = readFileSync(join(dataDirectory, 'transcripts', conversation.conversationId + '.jsonl'), 'utf8');
        const entries = transcript.trim().split('\n').map(line => JSON.parse(line));
        assert.equal(entries.filter(entry => entry.type === 'thinking_level_change').at(-1)?.thinkingLevel, 'high');
        assert.ok(transcript.includes(markers[scope]));
        assert.ok(!transcript.includes(markers[scope === 'first' ? 'second' : 'first']));
        assert.equal(service.store.all('execution').length, 0);
      } finally { await service.close(); }
      assert.ok(runtime.getModel(providerId, modelId), 'disposing a session must leave its caller-owned runtime usable');
    }
    assert.equal(reasoning.length, 8);
    assert.deepEqual(reasoning, Array(8).fill('high'), 'configured thinking reaches every real provider request');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
