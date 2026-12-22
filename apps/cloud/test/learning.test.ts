// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { AiMoSessionService } from '../src/sessions.js';
import { learningFactory } from '../src/learning/bridge.js';
import { credentialHash } from '../src/auth.js';
import { projectTranscript } from '../src/pi.js';
import type { PiFactory, PiOpenOptions, PiSession } from '../src/pi.js';
import { id, now } from '../src/store.js';
import type { SessionRunContext } from '@aimo/contracts';

async function eventually<T>(get: () => Promise<T | undefined>, timeout = 15000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const value = await get().catch(() => undefined); if (value !== undefined) return value; await new Promise(r => setTimeout(r, 50)); }
  throw new Error('learning condition timed out');
}
class Parent implements PiFactory {
  contexts: (string | undefined)[] = [];
  constructor(private readonly runtime?: ModelRuntime) {}
  history(path: string) { return projectTranscript(path); }
  async open(options: PiOpenOptions): Promise<PiSession> {
    if (this.runtime) await options.callbacks.workerTools?.(this.runtime);
    if (!existsSync(options.transcriptPath)) writeFileSync(options.transcriptPath, JSON.stringify({ type: 'session', id: id(), version: 3, timestamp: now(), cwd: options.workingDirectory }) + '\n');
    return { prompt: async (text: string, context: SessionRunContext) => {
      const append = (value: unknown) => appendFileSync(options.transcriptPath, JSON.stringify(value) + '\n');
      append({ type: 'custom', id: id(), customType: 'aimo.run', data: { runId: context.runId } });
      append({ type: 'message', id: id(), timestamp: now(), message: { role: 'user', content: text } });
      this.contexts.push(await options.callbacks.learningContext?.(text));
      options.callbacks.syncHistory(); options.callbacks.modelTurn(); await options.callbacks.complete('Text request completed.', []);
      append({ type: 'message', id: id(), timestamp: now(), message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }); options.callbacks.syncHistory();
    }, abort: async () => {}, dispose() {} };
  }
}
const accounts = [{ principalId: 'alice', accountName: 'alice', displayName: 'Alice', credentialHash: credentialHash('fixture') }, { principalId: 'bob', accountName: 'bob', displayName: 'Bob', credentialHash: credentialHash('fixture') }];
test('finished real service run learns in a sidecar and next request recalls without reopening the source run', { timeout: 30000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'learning-cloud-'));
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, modelsStorePath: join(directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
  runtime.registerProvider('learning-fixture', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture', models: [{ id: 'fast', name: 'fast', reasoning: false, input: ['text'], contextWindow: 32768, maxTokens: 4096, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple: (model, context) => {
      const last = context.messages.at(-1)!;
      const content = typeof last.content === 'string' ? last.content : last.content.filter(p => p.type === 'text').map(p => p.text).join('');
      const start = content.lastIndexOf('Task context:\n');
      const snapshot = JSON.parse(content.slice(start + 'Task context:\n'.length));
      const candidates = snapshot.source.evidence.some((e: { kind: string }) => e.kind === 'preference') && snapshot.text.includes('millimeters') ? [{ kind: 'preference', identity: 'dimension-units', abstract: 'Use millimeters for dimensions.', overview: 'Dimension notes use millimeters.', body: 'Use millimeters.', sourceRefs: [snapshot.source.ref], facts: [{ id: 'unit', text: snapshot.text, sourceRefs: [snapshot.source.ref] }], environment: snapshot.source.environment, limitations: [], outcome: 'unknown', visualRequired: false, generalized: false }] : [];
      const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: JSON.stringify({ candidates }) }], api: 'openai-completions' as const, provider: model.provider, model: model.id, stopReason: 'stop' as const, timestamp: Date.now(), usage: { input: 30, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 70, cost: { input: 0.001, output: 0.001, cacheRead: 0, cacheWrite: 0, total: 0.002 } } };
      const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: 'stop', message }); return stream;
    } });
  await runtime.setRuntimeApiKey('learning-fixture', 'fixture');
  const parent = new Parent(runtime);
  const service = new AiMoSessionService({ dataDirectory: join(directory, 'cloud'), initialize: true, publicUrl: 'http://127.0.0.1:1', accounts, piFactory: parent, taskProgress: false, learningFactory: learningFactory({ projects: ['*'], model: { provider: 'learning-fixture', id: 'fast' }, mode: 'active', concurrency: 2 }) });
  try {
    const login = service.auth.login('alice', 'fixture'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = service.createProject(actor, 'Learning');
    const conversation = service.createConversation(actor, project.projectId, { title: 'Preference' });
    const request = (intent: string) => ({ clientRequestId: id(), intent, boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    const first = service.submit(actor, conversation.conversationId, request('For future project notes, use millimeters for dimensions. Text only; no host actions.'));
    await eventually(async () => service.getRun(actor, first.runId).run.phase === 'terminal' ? true : undefined);
    const terminal = structuredClone(service.getRun(actor, first.runId).run);
    const memories = await eventually(async () => { const list = await service.learning!.call(actor, project.projectId, 'list', {}) as { items: { id: string }[] }; return list.items.length ? list.items : undefined; });
    assert.equal(memories.length, 1); assert.deepEqual(service.getRun(actor, first.runId).run, terminal);
    assert.equal(service.store.all('run').length, 1, 'learning did not create a synthetic business run');
    const second = service.submit(actor, conversation.conversationId, request('What units should I use for dimensions? Text only; no host actions.'));
    await eventually(async () => service.getRun(actor, second.runId).run.phase === 'terminal' ? true : undefined);
    assert.match(parent.contexts[1] ?? '', /millimeters/);
    const bobLogin = service.auth.login('bob', 'fixture'), bob = service.auth.authenticate('aimo_session=' + bobLogin.sessionId, undefined);
    service.auth.grant('bob', project.projectId);
    assert.equal((await service.learning!.call(bob, project.projectId, 'list', {}) as { items: unknown[] }).items.length, 0);
    await assert.rejects(service.learning!.call(bob, project.projectId, 'read', { id: memories[0]!.id }), /memory_not_found/);
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('optional capture failure rolls back its partial writes and leaves the task outcome intact', { timeout: 10000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'learning-fault-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:1', accounts, piFactory: new Parent(), taskProgress: false,
    learningFactory: deps => ({ capture() { deps.store.put('learning_partial', 'bad', true); throw new Error('capture failed'); }, attach() {}, wrapStream(_r, s) { return s; }, async context() { return undefined; }, tools() { return []; }, async call() {}, async close() {} }) });
  try {
    const login = service.auth.login('alice', 'fixture'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined), project = service.createProject(actor, 'Fault');
    const conversation = service.createConversation(actor, project.projectId, { title: 'Text' });
    const run = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'A text-only greeting.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    await eventually(async () => service.getRun(actor, run.runId).run.phase === 'terminal' ? true : undefined);
    assert.equal(service.getRun(actor, run.runId).run.outcome, 'succeeded'); assert.equal(service.store.get('learning_partial', 'bad'), undefined);
    assert.equal(service.store.get<{ learningCapturePending: boolean }>('run', run.runId)?.learningCapturePending, true);
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});
