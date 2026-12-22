// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';
/**
 * Property tests for `aimo-harness-orchestration` H1, H4 and H8 (task 1.5, rewritten 2026-09-24: no token limit;
 * H2 deleted, H3 lives in apps/cloud/test/harness-properties.test.ts because it is a Cloud configuration loader).
 * See that change's design.md "PBT 属性". Every property runs a seeded Park–Miller generator so a failure
 * reproduces from the seed in its message. H1/H8 drive the orchestrator with a scripted runner; H4 and the
 * compaction half of H8 drive the real Pi SDK worker runner against an in-process provider (no network).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { AgentOrchestrator, MemoryTaskStore, OrchestrationError, terminal } from '../src/core/index.js';
import type { OrchestratorLimits, RunnerEvent, TaskRecord, TaskScope, TaskUsage, WorkerRunner } from '../src/core/index.js';
import { PiWorkerRunner } from '../src/pi/index.js';

/** Park–Miller minimal standard generator; the first draws of a small seed are tiny, so a few are discarded. */
function random(seed: number) {
  let state = seed % 2147483647 || 1;
  const next = () => (state = state * 16807 % 2147483647) / 2147483647;
  for (let index = 0; index < 4; index++) next();
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!, chance: (p: number) => next() < p };
}
type Rng = ReturnType<typeof random>;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const model = { provider: 'usage-props', id: 'worker' }, policy = { allowed: [model], serviceFastModel: model, revision: 'usage-props-v1' };
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const eventually = async (check: () => boolean, message: string, ms = 10_000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() >= end) throw new Error(message); await sleep(2); } };
const scopeOf = (runId: string): TaskScope => ({ principalId: 'owner-' + runId.slice(-1), projectId: 'project', conversationId: 'conversation-' + runId, runId });
/** Usage far beyond every former limit (runTokens 128000, hardRunTokens 1280000, reservation 16000). */
function hugeUsage(rng: Rng): TaskUsage {
  const size = () => rng.pick([0, 1, 1000, 16_001, 128_001, 1_280_001, 50_000_000, 2 ** 40 + rng.int(1000)]);
  return { input: size(), output: size(), cacheRead: size(), cacheWrite: size(), cost: rng.chance(.2) ? null : rng.next() * 1000 };
}

// ---------------------------------------------------------------------------------------------------------------
// H1 — no usage, however large, ever refuses, pauses or stops dispatch, a request or an in-flight task; only the
// concurrency/queue limits (and configured deadlines) refuse or queue work.
// ---------------------------------------------------------------------------------------------------------------

