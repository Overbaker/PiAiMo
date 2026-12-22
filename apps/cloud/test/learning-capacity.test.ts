// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { AiMoSessionService } from '../src/sessions.js';
import { learningFactory } from '../src/learning/bridge.js';
import type { ModelStream } from '../src/learning/ports.js';
import { LocalCapacity } from '@aimo/experience-memory/adapters';
import { credentialHash } from '../src/auth.js';

test('host gate holds physical capacity after early iterator return', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'learning-capacity-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:1', accounts: [{ principalId: 'alice', accountName: 'alice', displayName: 'Alice', credentialHash: credentialHash('fixture') }], learningFactory: learningFactory({ projects: [], model: { provider: 'fixture', id: 'fast' }, mode: 'shadow', concurrency: 2 }) });
  const streams: ReturnType<typeof createAssistantMessageEventStream>[] = [];
  const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'done' }], api: 'openai-completions' as const, provider: 'fixture', model: 'fast', stopReason: 'stop' as const, timestamp: 1, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  const close = (i: number) => streams[i]!.push({ type: 'done', reason: 'stop', message });
  try {
    const factory: ModelStream = () => { const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); streams.push(stream); return stream; };
    const gated = service.learning!.wrapStream({ principalId: 'alice', projectId: 'p' }, factory);
    const model = { provider: 'fixture', id: 'fast' } as Parameters<ModelStream>[0];
    const first = await gated(model, { messages: [] }), second = await gated(model, { messages: [] });
    const waiting = gated(model, { messages: [] });
    const iterator = first[Symbol.asyncIterator](); await iterator.next(); await iterator.return?.();
    await new Promise(r => setImmediate(r)); assert.equal(streams.length, 2);
    close(0); await waiting; assert.equal(streams.length, 3); close(1); close(2); await second.result();
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('the common broker admits foreground before queued background work', async () => {
  const capacity = new LocalCapacity(1), scope = { tenantId: 'u', projectId: 'p', audience: 'project' as const }, model = { provider: 'same', id: 'm' }, signal = new AbortController().signal;
  const first = await capacity.acquire(scope, model, signal); const order: string[] = [];
  const background = capacity.acquire(scope, model, signal).then(release => { order.push('background'); release(); });
  const foreground = capacity.acquireInteractive(scope, model, signal).then(release => { order.push('foreground'); release(); });
  first(); await Promise.all([background, foreground]); assert.deepEqual(order, ['foreground', 'background']);
});
