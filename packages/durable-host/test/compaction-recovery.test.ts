// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createRegistry, defineExtension, Harness, UserEntry } from '@earendil-works/pi-durable';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { buildModels, validateModels, createRuntimeSummarizer, openDurableStorage } from '../src/index.js';
import { createCompactionHook } from '../../ext-aimo-core/src/compaction.js';
import { withDirectory } from './helpers.js';

const context = BACKGROUND_CONTEXT;
async function eventually(check: () => Promise<boolean>) {
  for (let i = 0; i < 400; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error('Compaction did not reach its expected checkpoint.');
}
for (const removed of [false, true]) test(`persisted compaction resumes after ${removed ? 'model removal and restoration' : 'an unrelated configuration revision'}`, { timeout: 15000 }, () => withDirectory(async directory => {
  const path = join(directory, 'durable.sqlite');
  const provider = (includeOld = true) => fauxProvider({ provider: 'pinned', models: ['parent', 'new-summary', ...(includeOld ? ['old-summary'] : [])]
    .map(id => ({ id, reasoning: true, contextWindow: 100000, maxTokens: 1000 })) });
  const firstProvider = provider();
  const config = (changed: boolean) => ({ providers: {}, models: {
    parent: { provider: 'pinned', id: 'parent', contextWindow: changed ? 110000 : 100000 },
    compaction: { provider: 'pinned', id: changed && removed ? 'new-summary' : 'old-summary', thinkingLevel: changed && removed ? 'high' as const : 'low' as const, contextWindow: changed && removed ? 60000 : 40000 },
  } });
  const first = buildModels(config(false), { provider: firstProvider.provider }); await validateModels(first);
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const initial = createRegistry();
  const hanging = defineExtension({ name: 'pinned-compaction', hooks: [createCompactionHook(async () => { entered(); return new Promise(() => {}); }, { role: first.compaction, retryMs: 10 })] });
  initial.install(hanging);
  let harness = await Harness.open(await openDurableStorage(path), { models: first.models, registry: initial, settings: { progress: { persistWithinMs: 0 }, compaction: { enabled: false, keepRecentTokens: 0 } } }, context);
  let closed = false;
  try {
    const conversation = await harness.root(context, { agent: { ...first.parent, extensions: [hanging] } });
    await conversation.commit(async tx => { for (let i = 0; i < 4; i++) await tx.appendEntry(UserEntry, conversation.id, { model: [{ role: 'user', content: `History ${i}`, timestamp: i }] }); }, context);
    const task = await conversation.compact(undefined, context); await ready;
    const pinned = (await harness.getTask(task, context))?.memos?.['aimo.model-role'] as { configRevision: string; id: string; thinkingLevel: string };
    assert.equal(pinned.id, 'old-summary'); assert.equal(pinned.thinkingLevel, 'low'); assert.equal(pinned.configRevision, first.configRevision);
    assert.equal(firstProvider.state.callCount, 0);
    await harness.close(context); closed = true;
    const nextProvider = provider(!removed);
    const next = buildModels(config(true), { provider: nextProvider.provider }); await validateModels(next);
    assert.notEqual(next.configRevision, first.configRevision);
    const received: { id: string; thinking: unknown; window: number }[] = [];
    const open = async (built: ReturnType<typeof buildModels>) => {
      const summarize = createRuntimeSummarizer(built);
      const extension = defineExtension({ name: 'pinned-compaction', hooks: [createCompactionHook(summarize, { role: summarize.role, retryMs: 10 })] });
      const registry = createRegistry(); registry.install(extension);
      harness = await Harness.open(await openDurableStorage(path), { models: built.models, registry, settings: { progress: { persistWithinMs: 0 }, compaction: { enabled: false, keepRecentTokens: 0 } } }, context); closed = false;
      const record = await harness.getTask(task, context); assert.notEqual(record?.status, 'terminal');
      assert.deepEqual(record?.memos?.['aimo.model-role'], pinned);
      harness.resume();
    };
    const response = (_context: unknown, options: { reasoning?: unknown } | undefined, _state: unknown, model: { id: string; contextWindow: number }) => {
      received.push({ id: model.id, thinking: options?.reasoning, window: model.contextWindow }); return fauxAssistantMessage('pinned summary');
    };
    nextProvider.setResponses([response]);
    await open(next);
    if (removed) {
      await eventually(async () => !!(await harness.getTask(task, context))?.memos?.['aimo.compaction-failure']);
      const record = await harness.getTask(task, context);
      assert.notEqual(record?.status, 'terminal'); assert.equal(nextProvider.state.callCount, 0); assert.deepEqual(received, []);
      await harness.close(context); closed = true;
      const restoredProvider = provider(); restoredProvider.setResponses([response]);
      const restored = buildModels(config(true), { provider: restoredProvider.provider }); await validateModels(restored);
      await open(restored);
    }
    const settled = await harness.waitForTask(task, context);
    assert.equal(settled.state.outcome.status, 'completed');
    assert.deepEqual(received, [{ id: 'old-summary', thinking: 'low', window: 40000 }]);

  } finally { if (!closed) await harness.close(context); }
}));