test('H1: arbitrarily large usage never refuses, pauses or stops dispatch, requests or running siblings; only queue limits refuse (property)', { timeout: 120_000 }, async () => {
  let refusals = 0, maxUsage = 0;
  for (const seed of [1, 7, 42, 313, 2024, 31337, 65521, 99991]) {
    const rng = random(seed);
    const limits: Partial<OrchestratorLimits> = { concurrent: 1 + rng.int(5), perRun: 1 + rng.int(3), perPrincipal: 1 + rng.int(6), perProvider: 1 + rng.int(6), queued: 2 + rng.int(12), perRunQueued: 1 + rng.int(8),
      // Legacy token fields are accepted and ignored; they must not become limits again.
      ...{ runTokens: 1000, hardRunTokens: 2000, reservationTokens: 16000 } as object };
    const store = new MemoryTaskStore(), requestErrors: string[] = [];
    const runner: WorkerRunner = { run: async (task, signal, emit) => {
      const requests = 1 + rng.int(6);
      for (let index = 0; index < requests; index++) {
        if (signal.aborted) break;
        try { emit({ type: 'model-start', projectedTokens: rng.pick([0, 128_001, 10 ** 12]) }); }
        catch (error) { requestErrors.push(`${task.id}: ${(error as Error).message}`); break; }
        await sleep(rng.int(3));
        const usage = hugeUsage(rng); maxUsage = Math.max(maxUsage, usage.input + usage.output + usage.cacheRead + usage.cacheWrite);
        emit({ type: 'model-end', usage, budgetTokens: rng.chance(.5) ? usage.input * 50 : undefined, budgetWeights: { input: 1, output: 50, cacheRead: 3, cacheWrite: 7, source: 'model-price' } });
      }
      return { text: 'done ' + task.id };
    } };
    const manager = new AgentOrchestrator({ store, runner, id: randomUUID, hash, limits });
    try {
      const runs = ['run-a', 'run-b', 'run-c'].slice(0, 1 + rng.int(3));
      for (let round = 0; round < 24; round++) {
        const runId = rng.pick(runs), scope = scopeOf(runId), size = 1 + rng.int(4);
        // Oracle: admission refuses only when the global or per-run queue would overflow.
        const queued = store.listLive().filter(task => task.state === 'queued');
        const overflow = queued.length + size > manager.limits.queued || queued.filter(task => task.scope.runId === runId).length + size > manager.limits.perRunQueued;
        const capacity = manager.capacity(scope);
        assert.equal(capacity.admits, queued.length < manager.limits.queued && queued.filter(task => task.scope.runId === runId).length < manager.limits.perRunQueued, `seed ${seed} round ${round}: capacity depends on something other than the queue`);
        try {
          manager.submit(scope, `call-${round}`, Array.from({ length: size }, (_, index) => ({ instruction: `task ${round}.${index}`, inputRefs: [] })), policy);
          assert.equal(overflow, false, `seed ${seed} round ${round}: admitted beyond the queue limits`);
        } catch (error) {
          refusals++;
          assert.ok(error instanceof OrchestrationError, String(error));
          assert.equal(error.code, 'worker_queue_full', `seed ${seed} round ${round}: refused with ${error.code}`);
          assert.equal(overflow, true, `seed ${seed} round ${round}: refused while the queue had room`);
        }
        await sleep(rng.int(4));
      }
      await eventually(() => store.list().every(task => terminal(task.state)), `seed ${seed}: tasks never finished`);
      await manager.settled();
      assert.deepEqual(requestErrors, [], `seed ${seed}: a request was refused`);
      for (const task of store.list()) {
        assert.equal(task.state, 'succeeded', `seed ${seed}: task ${task.id} ended ${task.state}/${task.failureCode}`);
        assert.equal(task.failureCode, undefined, `seed ${seed}: task ${task.id} carries ${task.failureCode}`);
        assert.doesNotMatch(JSON.stringify(task), /budget_exhausted|budget_paused|pause_for_user/, `seed ${seed}: token-limit trace on ${task.id}`);
      }
      for (const runId of runs) assert.equal(manager.usage(scopeOf(runId)).limit, null, `seed ${seed}: a token limit reappeared`);
    } finally { manager.shutdown(); await manager.settled(); }
  }
  assert.ok(refusals > 0, 'the generator never overflowed a queue');
  assert.ok(maxUsage > 1_280_000, 'the generator never exceeded the former hard limit');
});

// ---------------------------------------------------------------------------------------------------------------
// H8 — recorded usage equals the sum of reported usage; cancellation, restart and late reports neither double
// count nor lose any of it.
// ---------------------------------------------------------------------------------------------------------------

interface Ledger { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; unpriced: boolean; equivalent: number }
const emptyLedger = (): Ledger => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: false, equivalent: 0 });

