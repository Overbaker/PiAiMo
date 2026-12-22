// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentTools, getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, readFileSync } from 'node:fs';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { PiReview } from '../src/pi/index.js';
import { fixture, scope, event, candidate, policy } from './fixture.js';

test('optional Pi adapter isolates context/tools and does not convert model echo into independent identity', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.directory, 'AGENTS.md'), 'DO_NOT_INHERIT_PARENT');
    const transcript = join(f.directory, 'parent.jsonl'); writeFileSync(transcript, 'parent history');
    const runtime = await ModelRuntime.create({ authPath: join(f.directory, 'auth.json'), modelsPath: null, modelsStorePath: join(f.directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
    let calls = 0;
    runtime.registerProvider('memory-fixture', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture', models: [{ id: 'fast', name: 'fast', reasoning: false, input: ['text'], contextWindow: 32768, maxTokens: 4096, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
      streamSimple: (model, context) => {
        calls++; assert.doesNotMatch(getCurrentSystemPrompt(context.messages) ?? '', /DO_NOT_INHERIT_PARENT/);
        assert.deepEqual(getCurrentTools(context.messages)?.map(t => t.name), ['aimo_read_skill']);
        const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: JSON.stringify({ candidates: [candidate(f.s)] }) }], api: 'openai-completions' as const, provider: model.provider, model: model.id, stopReason: 'stop' as const, timestamp: Date.now(), usage: { input: 100, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 200, cost: { input: 0.01, output: 0.01, cacheRead: 0, cacheWrite: 0, total: 0.02 } } };
        const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: 'stop', message }); return stream;
      } });
    await runtime.setRuntimeApiKey('memory-fixture', 'fixture');
    f.adapters.review.pi = new PiReview({ runtime, cwd: f.directory });
    f.policies.set(scope, { ...policy, model: { provider: 'memory-fixture', id: 'fast' }, timeoutMs: 5000 });
    await f.memory.switchModules({ ...f.config, revision: 2, review: 'pi' }, 1);
    await f.memory.ingest(event(f.s)); const job = await f.memory.runNext();
    assert.equal(job?.state, 'proposed', job?.failure); assert.equal(calls, 1);
    assert.equal(job?.attempts[0]?.observedModel, undefined); assert.equal(job?.attempts[0]?.usage?.input, 100);
    assert.equal(readFileSync(transcript, 'utf8'), 'parent history');
    f.policies.set(scope, { ...policy, model: { provider: 'missing', id: 'fast' } });
    await f.memory.ingest(event(f.s, 2)); assert.equal((await f.memory.runNext())?.failure, 'model_unavailable'); assert.equal(calls, 1);
  } finally { await f.close(); }
});
