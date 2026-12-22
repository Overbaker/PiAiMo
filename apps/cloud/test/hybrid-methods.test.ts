// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { AgentOrchestrator, MemoryTaskStore } from '@aimo/agent-orchestrator';
import { PiWorkerRunner } from '@aimo/agent-orchestrator/pi';
import { AiMoSessionService } from '../src/sessions.js';
import { loadBundle } from '../src/pi.js';
import { credentialHash } from '../src/auth.js';
import { bytesHash, id } from '../src/store.js';

const repository = resolve(import.meta.dirname, '../../..');
const MODULES = ['index', 'generation', 'decomposition', 'parameterization', 'geometric-fitting', 'program-fitting', 'evaluation', 'integration'].map(name => 'hybrid-modeling/' + name);
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
function publication(t: test.TestContext) {
  const root = join(repository, 'tmp'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, 'hybrid-methods-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  execFileSync(process.execPath, ['scripts/build-cloud-skills.mjs', join(directory, 'publication')], { cwd: repository });
  return { directory, manifest: join(directory, 'publication', 'manifest.json') };
}
const reply = (provider: string, model: string, content: unknown[], stopReason: 'stop' | 'toolUse') => {
  const message = { role: 'assistant' as const, content, api: 'openai-completions' as const, provider, model, stopReason, timestamp: Date.now(), usage: { input: 2, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { ...cost, total: 0 } } };
  const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message } as never); return stream;
};

test('hybrid method modules are separate pinned resources of one publication and grant nothing', t => {
  const { manifest } = publication(t), bundle = loadBundle(manifest);
  const resources = bundle.manifest.resources!.filter(r => r.name.startsWith('hybrid-modeling/'));
  assert.deepEqual(resources.map(r => r.name), MODULES); assert.ok(resources.every(r => r.skillName === 'aimo-design'));
  for (const r of resources) {
    const content = bundle.contents[r.relativePath]!;
    if (r.name !== 'hybrid-modeling/index') for (const heading of ['**Input:**', '**Output:**', '**Depends on:**', 'Example:', 'Stop ']) assert.ok(content.includes(heading), `${r.name} has ${heading}`);
    assert.doesNotMatch(content, /aimo_host_execute|aimo_complete|you (now )?(may|can) (execute|write) the host/i, r.name + ' grants no tool or host authority');
  }
  assert.match(bundle.contents['aimo-design/references/hybrid-modeling/index.md']!, /module capabilities, not host operations/);
  assert.match(bundle.contents['aimo-design/references/hybrid-modeling/index.md']!, /Reading a method grants no tool/);
});

test('the parent reads the index and then only the fitting module on demand from the fixed publication', { timeout: 30_000 }, async t => {
  const { directory, manifest } = publication(t), provider = 'hybrid-method-parent', model = 'scripted';
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const seen: string[] = [];
  runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: model, name: model, reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 }],
    streamSimple: (_m, context) => {
      const serialized = JSON.stringify(context.messages); seen.push(serialized);
      const turn = seen.length;
      if (turn === 1) return reply(provider, model, [{ type: 'toolCall', id: id(), name: 'aimo_read_skill', arguments: { name: 'aimo-design', resource: 'hybrid-modeling/index' } }], 'toolUse');
      if (turn === 2) { assert.match(serialized, /Progressive hybrid modeling/); assert.doesNotMatch(serialized, /Correspondence \(which surface parameter/); return reply(provider, model, [{ type: 'toolCall', id: id(), name: 'aimo_read_skill', arguments: { name: 'aimo-design', resource: 'hybrid-modeling/geometric-fitting' } }], 'toolUse'); }
      if (turn === 3) { assert.match(serialized, /Correspondence \(which surface parameter/); return reply(provider, model, [{ type: 'toolCall', id: id(), name: 'aimo_complete', arguments: { summary: 'Plan: fit the roof part with the fitting module; no host work in this test.', artifactRefs: [] } }], 'toolUse'); }
      return reply(provider, model, [{ type: 'text', text: 'Plan recorded.' }], 'stop');
    } });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const service = new AiMoSessionService({ dataDirectory: join(directory, 'data'), initialize: true, publicUrl: 'http://127.0.0.1:1', taskProgress: false, skillManifest: manifest,
    accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('test-only') }], pi: { provider, model, modelRuntime: runtime } });
  t.after(() => service.close());
  const login = service.auth.login('owner', 'test-only'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const project = service.createProject(actor, 'Hybrid methods'), conversation = service.createConversation(actor, project.projectId, { title: 'roof' });
  const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'Plan how to make this roof editable.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  const deadline = Date.now() + 10_000;
  while (service.getRun(actor, receipt.runId).run.phase !== 'terminal') { assert.ok(Date.now() < deadline, 'parent run finished'); await new Promise(r => setTimeout(r, 10)); }
  assert.equal(service.getRun(actor, receipt.runId).run.outcome, 'succeeded');
  assert.ok(seen.every(s => !s.includes('Program fitting (`shape.fit.program`)')), 'unrelated modules were not loaded');
  assert.equal(service.store.all('execution').length, 0);
});