test('H8: recorded usage equals the reported usage ledger across cancellation, late reports, duplicate submission and restart (property)', { timeout: 120_000 }, async () => {
  let late = 0, restarts = 0, cancels = 0;
  for (const seed of [3, 11, 59, 173, 811, 4093, 16381, 70001]) {
    const rng = random(seed), store = new MemoryTaskStore(), ledgers = new Map<string, Ledger>();
    const releases: (() => void)[] = [];
    let draining = false;
    const runner: WorkerRunner = { run: async (task, signal, emit) => {
      const ledger = ledgers.get(task.id) ?? emptyLedger(); ledgers.set(task.id, ledger);
      const report = () => {
        const usage: TaskUsage = { input: rng.int(5000), output: rng.int(2000), cacheRead: rng.int(40_000), cacheWrite: rng.int(3000), cost: rng.chance(.15) ? null : Math.round(rng.next() * 1e6) / 1e6 };
        const weighted = rng.chance(.6) ? Math.ceil(usage.input + usage.output * 4 + usage.cacheRead * 0.1 + usage.cacheWrite * 1.25) : undefined;
        emit({ type: 'model-end', usage, ...(weighted !== undefined ? { budgetTokens: weighted } : {}) });
        ledger.input += usage.input; ledger.output += usage.output; ledger.cacheRead += usage.cacheRead; ledger.cacheWrite += usage.cacheWrite;
        if (usage.cost === null) ledger.unpriced = true; else ledger.cost += usage.cost;
        ledger.equivalent += weighted ?? usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
      };
      const before = 1 + rng.int(4);
      for (let index = 0; index < before; index++) { try { emit({ type: 'model-start' }); } catch { break; } report(); await tick(); }
      // Some tasks keep going until they are cancelled; their provider then reports usage after the abort (late).
      if (rng.chance(.5)) {
        await new Promise<void>(resolve => { releases.push(resolve); if (signal.aborted || draining) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true }); });
        if (signal.aborted) { const count = rng.int(3); for (let index = 0; index < count; index++) { report(); late++; } }
      }
      return { text: 'done' };
    } };
    const options = { store, runner, id: randomUUID, hash, limits: { concurrent: 64, perRun: 64, perPrincipal: 64, perProvider: 64, queued: 256, perRunQueued: 256 } };
    let manager = new AgentOrchestrator(options);
    const scopes = [scopeOf('run-x'), scopeOf('run-y')];
    try {
      for (let round = 0; round < 10; round++) {
        const scope = rng.pick(scopes), key = `call-${rng.int(6)}`, size = 1 + rng.int(3);
        const inputs = Array.from({ length: size }, (_, index) => ({ instruction: `${key} task ${index}`, inputRefs: [] }));
        try { manager.submit(scope, key, inputs, policy); } catch (error) { assert.ok(error instanceof OrchestrationError && ['worker_submission_conflict', 'worker_admission_closed'].includes(error.code), String(error)); }
        await sleep(rng.int(3));
        const live = store.listLive().filter(task => task.state === 'running');
        if (live.length && rng.chance(.4)) { const victim = rng.pick(live); manager.cancel(victim.scope, victim.id); cancels++; }
        if (rng.chance(.15)) {
          // Restart: the old process stops (its in-flight sessions abort and may still report), a new one takes over.
          manager.shutdown(); restarts++;
          await manager.settled();
          manager = new AgentOrchestrator(options);
          for (const scope of scopes) manager.reopenRun(scope);
        }
      }
      draining = true; for (const release of releases) release();
      await eventually(() => store.list().every(task => terminal(task.state)), `seed ${seed}: tasks never finished`);
      await manager.settled();
      await eventually(() => store.list().every(task => terminal(task.state)), `seed ${seed}: tasks never finished`);
      for (const task of store.list()) {
        const ledger = ledgers.get(task.id) ?? emptyLedger(), where = `seed ${seed} task ${task.id} (${task.state})`;
        assert.deepEqual([task.usage.input, task.usage.output, task.usage.cacheRead, task.usage.cacheWrite], [ledger.input, ledger.output, ledger.cacheRead, ledger.cacheWrite], `${where}: raw usage differs from the reported ledger`);
        assert.equal(task.priceIncomplete, ledger.unpriced, where);
        if (ledger.unpriced) assert.equal(task.usage.cost, null, where);
        else if (ledger.cost > 0) assert.ok(Math.abs((task.usage.cost ?? 0) - ledger.cost) < 1e-6, `${where}: cost ${task.usage.cost} vs ${ledger.cost}`);
        assert.equal(task.budgetTokens ?? 0, ledger.equivalent, `${where}: input-equivalent differs`);
      }
      // A fresh process reads the same totals: nothing is lost or counted twice by restart.
      const reread = new AgentOrchestrator(options);
      for (const scope of scopes) {
        const tasks = store.listScope(scope), total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        for (const task of tasks) { const ledger = ledgers.get(task.id) ?? emptyLedger(); for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += ledger[key]; }
        assert.deepEqual(reread.usage(scope).tokens, total, `seed ${seed}: run usage after restart`);
        assert.deepEqual(manager.usage(scope).tokens, total, `seed ${seed}: run usage`);
      }
      reread.shutdown();
    } finally { draining = true; for (const release of releases) release(); manager.shutdown(); await manager.settled(); }
  }
  assert.ok(late > 0 && restarts > 0 && cancels > 0, `generator coverage late=${late} restarts=${restarts} cancels=${cancels}`);
});

