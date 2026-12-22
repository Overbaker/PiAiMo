// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';
/**
 * aimo-run-latency-economy D1–D5 (tasks 2.1–2.8): parent compactions summarize on a configured fast model.
 *
 * The properties drive the real Pi 1.3 `AgentSession` (manual `compact()`, threshold and overflow compaction) with a
 * scripted provider, so the fallback and cancellation invariants are checked against Pi's own dispatch, not a model of
 * it. Every property runs seeded Park–Miller draws; a failure message names its case.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, compact, createAgentSession, estimateTokens, type AgentSession, type CompactionEntry } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage, type Context } from '@earendil-works/pi-ai';
import { createCompactionHooks, parseCompactionConfig, type CompactionObservation, type CompactionSetting } from '../src/compaction-model.js';
import { EmbeddedPi, bundleRef, loadBundle, type PiSession } from '../src/pi.js';
import type { PiDiagnostic } from '../src/workflow-metrics.js';
import { id } from '../src/store.js';
import { random } from './worker-property-fixture.js';

test('D4: compaction configuration parses provider/model at the first slash, a closed thinking set and parent', () => {
  assert.deepEqual(parseCompactionConfig({}), { setting: { provider: 'openai-codex', model: 'gpt-6-luna', thinkingLevel: 'medium' }, warnings: [] });
  assert.deepEqual(parseCompactionConfig({ AIMO_COMPACTION_MODEL: 'openrouter/google/gemini-3-flash', AIMO_COMPACTION_THINKING: 'low' }).setting,
    { provider: 'openrouter', model: 'google/gemini-3-flash', thinkingLevel: 'low' });
  assert.deepEqual(parseCompactionConfig({ AIMO_COMPACTION_MODEL: 'parent' }), { setting: 'parent', warnings: [] });
  const invalid = parseCompactionConfig({ AIMO_COMPACTION_MODEL: 'luna', AIMO_COMPACTION_THINKING: 'turbo' });
  assert.deepEqual(invalid.setting, { provider: 'openai-codex', model: 'gpt-6-luna', thinkingLevel: 'medium' });
  assert.equal(invalid.warnings.length, 2, 'one warning per invalid variable');
  for (const bad of ['/luna', 'codex/', ' / ']) assert.equal(parseCompactionConfig({ AIMO_COMPACTION_MODEL: bad }).warnings.length, 1, bad);
  for (const level of ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) assert.equal((parseCompactionConfig({ AIMO_COMPACTION_THINKING: level }).setting as { thinkingLevel: string }).thinkingLevel, level);
});

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const SUMMARY_PROMPT = 'You are a context summarization assistant';
type Call = { model: string; reasoning?: string; summary: boolean };
type Reply = { text?: string; toolCalls?: { name: string; path: string }[]; totalTokens?: number; overflow?: boolean };
type FastBehavior = 'ok' | 'error' | 'timeout' | 'abort';
interface Fixture {
  runtime: ModelRuntime; calls: Call[]; replies: Reply[]; fast: { behavior: FastBehavior; onRequest?: () => void };
}
const message = (model: string, content: AssistantMessage['content'], stopReason: AssistantMessage['stopReason'], totalTokens = 0, errorMessage?: string): AssistantMessage =>
  ({ role: 'assistant', api: 'openai-completions', provider: 'cmp', model, content, stopReason, ...(errorMessage ? { errorMessage } : {}), timestamp: Date.now(),
    usage: { ...zero, input: totalTokens, totalTokens, cost: { ...zero, total: 0 } } });
async function fixture(fastWindow = 400_000, parentWindow = 40_000): Promise<Fixture & { directory: string }> {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-compaction-'));
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, modelsStorePath: join(directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
  const f: Fixture & { directory: string } = { directory, runtime, calls: [], replies: [], fast: { behavior: 'ok' } };
  const model = (modelId: string, contextWindow: number) => ({ id: modelId, name: modelId, reasoning: true, input: ['text'] as ('text' | 'image')[], cost: zero, contextWindow, maxTokens: 4096 });
  runtime.registerProvider('cmp', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [model('astra', parentWindow), model('luna', fastWindow)], streamSimple: (selected, context: Context, options) => {
    const summary = getCurrentSystemPrompt(context.messages)?.startsWith(SUMMARY_PROMPT) ?? false;
    f.calls.push({ model: selected.id, reasoning: options?.reasoning, summary });
    const stream = createAssistantMessageEventStream();
    const finish = (m: AssistantMessage) => { stream.push({ type: 'start', partial: m }); if (m.stopReason === 'error' || m.stopReason === 'aborted') stream.push({ type: 'error', reason: m.stopReason, error: m }); else stream.push({ type: 'done', reason: m.stopReason as 'stop' | 'toolUse', message: m }); };
    if (summary && selected.id === 'luna' && f.fast.behavior !== 'ok') {
      if (f.fast.behavior === 'error') finish(message(selected.id, [], 'error', 0, 'upstream failure'));
      else {
        const signal = options?.signal;
        const aborted = () => finish(message(selected.id, [], 'aborted'));
        if (signal?.aborted) aborted(); else signal?.addEventListener('abort', aborted, { once: true });
        if (f.fast.behavior === 'abort') setTimeout(() => f.fast.onRequest?.(), 5);
      }
      return stream;
    }
    if (summary) { finish({ ...message(selected.id, [{ type: 'text', text: `## Goal\nsummary by ${selected.id}` }], 'stop', 150), usage: { ...zero, input: 100, output: 50, totalTokens: 150, cost: { ...zero, total: 0 } } }); return stream; }
    const reply = f.replies.shift() ?? { text: 'ok' };
    if (reply.overflow) finish(message(selected.id, [], 'error', 0, 'prompt is too long: 50000 tokens > 40000 maximum'));
    else if (reply.toolCalls?.length) finish(message(selected.id, reply.toolCalls.map((call, index) => ({ type: 'toolCall', id: `call-${f.calls.length}-${index}`, name: call.name, arguments: { path: call.path } })), 'toolUse', reply.totalTokens));
    else finish(message(selected.id, [{ type: 'text', text: reply.text ?? 'ok' }], 'stop', reply.totalTokens));
    return stream;
  } });
  await runtime.setRuntimeApiKey('cmp', 'test-only');
  return f;
}

type Harness = { session: AgentSession; observations: CompactionObservation[]; summaryRequests: number[]; compactions: () => CompactionEntry[] };
async function directSession(f: Fixture & { directory: string }, setting: CompactionSetting, options: { credentials?: boolean; abortInAuth?: boolean } = {}): Promise<Harness> {
  const settings = SettingsManager.inMemory({ retry: { enabled: false, provider: { maxRetries: 0 } }, compaction: { enabled: true, keepRecentTokens: 60 } });
  const manager = SessionManager.inMemory(f.directory);
  const observations: CompactionObservation[] = [];
  const summaryRequests: number[] = [];
  let current: AgentSession | undefined;
  const hooks = createCompactionHooks({ setting, compact, estimateTokens, timeoutMs: 40, observe: o => observations.push(o),
    runtime: { getModel: (provider, model) => f.runtime.getModel(provider, model), getAuth: (async (model: never) => {
      if (options.abortInAuth) { void current!.abort(); await new Promise(resolve => setTimeout(resolve, 5)); }
      return options.credentials === false ? undefined : f.runtime.getAuth(model);
    }) as never },
    streamFn: () => current?.agent.streamFunction, parent: () => ({ provider: current?.model?.provider, model: current?.model?.id, effort: current?.thinkingLevel }) });
  const loader = new DefaultResourceLoader({ cwd: f.directory, agentDir: f.directory, settingsManager: settings, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    extensionFactories: [{ name: 'compaction-under-test', hidden: true, factory: api => {
      api.on('session_before_compact', event => {
        const preparation = event.preparation;
        summaryRequests.push(preparation.isSplitTurn && preparation.turnPrefixMessages.length > 0 && preparation.messagesToSummarize.length > 0 ? 2 : 1);
        return hooks.beforeCompact(event);
      });
      api.on('session_compact', event => { hooks.compacted(event); });
      api.on('session_compact_failed', event => { hooks.compactionFailed(event); });
    } }] });
  await loader.reload();
  const { session } = await createAgentSession({ cwd: f.directory, agentDir: f.directory, resourceLoader: loader, settingsManager: settings, sessionManager: manager, modelRuntime: f.runtime,
    model: f.runtime.getModel('cmp', 'astra')!, thinkingLevel: 'high', noTools: 'builtin', tools: [] });
  current = session;
  return { session, observations, summaryRequests, compactions: () => manager.getBranch().filter((entry): entry is CompactionEntry => entry.type === 'compaction') };
}

const FAST: CompactionSetting = { provider: 'cmp', model: 'luna', thinkingLevel: 'medium' };
type Failure = 'none' | 'disabled' | 'model_unavailable' | 'no_credentials' | 'over_capacity' | 'error' | 'timeout' | 'abort_auth' | 'abort_fast';
const FAILURES: Failure[] = ['none', 'disabled', 'model_unavailable', 'no_credentials', 'over_capacity', 'error', 'timeout', 'abort_auth', 'abort_fast'];
type Trigger = 'manual' | 'threshold' | 'overflow';

test('2.6 property: fast summary or exactly one default compaction, parent model unchanged, zero requests after cancellation', { timeout: 120_000 }, async t => {
  let cases = 0;
  const keepAlive = setInterval(() => {}, 1000); // the compaction timeout timer is unref'd, as in production
  t.after(() => clearInterval(keepAlive));
  for (const seed of [3, 17, 257]) {
    const rng = random(seed);
    for (const trigger of ['manual', 'threshold', 'overflow'] as Trigger[]) for (const failure of rng.shuffle(FAILURES)) {
      const where = `seed ${seed} ${trigger} ${failure}`;
      const f = await fixture(failure === 'over_capacity' ? 16_400 : 400_000);
      try {
        f.fast.behavior = failure === 'error' ? 'error' : failure === 'timeout' ? 'timeout' : failure === 'abort_fast' ? 'abort' : 'ok';
        const setting: CompactionSetting = failure === 'disabled' ? 'parent' : failure === 'model_unavailable' ? { ...FAST, model: 'ghost' } : FAST;
        const h = await directSession(f, setting, { credentials: failure !== 'no_credentials', abortInAuth: failure === 'abort_auth' });
        let callsAtAbort = -1;
        f.fast.onRequest = () => { callsAtAbort = f.calls.length; void h.session.abort(); };
        const pad = (label: string) => `${label} ` + 'context '.repeat(40 + rng.int(80));
        f.replies.push({ text: 'first' });
        await h.session.prompt(pad('first'));
        if (failure === 'abort_auth') f.fast.onRequest = undefined;
        if (trigger === 'manual') { f.replies.push({ text: 'second' }); await h.session.prompt(pad('second')); }
        const before = f.calls.length;
        if (trigger === 'manual') await h.session.compact().catch(() => undefined);
        else {
          f.replies.push(trigger === 'overflow' ? { overflow: true } : { text: 'big', totalTokens: 30_000 }, { text: 'after' });
          await h.session.prompt(pad('second')).catch(() => undefined);
          await h.session.waitForIdle();
        }
        const compactionCalls = f.calls.slice(before).filter(call => call.summary);
        const cancelled = failure === 'abort_auth' || failure === 'abort_fast';
        if (cancelled) {
          if (failure === 'abort_fast') assert.equal(f.calls.length, callsAtAbort, where + ': no request after the cancellation');
          assert.equal(compactionCalls.filter(call => call.model === 'astra').length, 0, where + ': no default fallback after cancellation');
          assert.equal(h.compactions().length, 0, where);
          assert.ok(!h.observations.some(o => o.outcome === 'succeeded'), where);
        } else {
          const fastSucceeds = failure === 'none';
          const attempted = failure === 'error' || failure === 'timeout' || fastSucceeds;
          const requests = h.summaryRequests.at(-1)!;
          assert.deepEqual(compactionCalls.map(call => `${call.model}/${call.reasoning}`), [
            ...Array<string>(fastSucceeds ? requests : attempted ? 1 : 0).fill('luna/medium'),
            ...Array<string>(fastSucceeds ? 0 : requests).fill('astra/high'),
          ], where + ': summarization requests');
          const entries = h.compactions();
          assert.equal(entries.length, 1, where);
          assert.equal((entries[0]!.details as { aimo?: number } | undefined)?.aimo === 1, fastSucceeds, where + ': aimo marker');
          assert.equal(entries[0]!.fromHook === true, fastSucceeds, where);
          const last = h.observations.at(-1)!;
          assert.equal(last.outcome, 'succeeded', where);
          assert.equal(last.model, fastSucceeds ? 'luna' : 'astra', where);
          assert.equal(last.fallback, !fastSucceeds && failure !== 'disabled', where);
          if (!fastSucceeds && failure !== 'disabled') assert.equal(last.fallbackReason, failure, where);
          assert.equal(h.observations.length, fastSucceeds ? requests : attempted ? 2 : 1, where + ': observed fast requests and aggregate default compaction');
          // The parent keeps its model and thinking level: the next parent request (retry or new prompt) goes there.
          if (trigger !== 'overflow') await h.session.prompt('next');
          const parentAfter = f.calls.slice(before).filter(call => !call.summary).at(-1)!;
          assert.equal(`${parentAfter.model}/${parentAfter.reasoning}`, 'astra/high', where + ': next parent request');
          assert.equal(h.session.model?.id, 'astra', where); assert.equal(h.session.thinkingLevel, 'high', where);
        }
        cases++;
        h.session.dispose();
      } finally { rmSync(f.directory, { recursive: true, force: true }); }
    }
  }
  assert.equal(cases, 81);
});

test('2.7 property: every later compaction lists every file read or modified before its kept boundary', { timeout: 120_000 }, async () => {
  for (const seed of [5, 41, 613, 7919]) {
    const rng = random(seed);
    const f = await fixture();
    try {
      const h = await directSession(f, FAST);
      const files = ['a.ts', 'b.ts', 'c.md', 'd.json', 'e.cs', 'f.gh'];
      const touched = new Map<string, 'read' | 'modified'>();
      // custom, custom, default, then random kinds: the carried history must survive fast (fromHook) compactions.
      const kinds: FastBehavior[] = ['ok', 'ok', 'error', ...Array.from({ length: 3 }, () => rng.pick(['ok', 'error'] as FastBehavior[]))];
      for (const [step, kind] of kinds.entries()) {
        const calls = Array.from({ length: 1 + rng.int(3) }, () => ({ name: rng.pick(['read', 'edit', 'write']), path: rng.pick(files) }));
        f.replies.push({ toolCalls: calls }, { text: 'step ' + step });
        await h.session.prompt(`step ${step} ` + 'padding '.repeat(60));
        for (const call of calls) touched.set(call.path, call.name === 'read' && touched.get(call.path) !== 'modified' ? 'read' : 'modified');
        f.replies.push({ text: 'tail ' + step });
        await h.session.prompt('tail ' + 'padding '.repeat(60));
        f.fast.behavior = kind;
        await h.session.compact();
        const latest = h.compactions().at(-1)!;
        const details = latest.details as { readFiles: string[]; modifiedFiles: string[] };
        const listed = new Set([...details.readFiles, ...details.modifiedFiles]);
        for (const file of touched.keys()) assert.ok(listed.has(file), `seed ${seed} step ${step} (${kind}): ${file} missing from ${JSON.stringify(details)}`);
        assert.equal(latest.firstKeptEntryId.length > 0, true);
      }
      h.session.dispose();
    } finally { rmSync(f.directory, { recursive: true, force: true }); }
  }
});

test('2.8 EmbeddedPi: a threshold compaction summarizes on the configured fast model; the next turn stays on the parent', { timeout: 60_000 }, async () => {
  const f = await fixture(400_000, 60_000);
  const diagnostics: PiDiagnostic[] = [];
  let session: PiSession | undefined;
  try {
    const bundle = loadBundle();
    const transcriptPath = join(f.directory, 'history.jsonl');
    session = await new EmbeddedPi({ provider: 'cmp', model: 'astra', modelRuntime: f.runtime, thinkingLevel: 'high', compaction: FAST }).open({ transcriptPath, workingDirectory: f.directory, bundle,
      callbacks: {
        discover: async () => ({ devices: [], observations: [] }), diagnostic: event => { diagnostics.push(event); },
        execute: async () => { throw new Error('No execution in this fixture.'); },
        requestInput: async () => { throw new Error('No user question.'); }, complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {},
      } });
    const context = () => ({ conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Work.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
    // Pi keeps the most recent 20000 estimated tokens; each prompt is larger than that so the first one is summarized.
    f.replies.push({ text: 'first' });
    await session.prompt('first ' + 'context '.repeat(12_000), context());
    f.replies.push({ text: 'second', totalTokens: 50_000 });
    await session.prompt('second ' + 'context '.repeat(12_000), context());
    f.replies.push({ text: 'third' });
    await session.prompt('third', context());
    // A split turn is summarized in two calls (history and turn prefix); both go to the fast model.
    const summaries = f.calls.filter(call => call.summary);
    assert.ok(summaries.length >= 1 && summaries.every(call => call.model === 'luna' && call.reasoning === 'medium'), JSON.stringify(summaries));
    const parents = f.calls.filter(call => !call.summary);
    assert.equal(parents.length, 3);
    assert.ok(parents.every(call => call.model === 'astra' && call.reasoning === 'high'), JSON.stringify(parents));
    const entry = readFileSync(transcriptPath, 'utf8').trim().split('\n').map(line => JSON.parse(line)).find(line => line.type === 'compaction');
    assert.equal(entry?.details?.aimo, 1); assert.equal(entry?.fromHook, true); assert.match(entry?.summary ?? '', /summary by luna/);
    const observed = diagnostics.filter(event => event.kind === 'compaction') as CompactionObservation[];
    assert.equal(observed.length, 1);
    assert.deepEqual({ model: observed[0]!.model, effort: observed[0]!.effort, fallback: observed[0]!.fallback, outcome: observed[0]!.outcome, reason: observed[0]!.reason, total: observed[0]!.usage?.totalTokens },
      { model: 'luna', effort: 'medium', fallback: false, outcome: 'succeeded', reason: 'threshold', total: 150 });
    // The compaction call is not a parent request: it is absent from request coverage and model turns.
    assert.equal(diagnostics.filter(event => event.kind === 'request_start').length, 3);
    assert.equal(diagnostics.filter(event => event.kind === 'model').length, 3);
  } finally { await session?.abort(); session?.dispose(); rmSync(f.directory, { recursive: true, force: true }); }
});

function splitEvent(signal = new AbortController().signal): Parameters<ReturnType<typeof createCompactionHooks>['beforeCompact']>[0] {
  return { type: 'session_before_compact', reason: 'manual', signal, branchEntries: [], preparation: {
    firstKeptEntryId: id(), messagesToSummarize: [{ role: 'user', content: 'history', timestamp: 1 }],
    turnPrefixMessages: [{ role: 'user', content: 'prefix', timestamp: 2 }], isSplitTurn: true, tokensBefore: 100,
    fileOps: { read: new Set(), written: new Set(), edited: new Set() }, settings: { enabled: true, reserveTokens: 16384, keepRecentTokens: 100 },
  } };
}

test('credential refresh is bounded by cancellation and the compaction deadline', async () => {
  const f = await fixture();
  try {
    for (const abort of [true, false]) {
      const controller = new AbortController(); let calls = 0;
      const hooks = createCompactionHooks({ setting: FAST, runtime: { getModel: (p, m) => f.runtime.getModel(p, m), getAuth: () => new Promise(() => {}) },
        compact: async () => { calls++; throw new Error('must not summarize'); }, estimateTokens, timeoutMs: 20, parent: () => ({}), observe() {} });
      const result = hooks.beforeCompact(splitEvent(controller.signal));
      if (abort) controller.abort();
      let timer: ReturnType<typeof setTimeout>;
      const actual = await Promise.race([result, new Promise(resolve => { timer = setTimeout(() => resolve('hung'), 150); })]);
      clearTimeout(timer!);
      assert.deepEqual(actual, abort ? { cancel: true } : undefined);
      assert.equal(calls, 0);
    }
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});

test('split compaction records the first request usage even when the prefix request fails', async () => {
  const f = await fixture(); const observations: CompactionObservation[] = []; let calls = 0;
  try {
    const hooks = createCompactionHooks({ setting: FAST, runtime: f.runtime, compact, estimateTokens, parent: () => ({}), observe: o => observations.push(o),
      streamFn: () => () => {
        const stream = createAssistantMessageEventStream();
        const m = message('luna', [{ type: 'text', text: 'summary' }], ++calls === 1 ? 'stop' : 'error', calls === 1 ? 150 : 0, 'prefix failed');
        if (m.stopReason === 'error') stream.push({ type: 'error', reason: 'error', error: m });
        else stream.push({ type: 'done', reason: 'stop', message: m });
        return stream;
      } });
    assert.equal(await hooks.beforeCompact(splitEvent()), undefined);
    assert.equal(calls, 2);
    assert.equal(observations.filter(o => o.outcome === 'succeeded').length, 1);
    assert.equal(observations.reduce((sum, o) => sum + (o.usage?.totalTokens ?? 0), 0), 150);
  } finally { rmSync(f.directory, { recursive: true, force: true }); }
});

test('EmbeddedPi excludes SDK default and fallback summaries from parent request instrumentation', { timeout: 60_000 }, async () => {
  for (const setting of ['parent', FAST] as const) {
    const f = await fixture(400_000, 60_000); const diagnostics: PiDiagnostic[] = []; let session: PiSession | undefined;
    try {
      f.fast.behavior = 'error';
      const bundle = loadBundle();
      session = await new EmbeddedPi({ provider: 'cmp', model: 'astra', modelRuntime: f.runtime, compaction: setting }).open({
        transcriptPath: join(f.directory, 'history.jsonl'), workingDirectory: f.directory, bundle,
        callbacks: { discover: async () => ({}), diagnostic: event => diagnostics.push(event), execute: async () => ({}), requestInput: async () => [], complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {} },
      });
      const context = { conversationId: id(), runId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Work.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } };
      f.replies.push({ text: 'first' }); await session.prompt('first ' + 'context '.repeat(12_000), context);
      f.replies.push({ text: 'second', totalTokens: 50_000 }); await session.prompt('second ' + 'context '.repeat(12_000), context);
      await session.continue!('after compaction');
      assert.ok(f.calls.some(call => call.summary && call.model === 'astra'));
      const parents = f.calls.filter(call => !call.summary).length;
      assert.equal(diagnostics.filter(event => event.kind === 'request_start').length, parents);
      assert.equal(diagnostics.filter(event => event.kind === 'model').length, parents);
      assert.ok(diagnostics.some(event => event.kind === 'compaction' && event.model === 'astra' && event.usage?.totalTokens === 150));
    } finally { await session?.abort(); session?.dispose(); rmSync(f.directory, { recursive: true, force: true }); }
  }
});
