// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import {
  CompactionEntry, createRegistry, defineDoc, defineExtension, Harness, MemoryStorage, UserEntry,
  type CompactionHooks, type EntryId, type HookApi,
} from '@earendil-works/pi-durable';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { createAimoCore, createCompactionHook, type CompactionHookOptions, type CompactionSummaryInput } from '../src/index.js';
import { fakeHost } from './helpers.js';

const Snapshot = defineDoc({ checkpointWhen: () => false,
  kind: 'aimo.snapshot', version: 1, scope: 'conversation', history: 'latest', fork: 'current',
  initial: () => ({ snapshotId: '', contentHash: '', catalogs: [] as string[] }),
});
const Links = defineDoc({ checkpointWhen: () => false,
  kind: 'aimo.execution_links', version: 1, scope: 'conversation', history: 'latest', fork: 'current',
  initial: () => ({ links: [] as string[] }),
});

async function compact(
  summarize: ((input: CompactionSummaryInput) => Promise<string>) | undefined,
  options: CompactionHookOptions = {},
  seed = { snapshotId: 'snapshot-1', contentHash: 'hash-1', catalogs: ['catalog-1'], links: ['execution-1'], entries: 6 },
  unavailable = false,
) {
  const context = BACKGROUND_CONTEXT;
  const faux = fauxProvider();
  faux.setResponses([fauxAssistantMessage('native summary')]);
  const models = createModels();
  models.setProvider(faux.provider);
  const extension = createAimoCore(fakeHost(), { codingTools: CodingTools.tools!, summarize, compaction: options });
  const registry = createRegistry();
  registry.install(CodingTools);
  registry.install(extension);
  const storage = new MemoryStorage();
  const harness = await Harness.open(storage, {
    models, registry, settings: { compaction: { enabled: false, keepRecentTokens: 0 } },
  }, context);
  try {
    const model = faux.getModel();
    const conversation = await harness.root(context, {
      agent: { model: { provider: model.provider, modelId: model.id }, extensions: [CodingTools, extension] },
    });
    await conversation.commit(async tx => {
      Object.assign(await tx.doc(Snapshot, conversation.id), {
        snapshotId: seed.snapshotId, contentHash: seed.contentHash, catalogs: seed.catalogs,
      });
      Object.assign(await tx.doc(Links, conversation.id), { links: seed.links });
      for (let index = 0; index < seed.entries; index++) {
        await tx.appendEntry(UserEntry, conversation.id, {
          model: [{ role: 'user', content: `History ${index}: ${'work '.repeat(100)}`, timestamp: index }],
        });
      }
    }, context);
    const documents = async () => {
      const records = await storage.scanDocuments({ scope: { kind: 'conversation', conversationId: conversation.id }, at: 'current' }, 100, undefined, context);
      return Promise.all(records.items.filter(record => record.kind.startsWith('aimo.'))
        .map(record => storage.document(record.id, 'current', context)));
    };
    const before = JSON.stringify(await documents());
    const task = await conversation.compact('Preserve execution evidence', context);
    if (unavailable) {
      for (let i = 0; i < 200 && !(await harness.getTask(task, context))?.memos?.['aimo.compaction-failure']; i++) await new Promise(resolve => setTimeout(resolve, 5));
      const paused = await harness.getTask(task, context);
      assert.ok(paused?.memos?.['aimo.compaction-failure']);
      assert.notEqual(paused.status, 'terminal');
      assert.equal(JSON.stringify(await documents()), before);
      assert.equal(faux.state.callCount, 0);
      await conversation.abort(context);
      return { summary: '', calls: faux.state.callCount };
    }
    const settled = await harness.waitForTask(task, context);
    assert.equal(settled.state.outcome.status, 'completed');
    if (settled.state.outcome.status !== 'completed') assert.fail('Compaction did not complete');
    const submissionId = settled.state.outcome.result.submissionId;
    if (submissionId) {
      const submission = await harness.submission(submissionId, context);
      assert.ok(submission);
      assert.equal((await submission.wait(context)).status, 'done');
    }
    const entries = await conversation.entries({}, 100, undefined, context);
    const summary = entries.items.find(entry => CompactionEntry.is(entry));
    assert.equal(!!summary, !!submissionId);
    assert.equal(JSON.stringify(await documents()), before, 'P31: stored snapshot and links are unchanged');
    return { summary: summary ? JSON.stringify(summary.model) : '', calls: faux.state.callCount };
  } finally {
    await harness.close(context);
  }
}

test('injected summary completes compaction with the selected history', async () => {
  const result = await compact(async input => {
    assert.equal(input.reason, 'manual');
    assert.equal(input.instructions, 'Preserve execution evidence');
    assert.ok(input.messages.length > 0 && input.entries.length > 0);
    assert.equal(input.signal.aborted, false);
    return 'injected summary';
  });
  assert.match(result.summary, /injected summary/);
  assert.equal(result.calls, 0);
});

test('missing model, errors and empty summaries remain retryable without falling back to a different model', async () => {
  for (const [summarize, options] of [
    [async () => { assert.fail('Unavailable model must not be called'); }, { modelAvailable: false }],
    [async () => { throw new Error('Unavailable provider'); }, {}],
    [() => { throw new Error('Synchronous failure'); }, {}],
    [async () => '  ', {}],
  ] as const) {
    const result = await compact(summarize, options, undefined, true);
    assert.equal(result.summary, '');
    assert.equal(result.calls, 0);
  }
});