// ---------------------------------------------------------------------------------------------------------------
// Real Pi SDK runner harness for H4 and the compaction half of H8.
// ---------------------------------------------------------------------------------------------------------------

const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
interface Price { input: number; output: number; cacheRead: number; cacheWrite: number }
function pricedTable(rng: Rng): { price: Price; valid: boolean } {
  if (rng.chance(.3)) {
    const bad = rng.pick<Price>([{ input: 0, output: 5, cacheRead: 1, cacheWrite: 2 }, { input: -1, output: 5, cacheRead: 1, cacheWrite: 2 },
      { input: 2, output: -3, cacheRead: 1, cacheWrite: 2 }, { input: 2, output: 3, cacheRead: -0.5, cacheWrite: 2 }, { input: NaN, output: 1, cacheRead: 1, cacheWrite: 1 },
      { input: 2, output: Infinity, cacheRead: 1, cacheWrite: 1 }, { ...zeroCost }]);
    return { price: bad, valid: false };
  }
  const input = 0.01 + rng.next() * 10;
  // Ratios above 1 on purpose: output and cache writes routinely cost more than input.
  return { price: { input, output: input * rng.pick([1, 1.5, 4, 5, 8, 15]) * (0.5 + rng.next()), cacheRead: input * rng.pick([0, 0.1, 0.25, 1, 2.5]), cacheWrite: input * rng.pick([1, 1.25, 2, 3.75]) }, valid: true };
}

