// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentTools, getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage, type Context, type SimpleStreamOptions } from '@earendil-works/pi-ai';
import { credentialHash } from '../src/auth.js';
import { CloudHttp } from '../src/http.js';
import { loadBundle } from '../src/pi.js';
import { AiMoSessionService } from '../src/sessions.js';
import { digest, id } from '../src/store.js';

// Only the provider's token stream is scripted. The production EmbeddedPi,
// AgentSession/tool loop, JSONL, product service, HTTP and SQLite are real.
const providerId = 'aimo-sdk-acceptance';
const modelId = 'scripted-provider';
// D6: the execution tools are registered once, with fixed schemas, for the whole session.
const allowedTools = ['aimo_annotate', 'aimo_complete', 'aimo_confirm_anchor', 'aimo_create_code', 'aimo_create_program', 'aimo_create_visual', 'aimo_decide', 'aimo_declare_delivery', 'aimo_discover', 'aimo_execute', 'aimo_inspect_target', 'aimo_read_artifact', 'aimo_read_history', 'aimo_read_skill', 'aimo_reconcile', 'aimo_request_input', 'aimo_run_code', 'aimo_visual_review', 'aimo_working_set'];
const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function reply(content: AssistantMessage['content'], stopReason: 'stop' | 'toolUse' = 'stop') {
  const message: AssistantMessage = { role: 'assistant', content, api: 'openai-completions', provider: providerId, model: modelId, stopReason, timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } } };
  const stream = createAssistantMessageEventStream();
  stream.push({ type: 'start', partial: message });
  stream.push({ type: 'done', reason: stopReason, message });
  return stream;
}

function call(name: string, args: Record<string, unknown>) {
  return reply([{ type: 'toolCall', id: id(), name, arguments: args }], 'toolUse');
}

function provider(t: TestContext, stream: (context: Context, options?: SimpleStreamOptions) => ReturnType<typeof reply>) {
  const create = ModelRuntime.create.bind(ModelRuntime);
  let opens = 0;
  t.mock.method(ModelRuntime, 'create', async (options: Parameters<typeof ModelRuntime.create>[0]) => {
    const runtime = await create(options); opens++;
    runtime.registerProvider(providerId, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: modelId, name: 'Local test transport', reasoning: false, input: ['text'], cost: zeroCost, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (_model, context, options) => stream(context, options) });
    return runtime;
  });
  return () => opens;
}

async function eventually(check: () => boolean, message: string) {
  const end = Date.now() + 10_000;
  while (!check()) { if (Date.now() >= end) throw new Error(message); await new Promise(resolve => setTimeout(resolve, 10)); }
}

function publication(root: string, version: string, content: string) {
  mkdirSync(root, { recursive: true });
  const { contentHash: _old, ...original } = loadBundle().manifest;
  const base = { ...original, version };
  const relativePath = base.skills[0]!.relativePath;
  mkdirSync(join(root, 'aimo-cloud'), { recursive: true });
  writeFileSync(join(root, relativePath), content);
  const path = join(root, 'manifest.json');
  writeFileSync(path, JSON.stringify({ ...base, contentHash: digest({ ...base, contents: { [relativePath]: content } }) }));
  return path;
}