test('a hung summarizer times out, is aborted, and leaves the original history intact', async () => {
  let signal: AbortSignal | undefined;
  const result = await compact(input => {
    signal = input.signal;
    return new Promise<string>(() => {});
  }, { timeoutMs: 10 }, undefined, true);
  assert.equal(signal?.aborted, true);
  assert.equal(result.summary, '');
  assert.equal(result.calls, 0);
});

const input: Parameters<CompactionHooks['beforeCompact']>[0] = {
  reason: 'manual', entries: [], messages: [], firstKept: 1 as EntryId,
};
const api = {} as HookApi;
function handler(summarize: (input: CompactionSummaryInput) => Promise<string>, options?: CompactionHookOptions) {
  return (createCompactionHook(summarize, options).handlers as CompactionHooks).beforeCompact;
}

test('task cancellation aborts and releases even an uncooperative summarizer', async () => {
  const controller = new AbortController();
  let signal: AbortSignal | undefined;
  const beforeCompact = handler(value => { signal = value.signal; return new Promise(() => {}); });
  const pending = beforeCompact(input, api, withAbortSignal(controller.signal, BACKGROUND_CONTEXT));
  await Promise.resolve();
  controller.abort(new Error('Task stopped'));
  await assert.rejects(pending);
  assert.equal(signal?.aborted, true);
  await assert.rejects(Promise.resolve(beforeCompact(input, api, withAbortSignal(controller.signal, BACKGROUND_CONTEXT))));
});

test('aborting a real Durable compaction aborts the injected summarizer', async () => {
  const context = BACKGROUND_CONTEXT;
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let signal: AbortSignal | undefined;
  const extension = defineExtension({ name: 'abort-test', hooks: [createCompactionHook(input => {
    signal = input.signal;
    started();
    return new Promise(() => {});
  })] });
  const registry = createRegistry();
  registry.install(extension);
  const harness = await Harness.open(new MemoryStorage(), {
    models, registry, settings: { compaction: { enabled: false, keepRecentTokens: 0 } },
  }, context);
  try {
    const model = faux.getModel();
    const conversation = await harness.root(context, {
      agent: { model: { provider: model.provider, modelId: model.id }, extensions: [extension] },
    });
    await conversation.commit(async tx => {
      for (let index = 0; index < 3; index++) await tx.appendEntry(UserEntry, conversation.id, {
        model: [{ role: 'user', content: `History ${index}`, timestamp: index }],
      });
    }, context);
    const task = await conversation.compact(undefined, context);
    await ready;
    await conversation.abort(context);
    assert.equal((await harness.waitForTask(task, context)).state.outcome.status, 'aborted');
    assert.equal(signal?.aborted, true);
    assert.equal(faux.state.callCount, 0);
  } finally { await harness.close(context); }
});

test('the default and an oversized timeout are capped at 180 seconds and retry instead of declining', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const timeoutMs of [undefined, 300_000]) {
    const controller = new AbortController();
    let signal: AbortSignal | undefined;
    const pending = handler(value => { signal = value.signal; return new Promise(() => {}); }, { timeoutMs })(input, api, withAbortSignal(controller.signal, BACKGROUND_CONTEXT));
    await Promise.resolve(); t.mock.timers.tick(179_999);
    assert.equal(signal?.aborted, false); t.mock.timers.tick(1);
    assert.equal(signal?.aborted, true); controller.abort(new Error('Test complete'));
    await assert.rejects(Promise.resolve(pending));
  }
});

test('P31: arbitrary snapshot and link bytes survive compaction at different cut points', async () => {
  await fc.assert(fc.asyncProperty(fc.record({
    snapshotId: fc.string({ maxLength: 80 }), contentHash: fc.string({ maxLength: 80 }),
    catalogs: fc.array(fc.string({ maxLength: 40 }), { maxLength: 5 }),
    links: fc.array(fc.string({ maxLength: 40 }), { maxLength: 8 }),
    entries: fc.integer({ min: 2, max: 12 }),
  }), fc.boolean(), async (seed, fail) => {
    await compact(async () => { if (fail) throw new Error('model unavailable'); return 'summary'; }, {}, seed, fail);
  }), { seed: 310058, numRuns: 40 });
});

test('core without a summarizer falls back to native compaction', async () => {
  const result = await compact(undefined);
  assert.match(result.summary, /native summary/);
  assert.equal(result.calls, 1);
});


test('configured compaction persists its resolution and resumes it across unrelated configuration changes', async () => {
  const role = { role: 'compaction', provider: 'custom', id: 'configured-summary', configRevision: 'revision-a', thinkingLevel: 'low' as const, contextWindow: 100000 };
  let stored: unknown;
  let selected: unknown;
  const api = { async memo(_name: string, candidate: unknown) { stored ??= candidate; return stored; } } as HookApi;
  const summarize = async (input: CompactionSummaryInput) => { selected = input.resolution; return 'configured summary'; };
  assert.deepEqual(await handler(summarize, { role })(input, api, BACKGROUND_CONTEXT), { summary: 'configured summary' });
  assert.deepEqual(stored, role);
  assert.deepEqual(await handler(summarize, { role: { ...role, id: 'new-summary', configRevision: 'revision-b', thinkingLevel: 'high' } })(input, api, BACKGROUND_CONTEXT), { summary: 'configured summary' });
  assert.deepEqual(selected, role);
});
