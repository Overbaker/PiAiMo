// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime, SessionManager, createSyntheticSourceInfo } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type Context } from '@earendil-works/pi-ai';
import { EmbeddedPi, bundleRef, loadBundle, type PiCallbacks } from '../src/pi.js';
import { id } from '../src/store.js';
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

test('actual parent prompt has one registry; sandbox reads survive a compaction and restart exactly once', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'skill-runtime-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'session.jsonl');
  const runtime = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const contexts: Context[] = []; let turn = 0;
  const calls = [{ name: 'project:openspec-propose' }, { name: 'aimo-cloud', resource: 'references/nested/index.md' }, { name: 'aimo-cloud' }];
  runtime.registerProvider('skills-test', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'fixture', name: 'fixture', reasoning: false, input: ['text'], cost, contextWindow: 131072, maxTokens: 1024 }], streamSimple: (model, context) => {
    contexts.push(JSON.parse(JSON.stringify(context))); const args = calls[turn++];
    const message = { role: 'assistant' as const, content: args ? [{ type: 'toolCall' as const, id: id(), name: 'aimo_read_skill', arguments: args }] : [{ type: 'text' as const, text: 'Done.' }], stopReason: args ? 'toolUse' as const : 'stop' as const, api: 'openai-completions' as const, provider: model.provider, model: model.id, timestamp: Date.now(), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...cost, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: message.stopReason, message }); return stream;
  } });
  await runtime.setRuntimeApiKey('skills-test', 'test-only');
  const bundle = loadBundle();
  bundle.manifest.resources = [{ skillName: 'aimo-cloud', name: 'nested/index', description: 'fixture', relativePath: 'aimo-cloud/references/nested/index.md' }];
  bundle.contents['aimo-cloud/references/nested/index.md'] = 'RESOURCE';
  const callbacks: PiCallbacks = { discover: async () => ({}), execute: async () => ({}), requestInput: async () => [], createCode: async () => ({ artifactId: id(), version: 1 }), complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {} };
  let reads = 0;
  const workspace = { cwd: '/project', tools: [], guidance: '', skills: [{ name: 'openspec-propose', description: 'Plan', filePath: '/project/.pi/skills/p/SKILL.md', baseDir: '/project/.pi/skills/p', disableModelInvocation: false, sourceInfo: createSyntheticSourceInfo('/project/.pi/skills/p/SKILL.md', { source: 'project', scope: 'project', baseDir: '/project/.pi/skills/p' }) }], readText: async () => { reads++; return 'SANDBOX_SKILL_BODY'; } };
  const open = () => new EmbeddedPi({ provider: 'skills-test', model: 'fixture', modelRuntime: runtime }).open({ transcriptPath: path, workingDirectory: dir, bundle, callbacks, workspace });
  const prompt = { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Read skills', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } };
  let session = await open(); await session.prompt('Read skills.', prompt); session.dispose();
  assert.equal(reads, 1);
  const refusal = contexts[2]!.messages.find(m => m.role === 'toolResult' && m.isError);
  assert.ok(refusal); assert.match(JSON.stringify(refusal), /skill_resource_name_required/); assert.match(JSON.stringify(refusal), /canonicalResource/); assert.match(JSON.stringify(contexts[1]!.messages), /SANDBOX_SKILL_BODY/);
  for (const context of contexts) { assert.equal(getCurrentSystemPrompt(context.messages)?.match(/Registered skills/g)?.length, 1); assert.match(getCurrentSystemPrompt(context.messages)!, /project:openspec-propose/); assert.doesNotMatch(getCurrentSystemPrompt(context.messages)!, /<available_skills>/); }
  let manager = SessionManager.open(path, undefined, dir);
  assert.equal(manager.getBranch().filter(e => e.type === 'custom' && e.customType === 'aimo.skill-read').length, 2);
  assert.equal(manager.getBranch().filter(e => e.type === 'custom_message' && e.customType === 'aimo.skill-digest').length, 0);
  const firstKept = manager.getBranch().find(e => e.type === 'message')!.id;
  manager.appendCompaction('Summary', firstKept, 30000);
  // Crash/restart after successful compaction and before the digest hook must still inject once.
  session = await open(); await session.prompt('Continue.', prompt); session.dispose();
  session = await open(); await session.prompt('Continue again.', prompt); session.dispose();
  manager = SessionManager.open(path, undefined, dir);
  const digests = manager.getBranch().filter(e => e.type === 'custom_message' && e.customType === 'aimo.skill-digest');
  assert.equal(digests.length, 1);
  const digest = JSON.parse((digests[0] as { content: string }).content);
  assert.equal(digest.skills[0].name, 'aimo-cloud'); assert.ok(digest.skills[0].digest);
  assert.equal(digest.skills[1].name, 'project:openspec-propose'); assert.equal(digest.skills[1].digest, undefined);
  assert.match(JSON.stringify(contexts.at(-1)!.messages), /Discover exact targets and capabilities/);
  assert.equal(readFileSync(path, 'utf8').split('\n').filter(line => line.includes('"customType":"aimo.skill-digest"')).length, 1);
});