test('H4: input-equivalent usage is the price-normalized weighted sum rounded up per request, equals raw usage for invalid prices, and never changes raw usage or the outcome (property)', { timeout: 120_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-h4-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const rng = random(8675309), provider = 'usage-props-price';
  const cases = Array.from({ length: 36 }, (_, index) => ({ id: 'm' + index, ...pricedTable(rng),
    turns: Array.from({ length: 1 + rng.int(3) }, () => ({ input: rng.int(200_000), output: rng.int(30_000), cacheRead: rng.int(500_000), cacheWrite: rng.int(60_000) })) }));
  const byModel = new Map(cases.map(value => [value.id, value]));
  const served = new Map<string, number>();
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: cases.map(value => ({ id: value.id, name: value.id, reasoning: false, input: ['text'], cost: value.price, contextWindow: 10_000_000, maxTokens: 1024 })),
    streamSimple: selected => {
      const value = byModel.get(selected.id)!, turn = served.get(selected.id) ?? 0; served.set(selected.id, turn + 1);
      const usage = value.turns[turn]!, last = turn === value.turns.length - 1;
      const content = last ? [{ type: 'text' as const, text: 'priced result' }] : [{ type: 'toolCall' as const, id: 'read-' + turn, name: 'aimo_read_skill', arguments: { name: 'absent' } }];
      const message = { role: 'assistant' as const, content, api: 'openai-completions' as const, provider, model: selected.id, stopReason: last ? 'stop' as const : 'toolUse' as const, timestamp: Date.now(),
        usage: { ...usage, totalTokens: usage.input + usage.output + usage.cacheRead + usage.cacheWrite, cost: { ...zeroCost, total: 0.5 } } };
      const stream = createAssistantMessageEventStream(); queueMicrotask(() => { stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: message.stopReason, message }); }); return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'fixture:v1', skills: [], tools: [], context: 'priced task' }) });
  const allowed = cases.map(value => ({ provider, id: value.id }));
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash, validate: (_scope, _input, selected) => runner.validateModel(selected),
    limits: { concurrent: 4, perRun: 4, perPrincipal: 4, perProvider: 4, queued: 64, perRunQueued: 64 } });
  t.after(() => manager.shutdown());
  const scope = scopeOf('run-h4');
  const tasks = manager.submit(scope, 'priced', allowed.slice(0, 8).map(selected => ({ model: selected, instruction: 'price ' + selected.id, inputRefs: [] })), { allowed, revision: 'v1' });
  const rest = [8, 16, 24, 32].map(start => manager.submit(scope, 'priced-' + start, allowed.slice(start, start + 8).map(selected => ({ model: selected, instruction: 'price ' + selected.id, inputRefs: [] })), { allowed, revision: 'v1' }));
  const all = [...tasks, ...rest.flat()];
  const done = await manager.wait(scope, all.map(task => task.id), 'all', 30_000);
  let validSeen = 0, invalidSeen = 0;
  for (const task of done) {
    const value = byModel.get(task.resolvedModel.id)!, where = `case ${value.id} price ${JSON.stringify(value.price)}`;
    assert.equal(task.state, 'succeeded', `${where}: ${task.state}/${task.failureCode}`);
    const raw = value.turns.reduce((sum, turn) => ({ input: sum.input + turn.input, output: sum.output + turn.output, cacheRead: sum.cacheRead + turn.cacheRead, cacheWrite: sum.cacheWrite + turn.cacheWrite }), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    assert.deepEqual({ input: task.usage.input, output: task.usage.output, cacheRead: task.usage.cacheRead, cacheWrite: task.usage.cacheWrite }, raw, `${where}: raw usage changed`);
    const valid = value.valid, weights = valid ? { input: 1, output: value.price.output / value.price.input, cacheRead: value.price.cacheRead / value.price.input, cacheWrite: value.price.cacheWrite / value.price.input } : { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };
    assert.deepEqual(task.budgetWeights, { ...weights, source: valid ? 'model-price' : 'unknown-conservative' }, `${where}: weights`);
    const expected = value.turns.reduce((sum, turn) => sum + Math.ceil(turn.input + turn.output * weights.output + turn.cacheRead * weights.cacheRead + turn.cacheWrite * weights.cacheWrite), 0);
    assert.equal(task.budgetTokens, expected, `${where}: input-equivalent ${task.budgetTokens}, expected ${expected}`);
    if (!valid) assert.equal(task.budgetTokens, raw.input + raw.output + raw.cacheRead + raw.cacheWrite, `${where}: invalid price must equal raw usage`);
    if (valid) validSeen++; else invalidSeen++;
  }
  assert.ok(validSeen > 10 && invalidSeen > 3, `coverage valid=${validSeen} invalid=${invalidSeen}`);
  // Display only: the run total is the sum of the per-task figures, and no limit is derived from it.
  const usage = manager.usage(scope);
  assert.equal(usage.inputEquivalent, done.reduce((sum, task) => sum + task.budgetTokens!, 0));
  assert.equal(usage.limit, null);
});