test('H2/H3 real Pi loop survives SSE disconnect, pins skills, and reopens the same history for a new release', { timeout: 30_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-real-sdk-loop-'));
  const dataDirectory = join(directory, 'data');
  const skillManifest = publication(join(directory, 'release'), '1.0.0', 'PINNED_RELEASE_ONE');
  const contexts: Context[] = [];
  let turn = 0;
  const opens = provider(t, context => {
    // Pi's tool schema objects include executable validator metadata. Capture
    // their JSON-facing contents, as a model transport would serialize them.
    contexts.push(JSON.parse(JSON.stringify(context)) as Context);
    assert.deepEqual(getCurrentTools(context.messages)?.map(tool => tool.name).sort(), allowedTools);
    assert.doesNotMatch(getCurrentSystemPrompt(context.messages) ?? '', /UNREGISTERED_CONTEXT_MARKER/);
    switch (++turn) {
      case 1: return call('aimo_read_skill', { name: 'unregistered-skill' });
      case 2: return call('aimo_request_input', { questions: [{ questionId: 'choice', prompt: 'Continue the SDK acceptance?', kind: 'text', required: true }] });
      case 3: return call('aimo_read_skill', { name: 'aimo-cloud' });
      case 4: return call('aimo_complete', { summary: 'First task checked.', artifactRefs: [] });
      case 5: return reply([{ type: 'text', text: 'First SDK task completed.' }]);
      case 6: return call('aimo_read_skill', { name: 'aimo-cloud' });
      case 7: return call('aimo_complete', { summary: 'Second task checked.', artifactRefs: [] });
      case 8: return reply([{ type: 'text', text: 'Second SDK task completed.' }]);
      default: throw new Error('Unexpected additional SDK/model loop');
    }
  });
  const accounts = [{ principalId: 'sdk-user', accountName: 'sdk-user', displayName: 'SDK acceptance', credentialHash: credentialHash('test-only') }];
  const options = { dataDirectory, publicUrl: 'http://127.0.0.1:3000', accounts, skillManifest, pi: { provider: providerId, model: modelId, apiKey: 'test-only' } };
  let service = new AiMoSessionService({ ...options, initialize: true });
  let http = new CloudHttp(service, { publicUrl: options.publicUrl });
  try {
    writeFileSync(join(dataDirectory, 'AGENTS.md'), 'UNREGISTERED_CONTEXT_MARKER');
    const globalSkills = join(dataDirectory, '.pi', 'skills', 'unregistered-skill'); mkdirSync(globalSkills, { recursive: true });
    writeFileSync(join(globalSkills, 'SKILL.md'), '---\nname: unregistered-skill\ndescription: Never load this.\n---\nUNREGISTERED_CONTEXT_MARKER');
    const login = service.auth.login('sdk-user', 'test-only'); const cookie = 'aimo_session=' + login.sessionId;
    const actor = service.auth.authenticate(cookie, undefined);
    const project = service.createProject(actor, 'Actual SDK');
    const conversation = service.createConversation(actor, project.projectId, { title: 'Retain history' });
    const intent = { clientRequestId: id(), intent: 'First immutable SDK task.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] };
    await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/conversations/${conversation.conversationId}/events?after=0`, { headers: { Cookie: cookie } });
    const first = service.submit(actor, conversation.conversationId, intent);
    assert.equal(service.submit(actor, conversation.conversationId, intent).runId, first.runId);
    assert.throws(() => service.submit(actor, conversation.conversationId, { ...intent, clientRequestId: id() }), /already has an active task/);
    await eventually(() => ['waiting_input', 'terminal'].includes(service.getRun(actor, first.runId).run.phase), 'SDK did not request input');
    let run = service.getRun(actor, first.runId).run;
    assert.equal(run.phase, 'waiting_input', JSON.stringify({ error: run.error, turn, tools: getCurrentTools(contexts[0]?.messages ?? [])?.map(tool => tool.name), messages: service.conversation(actor, conversation.conversationId).messages }));
    assert.equal(opens(), 1); assert.equal(turn, 2);
    await response.body?.cancel(); // Only close the actual HTTP/SSE subscription.
    publication(join(directory, 'release'), '2.0.0', 'PUBLISHED_RELEASE_TWO');
    const request = run.inputRequest!;
    service.answer(actor, first.runId, { clientRequestId: id(), inputRequestId: request.inputRequestId, inputRevision: request.inputRevision, answers: [{ questionId: 'choice', kind: 'text', text: 'Continue.' }] });
    await eventually(() => service.getRun(actor, first.runId).run.phase === 'terminal', 'SDK did not complete after browser disconnected');
    run = service.getRun(actor, first.runId).run;
    assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error));
    assert.equal(opens(), 1); assert.equal(turn, 5);
    const firstHistory = service.conversation(actor, conversation.conversationId).messages;
    assert.equal(firstHistory.filter(message => message.text === intent.intent).length, 1);
    assert.ok(firstHistory.some(message => message.text === 'First SDK task completed.'));
    const denied = contexts[1]!.messages.find(message => message.role === 'toolResult');
    assert.ok(denied && denied.role === 'toolResult' && denied.isError);
    assert.match(JSON.stringify(contexts[3]!.messages), /PINNED_RELEASE_ONE/);
    assert.doesNotMatch(JSON.stringify(contexts[3]!.messages), /PUBLISHED_RELEASE_TWO/);
    await http.close();

    service = new AiMoSessionService(options); http = new CloudHttp(service, { publicUrl: options.publicUrl });
    assert.deepEqual(service.conversation(actor, conversation.conversationId).messages, firstHistory);
    assert.equal(opens(), 1); // Reading after restart did not start a model.
    const second = service.submit(actor, conversation.conversationId, { ...intent, clientRequestId: id(), intent: 'Second immutable SDK task.' });
    await eventually(() => service.getRun(actor, second.runId).run.phase === 'terminal', 'Second SDK task did not complete');
    const secondRun = service.getRun(actor, second.runId).run;
    assert.equal(secondRun.outcome, 'succeeded', JSON.stringify(secondRun.error));
    assert.notEqual(secondRun.skillBundleHash, run.skillBundleHash);
    assert.equal(opens(), 2); assert.equal(turn, 8);
    assert.match(JSON.stringify(contexts[5]!.messages), /First immutable SDK task/);
    assert.match(JSON.stringify(contexts[6]!.messages), /PUBLISHED_RELEASE_TWO/);
    const transcript = readFileSync(join(dataDirectory, 'transcripts', conversation.conversationId + '.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(transcript.filter(entry => entry.type === 'session').length, 1);
    assert.equal(transcript.filter(entry => entry.type === 'custom' && entry.customType === 'aimo.run').length, 2);
  } finally { await http.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('H2 real Pi abort stops an active provider stream and releases the conversation owner', { timeout: 20_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-real-sdk-abort-'));
  let started = 0; let aborted = 0;
  provider(t, (_context, options) => {
    const stream = createAssistantMessageEventStream(); started++;
    const abort = () => {
      aborted++;
      const message: AssistantMessage = { role: 'assistant', content: [], api: 'openai-completions', provider: providerId, model: modelId, stopReason: 'aborted', errorMessage: 'Test provider observed abort', timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...zeroCost, total: 0 } } };
      stream.push({ type: 'error', reason: 'aborted', error: message });
    };
    options?.signal?.addEventListener('abort', abort, { once: true });
    if (options?.signal?.aborted) abort();
    return stream;
  });
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [{ principalId: 'sdk-user', accountName: 'sdk-user', displayName: 'SDK acceptance', credentialHash: credentialHash('test-only') }], pi: { provider: providerId, model: modelId, apiKey: 'test-only' } });
  try {
    const login = service.auth.login('sdk-user', 'test-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = service.createProject(actor, 'Abort actual SDK'); const conversation = service.createConversation(actor, project.projectId, { title: 'Cancel' });
    const first = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'Wait for cancellation.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    await eventually(() => started === 1 || service.getRun(actor, first.runId).run.phase === 'terminal', 'Provider did not start');
    assert.equal(started, 1, JSON.stringify(service.getRun(actor, first.runId).run.error));
    service.cancel(actor, first.runId, id());
    await eventually(() => service.getRun(actor, first.runId).run.phase === 'terminal', 'Pi abort did not terminate the loop');
    const run = service.getRun(actor, first.runId).run;
    assert.equal(run.outcome, 'cancelled'); assert.equal(run.cancelSummary.modelStopped, true); assert.equal(aborted, 1);
    assert.equal(service.store.all('execution').length, 0);
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});