test('a worker adds a second module method during the same task, pinned to the publication hash', { timeout: 20_000 }, async t => {
  const { directory, manifest } = publication(t), bundle = loadBundle(manifest), provider = 'hybrid-method-worker';
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  let turns = 0; const reads: { name: string; hash: string }[] = [];
  runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'fast', name: 'fast', reasoning: false, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 }],
    streamSimple: (m, context) => {
      turns++;
      if (turns === 1) { assert.doesNotMatch(getCurrentSystemPrompt(context.messages) ?? '', /Geometric fitting \(`shape.fit.geometry`\)/); return reply(provider, m.id, [{ type: 'toolCall', id: 'r1', name: 'aimo_read_skill', arguments: { name: 'aimo-design', resource: 'hybrid-modeling/geometric-fitting' } }], 'toolUse'); }
      if (turns === 2) { assert.match(JSON.stringify(context.messages), /Geometric fitting/); return reply(provider, m.id, [{ type: 'toolCall', id: 'r2', name: 'aimo_read_skill', arguments: { name: 'aimo-design', resource: 'hybrid-modeling/evaluation' } }], 'toolUse'); }
      assert.match(JSON.stringify(context.messages), /Evaluation \(`shape.evaluate`\)/);
      return reply(provider, m.id, [{ type: 'text', text: 'Fitted candidate returned for parent evaluation.' }], 'stop');
    } });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd: directory, publicationHash: bundle.manifest.contentHash, context: 'fit roof part', tools: [],
    skills: bundle.manifest.skills.map(skill => ({ name: skill.name, description: skill.description, content: bundle.contents[skill.relativePath]!, contentHash: bytesHash(Buffer.from(bundle.contents[skill.relativePath]!)),
      resources: bundle.manifest.resources!.filter(r => r.skillName === skill.name).map(r => ({ name: r.name, content: bundle.contents[r.relativePath]!, contentHash: bytesHash(Buffer.from(bundle.contents[r.relativePath]!)) })) })),
    skillRead: (name, hash) => { reads.push({ name, hash }); } }) });
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, hash: v => createHash('sha256').update(JSON.stringify(v)).digest('hex'), id: randomUUID }); t.after(() => manager.shutdown());
  const scope = { principalId: 'owner', projectId: 'project', conversationId: 'conversation', runId: 'run' }, model = { provider, id: 'fast' };
  const [task] = manager.submit(scope, 'call', [{ instruction: 'Fit the roof part; read methods only as needed', inputRefs: [] }], { allowed: [model], fastModel: model, revision: 'v1' });
  const [result] = await manager.wait(scope, [task!.id], 'all', 15_000);
  assert.equal(result!.state, 'succeeded', JSON.stringify(result));
  assert.deepEqual(reads.map(r => r.name), ['aimo-design/hybrid-modeling/geometric-fitting', 'aimo-design/hybrid-modeling/evaluation']);
  const expected = (name: string) => bytesHash(Buffer.from(bundle.contents[bundle.manifest.resources!.find(r => r.name === name)!.relativePath]!));
  assert.deepEqual(reads.map(r => r.hash), [expected('hybrid-modeling/geometric-fitting'), expected('hybrid-modeling/evaluation')]);
});