test('H8: usage of Pi compaction summary calls is recorded exactly once alongside the ordinary requests (property)', { timeout: 120_000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aimo-h8-compaction-')); t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const runtime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'usage-props-compaction', rng = random(271828);
  const reported = new Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number; summaries: number }>();
  const turns = new Map<string, number>();
  const skill = 'method body '.repeat(6000); // ~72 KB: two reads push the context past the compaction threshold.
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'].map(id => ({ id, name: id, reasoning: false, input: ['text'], cost: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25 }, contextWindow: 60_000, maxTokens: 1024 })),
    streamSimple: (selected, context) => {
      const ledger = reported.get(selected.id) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, summaries: 0 }; reported.set(selected.id, ledger);
      const summarizing = !getCurrentTools(context.messages)?.length;
      const turn = summarizing ? -1 : (turns.get(selected.id) ?? 0); if (!summarizing) turns.set(selected.id, turn + 1);
      const usage = summarizing ? { input: 20_000 + rng.int(5000), output: 200 + rng.int(300), cacheRead: 0, cacheWrite: 0 }
        : { input: turn >= 2 ? 45_000 + rng.int(5000) : 1000 + rng.int(20_000), output: 50 + rng.int(200), cacheRead: rng.int(3000), cacheWrite: rng.int(500) };
      ledger.input += usage.input; ledger.output += usage.output; ledger.cacheRead += usage.cacheRead; ledger.cacheWrite += usage.cacheWrite; if (summarizing) ledger.summaries++;
      const content = summarizing ? [{ type: 'text' as const, text: 'Summary of earlier work.' }]
        : turn < 2 ? [{ type: 'toolCall' as const, id: `read-${selected.id}-${turn}`, name: 'aimo_read_skill', arguments: { name: 'method' } }] : [{ type: 'text' as const, text: 'result' }];
      const stopReason = content[0]!.type === 'toolCall' ? 'toolUse' as const : 'stop' as const;
      const message = { role: 'assistant' as const, content, api: 'openai-completions' as const, provider, model: selected.id, stopReason, timestamp: Date.now(),
        usage: { ...usage, totalTokens: usage.input + usage.output + usage.cacheRead + usage.cacheWrite, cost: { ...zeroCost, total: 0.01 } } };
      const stream = createAssistantMessageEventStream(); queueMicrotask(() => { stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); }); return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const runner = new PiWorkerRunner({ runtime, environment: async () => ({ cwd, publicationHash: 'fixture:v1', context: 'long task', tools: [], skills: [{ name: 'method', description: 'Long method', content: skill, contentHash: 'sha256:method' }] }) });
  const allowed = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'].map(id => ({ provider, id }));
  const manager = new AgentOrchestrator({ store: new MemoryTaskStore(), runner, id: randomUUID, hash, validate: (_scope, _input, selected) => runner.validateModel(selected) });
  t.after(() => manager.shutdown());
  const scope = scopeOf('run-h8c');
  const tasks = manager.submit(scope, 'compaction', allowed.map(selected => ({ model: selected, instruction: 'Read the method twice, then answer.', inputRefs: [] })), { allowed, revision: 'v1' });
  const done = await manager.wait(scope, tasks.map(task => task.id), 'all', 30_000);
  let summaries = 0;
  for (const task of done) {
    const ledger = reported.get(task.resolvedModel.id)!;
    summaries += ledger.summaries;
    assert.deepEqual({ input: task.usage.input, output: task.usage.output, cacheRead: task.usage.cacheRead, cacheWrite: task.usage.cacheWrite },
      { input: ledger.input, output: ledger.output, cacheRead: ledger.cacheRead, cacheWrite: ledger.cacheWrite }, `task on ${task.resolvedModel.id}: recorded usage differs from every reported request (${ledger.summaries} summaries)`);
  }
  assert.ok(summaries > 0, 'no compaction summary call happened; the fixture no longer exercises compaction');
});
