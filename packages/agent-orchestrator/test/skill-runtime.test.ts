// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentTools, getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { AgentOrchestrator, MemoryTaskStore } from '../src/core/index.js';
import { PiWorkerRunner } from '../src/pi/runner.js';
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
for (const failCompaction of [false, true]) test('worker digest follows only successful compaction: failure=' + failCompaction, { timeout: 20000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'worker-skill-digest-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  let turns = 0, summaries = 0; const contexts: string[] = [];
  const provider = 'skill-digest-fixture';
  runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'fixture', name: 'fixture', reasoning: false, input: ['text'], cost, contextWindow: 60000, maxTokens: 1024 }], streamSimple: (model, context) => {
    const summarizing = !getCurrentTools(context.messages)?.length;
    if (summarizing) { summaries++; if (failCompaction) throw new Error('summary failed'); }
    else { contexts.push(JSON.stringify(context.messages.filter(m => m.role === 'user'))); turns++; assert.equal(getCurrentSystemPrompt(context.messages)?.match(/Registered skills/g)?.length, 1); assert.doesNotMatch(getCurrentSystemPrompt(context.messages)!, /available_skills/); }
    const content = summarizing ? [{ type: 'text' as const, text: 'Summary.' }] : turns <= 2 ? [{ type: 'toolCall' as const, id: 'read-' + turns, name: 'aimo_read_skill', arguments: { name: 'method' } }] : [{ type: 'text' as const, text: 'Done.' }];
    const stopReason = content[0]!.type === 'toolCall' ? 'toolUse' as const : 'stop' as const;
    const message = { role: 'assistant' as const, content, stopReason, api: 'openai-completions' as const, provider, model: model.id, timestamp: Date.now(), usage: { input: !summarizing && turns === 2 ? 49000 : 1000, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: !summarizing && turns === 2 ? 49100 : 1100, cost: { ...cost, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  } });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, transcriptPath: join(cwd, 'worker.jsonl'), publicationHash: 'v1', context: '', tools: [], skills: [{ name: 'method', description: 'Long method', content: 'BODY '.repeat(14000), contentHash: 'sha256:method', digest: 'UNIQUE_REVIEWED_HARD_RULE' }] }) });
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, hash: value => createHash('sha256').update(JSON.stringify(value)).digest('hex'), id: randomUUID }); t.after(() => manager.shutdown());
  const scope = { principalId: 'owner', projectId: 'p', conversationId: 'c', runId: 'r' }, model = { provider, id: 'fixture' };
  const [task] = manager.submit(scope, 'call', [{ instruction: 'Read method twice then answer', inputRefs: [] }], { allowed: [model], fastModel: model, revision: 'v1' });
  await manager.wait(scope, [task!.id], 'all', 15000);
  assert.ok(summaries > 0, 'real compaction occurred');
  assert.equal(contexts.some(context => context.includes('UNIQUE_REVIEWED_HARD_RULE')), !failCompaction);
});
