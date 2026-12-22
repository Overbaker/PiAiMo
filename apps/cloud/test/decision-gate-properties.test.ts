// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Property tests for `aimo-typed-decision-gates` G1, G2 (task 1.3) and G6, G7 (task 2.1a); see that change's
 * design.md "PBT 属性". Every property runs a seeded generator (Park–Miller), so a failure reproduces from the
 * seed named in its message. The Jev adapter is driven through an injected `fetch`, the gate guard through arbitrary
 * ports, and the `worker_stop` gate through the real `CloudSubagents` bridge and orchestrator with a scripted
 * worker runner in place of Pi (no model is called).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OrchestrationError, modelKey, workerStopReason } from '@aimo/agent-orchestrator';
import type { ModelRef, TaskRecord, WorkerModelPolicy, WorkerOutput, WorkerStopReason } from '@aimo/agent-orchestrator';
import type { Actor } from '../src/auth.js';
import { createJevPort, parseDecisionsConfiguration, resolveDecisions } from '../src/decisions/jev.js';
import { consultGate, type DecisionAnswer, type DecisionGateName, type DecisionPort, type GateOutcome, type GateSettings } from '../src/subagents/decision-gates.js';
import { WORKER_STOP_OPTIONS, type WorkerStopAction, type WorkerStopOption } from '../src/subagents/bridge.js';
import { runPackages, taskPackage } from '../src/subagents/work-packages.js';
import { runWorkerTasks } from '../src/subagents/policy-projection.js';
import { DesignResourceGraph } from '../src/design-workflows/resource-graph.js';
import { LINK_PURPOSES } from '../src/design-workflows/intent-links.js';
import type { RunRecord } from '../src/records.js';
import { CloudError, Store, id, now } from '../src/store.js';
import { Bridge, deferred, eventually, random, runRecord, sleep, waitAbort, type Rng, type Script } from './worker-property-fixture.js';

const validConfidence = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

// ---------------------------------------------------------------------------------------------------------------
// G1 — every call returns a listed option within the timeout; a malformed confidence never authorizes a result.
// ---------------------------------------------------------------------------------------------------------------

const MALFORMED_CONFIDENCE: readonly unknown[] = [NaN, undefined, null, -0.01, 1.0001, Infinity, -Infinity, '0.99', '1', {}, [0.95], true];
type PortBehaviour = { kind: 'answer'; delay: number | 'sync' | 'never'; answer: DecisionAnswer } | { kind: 'throw' } | { kind: 'reject'; delay: number };

function portFor(behaviour: PortBehaviour): DecisionPort {
  return () => {
    if (behaviour.kind === 'throw') throw new Error('port exploded');
    if (behaviour.kind === 'reject') return sleep(behaviour.delay).then(() => { throw new Error('port rejected'); });
    if (behaviour.delay === 'never') return new Promise<DecisionAnswer>(() => {});
    if (behaviour.delay === 'sync') return Promise.resolve(behaviour.answer);
    const delay = behaviour.delay;
    return sleep(delay).then(() => behaviour.answer);
  };
}

test('G1: consultGate always returns a listed option within its timeout, and a malformed confidence never authorizes a non-fallback result (property)', async () => {
  const timeoutMs = 25, slackMs = 400;
  for (const seed of [3, 17, 29, 101, 257, 4099]) {
    const rng = random(seed);
    const cases = Array.from({ length: 160 }, (_, index) => {
      const options = rng.shuffle(['resume', 'retry_fresh', 'report_to_parent', 'fast', 'strong', 'reference']).slice(0, 1 + rng.int(4));
      const fallback = rng.pick(options);
      const threshold = rng.pick([0.5, 0.85, 0.99, 1]);
      const confidence = rng.chance(.45) ? rng.pick(MALFORMED_CONFIDENCE) : rng.pick([rng.next(), threshold, 1, 0, Math.min(1, threshold + rng.next() * (1 - threshold))]);
      const option = rng.chance(.7) ? rng.pick(options) : rng.pick(['not_listed', options[0]!.toUpperCase(), ' ' + options[0], 7, null, undefined, { option: options[0] }]);
      const answer: DecisionAnswer = { option, confidence, ...(rng.chance(.12) ? { fallback: true, reason: rng.pick(['timeout', 'bogus', undefined]) } : {}) };
      const roll = rng.int(10);
      const behaviour: PortBehaviour = roll === 0 ? { kind: 'throw' } : roll === 1 ? { kind: 'reject', delay: rng.int(10) }
        : { kind: 'answer', answer, delay: roll === 2 ? 'never' : roll === 3 ? timeoutMs * 4 + rng.int(40) : rng.chance(.5) ? 'sync' : rng.int(8) };
      return { index, options, fallback, threshold, answer, behaviour };
    });
    // Run concurrently in small batches: each call must settle on its own deadline, not on its neighbours'.
    for (let start = 0; start < cases.length; start += 40) {
      await Promise.all(cases.slice(start, start + 40).map(async value => {
        const settings: GateSettings = { threshold: value.threshold, timeoutMs };
        const began = Date.now();
        const outcome = await consultGate(portFor(value.behaviour), 'worker_stop', { stopReason: 'no_result' }, value.options, value.fallback, settings);
        const elapsed = Date.now() - began, where = `seed ${seed} case ${value.index} ${JSON.stringify(value.behaviour)}`;
        assert.ok(value.options.includes(outcome.option), `${where}: option ${String(outcome.option)} is not listed`);
        assert.ok(elapsed <= timeoutMs + slackMs, `${where}: returned after ${elapsed} ms`);
        assert.ok(outcome.latencyMs <= timeoutMs + slackMs, `${where}: latency ${outcome.latencyMs}`);
        assert.equal(outcome.fallback, !!outcome.reason, `${where}: fallback flag and reason disagree`);
        if (outcome.fallback) assert.equal(outcome.option, value.fallback, `${where}: a fallback applied another option`);
        const answered = value.behaviour.kind === 'answer' && (value.behaviour.delay === 'sync' || typeof value.behaviour.delay === 'number' && value.behaviour.delay < timeoutMs);
        if (!validConfidence(value.answer.confidence)) assert.equal(outcome.fallback, true, `${where}: malformed confidence ${String(value.answer.confidence)} authorized ${outcome.option}`);
        if (!outcome.fallback) {
          assert.ok(answered, `${where}: a late, failed or missing answer authorized a result`);
          assert.equal(outcome.option, value.answer.option);
          assert.ok(validConfidence(outcome.confidence) && outcome.confidence >= value.threshold, `${where}: accepted confidence ${String(outcome.confidence)}`);
        }
        if (value.behaviour.kind === 'answer' && value.behaviour.delay === 'never') assert.equal(outcome.reason, 'timeout', where);
      }));
    }
  }
});

test('G1: the Jev port returns within its own timeout and discards a late response, whatever the transport does (property)', async () => {
  const configuration = parseDecisionsConfiguration({ endpoint: 'http://127.0.0.1:9/api/alpha/decisions', timeoutMs: 50, threshold: 0.85 });
  for (const seed of [5, 71, 919]) {
    const rng = random(seed);
    await Promise.all(Array.from({ length: 40 }, async (_, index) => {
      const lateMs = 120 + rng.int(200), options = ['fast', 'strong'];
      let aborted = false, bodyRead = false;
      const fetcher = (async (_url: unknown, init: RequestInit) => {
        init.signal?.addEventListener('abort', () => { aborted = true; }, { once: true });
        if (rng.chance(.5)) {
          // Headers arrive late: the request is aborted and its answer never read.
          await new Promise<void>((resolve, reject) => { const timer = setTimeout(resolve, lateMs); init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')); }, { once: true }); });
        }
        // Headers in time, body late (a slow stream): the race still settles on the deadline.
        return { ok: true, text: async () => { await sleep(lateMs); bodyRead = true; return JSON.stringify({ answers: { routing: { type: 'choice', choice: 'fast', confidence: 0.99 } } }); } } as unknown as Response;
      }) as typeof fetch;
      const port = createJevPort(configuration, 'test-key', fetcher);
      const began = Date.now(); const answer = await port('routing', { kind: 'code' }, options); const elapsed = Date.now() - began;
      const where = `seed ${seed} case ${index}`;
      assert.ok(elapsed < 50 + 400, `${where}: returned after ${elapsed} ms`);
      assert.deepEqual({ fallback: answer.fallback, reason: answer.reason, option: answer.option }, { fallback: true, reason: 'timeout', option: null }, where);
      assert.ok(aborted, `${where}: the late request was not aborted`);
      await sleep(lateMs + 20);
      assert.equal(answer.option, null, `${where}: a late body changed the returned answer`);
      void bodyRead;
    }));
  }
});

// ---------------------------------------------------------------------------------------------------------------
// G2 — fallback exactly when disabled, unavailable, timed out, invalid or low-confidence; never otherwise.
// ---------------------------------------------------------------------------------------------------------------

type Network = 'ok' | 'http_error' | 'reject' | 'late';
type Body = 'valid' | 'not_json' | 'no_answers' | 'wrong_type' | 'other_gate' | 'huge' | 'array';
interface JevCase { gate: DecisionGateName; enabled: boolean; options: string[]; network: Network; status: number; body: Body; choice: unknown; confidence: unknown; threshold: number }

function jevCase(rng: Rng): JevCase {
  const gate = rng.pick<DecisionGateName>(['worker_stop', 'routing', 'link_purpose']);
  const pool = gate === 'worker_stop' ? [...WORKER_STOP_OPTIONS] : gate === 'routing' ? ['fast', 'strong'] : [...LINK_PURPOSES];
  const options = rng.chance(.05) ? [] : rng.shuffle(pool).slice(0, 1 + rng.int(pool.length));
  const threshold = rng.pick([0.5, 0.85, 0.95]);
  const choice = rng.chance(.7) && options.length ? rng.pick(options) : rng.pick(['resume', 'strong', 'unspecified', 'not_an_option', 3, null, undefined]);
  const confidence = rng.chance(.3) ? rng.pick(MALFORMED_CONFIDENCE) : rng.chance(.5) ? threshold + (1 - threshold) * rng.next() : threshold * rng.next();
  return { gate, enabled: !rng.chance(.12), options, network: rng.pick<Network>(['ok', 'ok', 'ok', 'ok', 'http_error', 'reject', 'late']), status: rng.pick([400, 401, 429, 500, 502]),
    body: rng.pick<Body>(['valid', 'valid', 'valid', 'valid', 'not_json', 'no_answers', 'wrong_type', 'other_gate', 'huge', 'array']), choice, confidence, threshold };
}
/** The independent oracle: which reason, if any, must make the adapter fall back. */
function expectedReason(value: JevCase): string | undefined {
  if (!value.enabled) return 'gate_unavailable';
  if (!value.options.length) return 'invalid_option';
  if (value.network === 'late') return 'timeout';
  if (value.network === 'reject' || value.network === 'http_error') return 'gate_failed';
  if (value.body !== 'valid') return 'invalid_option';
  if (typeof value.choice !== 'string' || !value.options.includes(value.choice)) return 'invalid_option';
  if (!validConfidence(value.confidence) || value.confidence < value.threshold) return 'low_confidence';
  return undefined;
}
function responseText(value: JevCase): string {
  const answer = { type: value.body === 'wrong_type' ? 'score' : 'choice', choice: value.choice, probabilities: {}, confidence: value.confidence };
  switch (value.body) {
    case 'not_json': return '{"answers": {';
    case 'no_answers': return JSON.stringify({ model: 'typesafe/jev-1.13', usage: {} });
    case 'other_gate': return JSON.stringify({ answers: { [value.gate === 'routing' ? 'worker_stop' : 'routing']: answer } });
    case 'huge': return JSON.stringify({ answers: { [value.gate]: answer }, padding: 'x'.repeat(70_000) });
    case 'array': return JSON.stringify([{ answers: { [value.gate]: answer } }]);
    default: return JSON.stringify({ model: 'typesafe/jev-1.13-20260917', answers: { [value.gate]: answer }, usage: { input_tokens: 1 } });
  }
}

test('G2: the Jev adapter and the gate guard fall back exactly on disabled, unavailable, timeout, invalid or low-confidence answers (property)', async () => {
  const reasons = new Set<string>();
  for (const seed of [7, 13, 211, 3001, 65537]) {
    const rng = random(seed);
    const cases = Array.from({ length: 90 }, () => jevCase(rng));
    for (let start = 0; start < cases.length; start += 30) {
      await Promise.all(cases.slice(start, start + 30).map(async (value, offset) => {
        const where = `seed ${seed} case ${start + offset} ${JSON.stringify(value)}`;
        const configuration = parseDecisionsConfiguration({ endpoint: 'http://127.0.0.1:9/api/alpha/decisions', timeoutMs: 50,
          gates: { [value.gate]: { enabled: value.enabled, threshold: value.threshold } } });
        let calls = 0;
        const fetcher = (async (_url: unknown, init: RequestInit) => {
          calls++;
          if (value.network === 'reject') throw new TypeError('fetch failed');
          if (value.network === 'late') await new Promise<void>((resolve, reject) => { const timer = setTimeout(resolve, 200); init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')); }, { once: true }); });
          return new Response(responseText(value), { status: value.network === 'http_error' ? value.status : 200, headers: { 'content-type': 'application/json' } });
        }) as typeof fetch;
        const port = createJevPort(configuration, 'test-key', fetcher);
        const reason = expectedReason(value); reasons.add(reason ?? 'applied');
        const answer = await port(value.gate, { title: 'x' }, value.options);
        assert.equal(answer.fallback, !!reason, `${where}: adapter fallback ${answer.fallback} (reason ${answer.reason}), expected ${reason ?? 'none'}`);
        assert.equal(answer.reason, reason, where);
        if (reason) assert.equal(answer.option, null, where);
        else { assert.equal(answer.option, value.choice, where); assert.equal(answer.confidence, value.confidence, where); }
        if (!value.enabled || !value.options.length) assert.equal(calls, 0, `${where}: a disabled gate or empty option list reached the network`);
        // The guard applies the same rule again and never turns a fallback into a result or the reverse.
        if (value.options.length) {
          const fallbackOption = value.options[value.options.length - 1]!;
          const outcome = await consultGate(port, value.gate, { title: 'x' }, value.options, fallbackOption);
          assert.equal(outcome.fallback, !!reason, `${where}: consultGate fallback ${outcome.fallback} (${outcome.reason})`);
          assert.equal(outcome.option, reason ? fallbackOption : value.choice, where);
        }
      }));
    }
  }
  for (const reason of ['applied', 'gate_unavailable', 'gate_failed', 'timeout', 'invalid_option', 'low_confidence']) assert.ok(reasons.has(reason), 'generator never produced ' + reason);
  // No port at all (disabled adapter: missing credentials or invalid override) always falls back as unavailable.
  const disabled = resolveDecisions({ AIMO_DECISIONS_CONFIG: join(tmpdir(), 'aimo-absent-' + id() + '.json') } as NodeJS.ProcessEnv);
  assert.equal(disabled.status, 'disabled'); assert.equal(disabled.reason, 'decisions_model_unavailable'); assert.equal(disabled.port, undefined);
  const rng = random(99);
  for (let index = 0; index < 50; index++) {
    const options: string[] = rng.shuffle(['a', 'b', 'c']).slice(0, 1 + rng.int(3)), fallbackOption: string = rng.pick(options);
    const outcome: GateOutcome = await consultGate(disabled.port, 'routing', {}, options, fallbackOption);
    assert.deepEqual([outcome.option, outcome.fallback, outcome.reason], [fallbackOption, true, 'gate_unavailable']);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Worker bridge harness for G6 / G7: the real CloudSubagents and orchestrator; a scripted runner replaces Pi.
// ---------------------------------------------------------------------------------------------------------------

const models: ModelRef[] = [{ provider: 'gate-props', id: 'fast' }, { provider: 'gate-props', id: 'strong' }];
const catalog = new Set(models.map(modelKey));
const policy: WorkerModelPolicy = { allowed: models, serviceFastModel: models[0], presets: { fast: { model: models[0]! }, strong: { model: models[1]! } }, revision: 'gate-props-v1' };
const STATE_KEYS = ['contextPercent', 'hasSavedCandidates', 'lastToolError', 'packageContinuations', 'savedCandidates', 'stopReason', 'turns'];
const STOP_REASONS: readonly WorkerStopReason[] = ['provider_error', 'timeout', 'context_overflow', 'turn_limit', 'no_result', 'execution_error'];
const stopped = (reason: WorkerStopReason, rng: Rng, marker: string): WorkerOutput => ({
  text: '', partial: true, ...(reason === 'no_result' ? {} : { failureCode: reason === 'execution_error' ? 'worker_execution_failed' : 'worker_model_failed' }),
  // Stop facts as a hostile runner might report them: free text, oversized and non-finite values must never leave the service.
  stop: { reason, turns: rng.pick([0, 3, 7.6, -2, 1e9]), lastToolError: rng.pick([null, 'target_stale', 'Bad Code ' + marker, 'x'.repeat(90), 'rhino_busy']), contextPercent: rng.pick([null, 42.4, 150, -5, NaN, Infinity]) },
});

/** Checks one worker_stop gate state against the design's whitelist of enumerated facts. */
function assertWhitelisted(state: Record<string, unknown>, where: string, marker: string): void {
  assert.deepEqual(Object.keys(state).sort(), STATE_KEYS, `${where}: gate state keys ${Object.keys(state).join(',')}`);
  assert.ok(STOP_REASONS.includes(state.stopReason as WorkerStopReason), `${where}: stopReason ${String(state.stopReason)}`);
  for (const key of ['turns', 'savedCandidates', 'packageContinuations']) assert.ok(Number.isSafeInteger(state[key]) && (state[key] as number) >= 0, `${where}: ${key}=${String(state[key])}`);
  assert.equal(typeof state.hasSavedCandidates, 'boolean', where);
  assert.ok(state.lastToolError === null || typeof state.lastToolError === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(state.lastToolError), `${where}: lastToolError ${String(state.lastToolError)}`);
  assert.ok(state.contextPercent === null || Number.isInteger(state.contextPercent) && (state.contextPercent as number) >= 0 && (state.contextPercent as number) <= 100, `${where}: contextPercent ${String(state.contextPercent)}`);
  assert.doesNotMatch(JSON.stringify(state), new RegExp(marker), `${where}: free text leaked into the gate state`);
}

// ---------------------------------------------------------------------------------------------------------------
// G7 — at most one worker_stop recovery per package; whitelisted state only; non-unexpected stops never consult.
// ---------------------------------------------------------------------------------------------------------------

type Ending = { kind: 'deliver' } | { kind: 'stop'; reason: WorkerStopReason } | { kind: 'mismatch' } | { kind: 'cancel' } | { kind: 'prep_error' };

test('G7: each package gets at most one worker_stop recovery, the gate sees only whitelisted facts, and cancellation, restart-like setup failures and model mismatch never consult it (property)', { timeout: 120_000 }, async () => {
  const seen = new Set<string>();
  for (const seed of [2, 19, 43, 311, 977, 1601, 8191, 12345]) {
    const rng = random(seed), marker = 'SECRET' + seed;
    const directory = mkdtempSync(join(tmpdir(), 'aimo-g7-')), store = new Store(directory, true), runId = 'run-g7-' + seed;
    store.put('run', runId, runRecord(runId));
    const endings = new Map<string, Ending>(), stopCalls: Record<string, unknown>[] = [];
    let bridge!: Bridge;
    const decide: DecisionPort = async (gate, state, options) => {
      if (gate === 'routing') return { option: 'fast', confidence: 0.99 };
      stopCalls.push(structuredClone(state));
      await sleep(rng.int(5));
      return { option: rng.pick(options), confidence: rng.chance(.8) ? 0.97 : rng.pick([0.2, NaN, undefined]) };
    };
    const script: Script = async (task, signal, emit) => {
      const ending: Ending = rng.pick<Ending>([{ kind: 'deliver' }, { kind: 'stop', reason: rng.pick(STOP_REASONS.filter(reason => reason !== 'timeout')) }, { kind: 'stop', reason: 'timeout' },
        { kind: 'stop', reason: rng.pick(STOP_REASONS) }, { kind: 'mismatch' }, { kind: 'cancel' }, { kind: 'prep_error' }]);
      endings.set(task.id, ending);
      await sleep(rng.int(4));
      switch (ending.kind) {
        case 'deliver': return { text: 'delivered ' + task.id };
        case 'prep_error': throw new OrchestrationError('worker_model_not_authenticated');
        case 'mismatch': emit({ type: 'model-end', observedModel: { provider: 'other', id: 'imposter' }, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: null } }); await waitAbort(signal); return { text: '', stop: { turns: 1, lastToolError: null, contextPercent: 3 } };
        case 'cancel': setTimeout(() => { try { bridge.workers.manager.cancel(task.scope, task.id); } catch { /* Already terminal. */ } }, rng.int(5)); await waitAbort(signal); return { text: '', stop: { turns: 1, lastToolError: null, contextPercent: 3 } };
        case 'stop':
          if (ending.reason === 'timeout') { await waitAbort(signal); return { text: '', stop: { turns: 2, lastToolError: null, contextPercent: 10 } }; }
          return stopped(ending.reason, rng, marker);
      }
    };
    bridge = await new Bridge(store, runId, decide, script, policy, catalog).open();
    try {
      const count = 2 + rng.int(7);
      const delegated = await bridge.delegate('delegate-' + seed, Array.from({ length: count }, (_, index) => ({ instruction: `Task ${index} ${marker} "free text" with instructions`, purpose: `Purpose ${marker} ${index}`, inputRefs: [] })));
      assert.equal(delegated.error, undefined, `seed ${seed}: delegate failed`);
      await eventually(() => bridge.settled(), `seed ${seed}: workers never settled`);
      await sleep(20);
      const tasks = bridge.tasks();
      const gateRecords = tasks.filter(task => store.get('decision_gate_call', runId + ':worker_stop:' + task.id));
      assert.equal(stopCalls.length, gateRecords.length, `seed ${seed}: ${stopCalls.length} gate calls for ${gateRecords.length} recorded outcomes`);
      stopCalls.forEach((state, index) => assertWhitelisted(state, `seed ${seed} call ${index}`, marker));
      for (const pkg of runPackages(store, runId)) {
        const members = pkg.taskIds.map(taskId => store.get<TaskRecord>('worker_task', taskId)!);
        assert.ok((pkg.stopRecoveries?.length ?? 0) <= 1, `seed ${seed}: package ${pkg.workPackageId} recovered ${pkg.stopRecoveries?.length} times`);
        assert.ok(members.filter(task => task.submissionKey.startsWith('worker_stop:')).length <= 1, `seed ${seed}: package ${pkg.workPackageId} has several recovery tasks`);
      }
      for (const task of tasks) {
        const where = `seed ${seed} task ${task.id} (${JSON.stringify(endings.get(task.id))}, ${task.state}/${task.failureCode})`;
        const reason = workerStopReason(task), gate = store.get('decision_gate_call', runId + ':worker_stop:' + task.id);
        const action = store.get<WorkerStopAction>('worker_stop_action', runId + ':' + task.id);
        const ending = endings.get(task.id)!;
        seen.add(ending.kind === 'stop' ? 'stop:' + ending.reason : ending.kind);
        if (action?.recoveryTaskId) seen.add('recovered');
        if (action?.skipReason === 'recovery_limit') seen.add('recovery_limit');
        if (ending.kind !== 'stop') {
          assert.equal(reason, undefined, `${where}: counted as an unexpected stop`);
          assert.equal(gate, undefined, `${where}: consulted the gate`); assert.equal(action, undefined, `${where}: recorded a stop action`);
          continue;
        }
        assert.equal(reason, ending.reason, where);
        assert.ok(action, `${where}: no stop action`);
        const recovery = task.submissionKey.startsWith('worker_stop:');
        if (recovery) {
          assert.equal(gate, undefined, `${where}: a recovery's own stop consulted the gate again`);
          assert.deepEqual([action.gate, action.skipReason, action.option], ['skipped', 'recovery_limit', 'report_to_parent'], where);
        } else {
          assert.ok(gate, `${where}: first unexpected stop of a package did not consult the gate`);
          assert.equal(action.gate, 'consulted', where);
          if (action.recoveryTaskId) {
            const successor = store.get<TaskRecord>('worker_task', action.recoveryTaskId)!;
            assert.equal(taskPackage(store, successor.id)?.workPackageId, taskPackage(store, task.id)?.workPackageId, `${where}: recovery left the package`);
            assert.equal(modelKey(successor.resolvedModel), modelKey(task.resolvedModel), `${where}: recovery changed the model`);
            assert.equal(store.get<TaskRecord>('worker_task', task.id)!.acceptance, 'superseded', `${where}: stopped attempt still blocks completion`);
          }
        }
      }
    } finally { bridge.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
  }
  // The generator reached every kind of ending, a recovery, and a second stop of a recovered package.
  for (const kind of ['deliver', 'mismatch', 'cancel', 'prep_error', 'recovered', 'recovery_limit', ...STOP_REASONS.map(reason => 'stop:' + reason)]) assert.ok(seen.has(kind), 'generator never produced ' + kind);
});

// ---------------------------------------------------------------------------------------------------------------
// G6 — a gate outcome is applied at most once: duplicates, restarts around persistence and late answers never
// resume or restart twice, and a stopped or cancelled run is never revived. Late link suggestions never
// overwrite a purpose the user confirmed.
// ---------------------------------------------------------------------------------------------------------------

type G6Scenario = 'duplicate' | 'restart' | 'cancel' | 'terminal';

test('G6: worker_stop outcomes are applied at most once under duplicate calls, restarts around persistence and late answers, and never revive a stopped or cancelled run (property)', { timeout: 120_000 }, async () => {
  const scenarios: G6Scenario[] = ['duplicate', 'restart', 'cancel', 'terminal'];
  let recovered = 0;
  for (const seed of [11, 23, 47, 131, 523, 1031, 2053, 4111]) {
    const rng = random(seed), scenario = scenarios[seed % scenarios.length]!;
    const directory = mkdtempSync(join(tmpdir(), 'aimo-g6-')), store = new Store(directory, true), runId = 'run-g6-' + seed, where = `seed ${seed} (${scenario})`;
    store.put('run', runId, runRecord(runId));
    const pending = new Map<string, ReturnType<typeof deferred<DecisionAnswer>>>();
    const calls: string[] = [];
    // First-attempt tasks stop unexpectedly; recovery tasks deliver.
    const script: Script = async task => task.submissionKey.startsWith('worker_stop:') ? { text: 'recovered' } : stopped(rng.pick(STOP_REASONS.filter(reason => reason !== 'timeout')), rng, 'MARK');
    const hanging: DecisionPort & { settings: () => GateSettings } = Object.assign(async (gate: DecisionGateName, _state: Record<string, unknown>) => {
      if (gate === 'routing') return { option: 'strong', confidence: 0.99 };
      const key = 'call-' + calls.length; calls.push(key);
      const gateAnswer = deferred<DecisionAnswer>(); pending.set(key, gateAnswer); return gateAnswer.promise;
    }, { settings: () => ({ threshold: 0.85, timeoutMs: 60_000 }) });
    let first = await new Bridge(store, runId, hanging, script, policy, catalog).open();
    let second: Bridge | undefined;
    try {
      const count = 1 + rng.int(4);
      await first.delegate('delegate-' + seed, Array.from({ length: count }, (_, index) => ({ instruction: 'Package ' + index, inputRefs: [] })));
      await eventually(() => calls.length === count, `${where}: the gate was not consulted once per stopped task (${calls.length}/${count})`);
      const stoppedTasks = first.tasks().filter(task => workerStopReason(task));
      assert.equal(stoppedTasks.length, count, where);
      const answerFor = () => ({ option: rng.pick<WorkerStopOption>(['resume', 'retry_fresh']), confidence: 0.95 });
      if (scenario === 'duplicate') {
        // Duplicate stop events race the pending answer, and repeat after it; the gate is never asked twice.
        const extra = stoppedTasks.flatMap(task => Array.from({ length: 1 + rng.int(3) }, () => first.workers.workerStop(task.id)));
        for (const key of rng.shuffle([...pending.keys()])) { await sleep(rng.int(4)); pending.get(key)!.resolve(answerFor()); }
        await Promise.all(extra);
        const again = await Promise.all(stoppedTasks.flatMap(task => [first.workers.workerStop(task.id), first.workers.workerStop(task.id)]));
        await eventually(() => first.settled(), `${where}: never settled`);
        for (const action of again) assert.equal(action?.recoveryTaskId, store.get<WorkerStopAction>('worker_stop_action', runId + ':' + action!.taskId)?.recoveryTaskId, `${where}: replay returned a different action`);
      } else if (scenario === 'restart') {
        // Crash with the answer persisted for some tasks (not yet applied) and still in flight for the others.
        const persisted = new Set(stoppedTasks.filter(() => rng.chance(.6)).map(task => task.id));
        const recorded = new Map<string, WorkerStopOption>();
        for (const task of stoppedTasks) if (persisted.has(task.id)) {
          const option = rng.pick<WorkerStopOption>(['resume', 'retry_fresh']); recorded.set(task.id, option);
          store.put('decision_gate_call', runId + ':worker_stop:' + task.id, { gate: 'worker_stop', option, confidence: 0.95, latencyMs: 3, fallback: false, inputDigest: 'restart', at: now(), runId, key: task.id });
        }
        first.close();
        const secondPort: DecisionPort = async gate => { if (gate === 'worker_stop') throw new Error('restart must not ask the gate again'); return { option: 'strong', confidence: 0.99 }; };
        second = await new Bridge(store, runId, secondPort, script, policy, catalog).open();
        await eventually(() => [...persisted].every(taskId => store.get('worker_stop_action', runId + ':' + taskId)), `${where}: restart did not apply the recorded outcomes`);
        // The first process's answers arrive late (different options): they must not add a second recovery.
        for (const key of pending.keys()) pending.get(key)!.resolve({ option: 'retry_fresh', confidence: 0.99 });
        await sleep(30);
        await Promise.all([...persisted].map(taskId => second!.workers.workerStop(taskId)));
        for (const taskId of persisted) {
          const action = store.get<WorkerStopAction>('worker_stop_action', runId + ':' + taskId)!;
          assert.equal(action.option, recorded.get(taskId), `${where}: applied ${action.option} instead of the recorded ${recorded.get(taskId)}`);
        }
      } else {
        // The run stops (cancel requested or terminal) while the answer is outstanding: nothing is resumed or restarted.
        const record = store.require<RunRecord>('run', runId);
        if (scenario === 'cancel') record.run.cancelSummary.requested = true; else { record.run.phase = 'terminal'; (record.run as { outcome: unknown }).outcome = 'succeeded'; }
        store.put('run', runId, record);
        for (const key of pending.keys()) pending.get(key)!.resolve(answerFor());
        await eventually(() => stoppedTasks.every(task => store.get('worker_stop_action', runId + ':' + task.id)), `${where}: outcomes never recorded`);
        for (const task of stoppedTasks) {
          const action = store.get<WorkerStopAction>('worker_stop_action', runId + ':' + task.id)!;
          assert.equal(action.applied, false, `${where}: a stopped run applied ${action.option}`);
          assert.equal(action.recoveryTaskId, undefined, `${where}: a stopped run got a recovery task`);
        }
      }
      await sleep(30);
      const all = runWorkerTasks(store, runId);
      for (const task of stoppedTasks) {
        const recoveries = all.filter(value => value.submissionKey === 'worker_stop:' + task.id);
        assert.ok(recoveries.length <= 1, `${where}: task ${task.id} was recovered ${recoveries.length} times`);
        if (scenario === 'cancel' || scenario === 'terminal') assert.equal(recoveries.length, 0, `${where}: stopped run revived by ${task.id}`);
        const pkg = runPackages(store, runId).find(value => value.taskIds.includes(task.id))!;
        assert.ok((pkg.stopRecoveries?.length ?? 0) <= 1, `${where}: package recovered twice`);
        const action = store.get<WorkerStopAction>('worker_stop_action', runId + ':' + task.id);
        if (action?.recoveryTaskId) { recovered++; assert.deepEqual(recoveries.map(value => value.id), [action.recoveryTaskId], `${where}: the action names another recovery`); }
      }
      assert.ok(calls.length === count, `${where}: the gate was consulted ${calls.length} times for ${count} stops`);
    } finally { first.close(); second?.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
  }
  assert.ok(recovered > 0, 'the generator never produced an applied recovery');
});

test('G6: a late link_purpose suggestion never overwrites a purpose the user confirmed, and the gate is consulted at most once per link (property)', { timeout: 60_000 }, async () => {
  const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
  let raced = 0;
  for (const seed of [5, 37, 97, 389, 1543, 6007]) {
    const rng = random(seed);
    const directory = mkdtempSync(join(tmpdir(), 'aimo-g6-link-')), store = new Store(directory, true);
    const gateCalls: string[] = [], gates: ReturnType<typeof deferred<DecisionAnswer>>[] = [];
    const decide: DecisionPort = async (_gate, state) => { gateCalls.push(JSON.stringify(state)); const answer = deferred<DecisionAnswer>(); gates.push(answer); return answer.promise; };
    const graph = new DesignResourceGraph(store, () => {}, undefined, undefined, Object.assign(decide, { settings: () => ({ threshold: 0.85, timeoutMs: 60_000 }) }));
    const project = 'project.g6';
    const cards = ['a', 'b', 'c', 'd'];
    for (const card of cards) graph.create(actor, project, 'workflow', card.toUpperCase(), card);
    try {
      for (let round = 0; round < 12; round++) {
        const [source, target] = rng.shuffle(cards).slice(0, 2) as [string, string];
        const where = `seed ${seed} round ${round} ${source}->${target}`;
        const before = gates.length;
        // The client may name the link it is drawing; the user's confirmation then uses the same relation id.
        const named = rng.chance(.5) ? `link-${seed}-${round}` : undefined;
        const suggestion = graph.suggestPurpose(actor, project, { sourceResourceId: source, targetResourceId: target, ...(named ? { relationId: named } : {}) }).then(value => ({ value }), (error: unknown) => ({ error }));
        await sleep(1);
        // While the gate is deciding, the user may confirm a purpose, edit it, or delete the link.
        let confirmed: string | undefined;
        const pair = () => store.all<{ relationId: string; projectId: string; sourceResourceId: string; targetResourceId: string; purpose?: string; provenance?: string; revision: number }>('design_graph_relation')
          .filter(relation => relation.sourceResourceId === source && relation.targetResourceId === target && relation.purpose !== undefined);
        const action = rng.int(3);
        if (action === 0) {
          const purpose = rng.pick(LINK_PURPOSES), existing = pair()[0];
          graph.relate(actor, project, { ...(existing ? { relationId: existing.relationId, expectedRevision: existing.revision } : named ? { relationId: named } : {}), kind: 'references', sourceResourceId: source, targetResourceId: target, purpose, provenance: 'user' });
          confirmed = purpose; if (gates.length > before) raced++;
        } else if (action === 1) {
          const existing = pair()[0];
          if (existing) graph.remove(actor, project, existing.relationId, existing.revision);
        }
        if (gates.length > before) gates.at(-1)!.resolve({ option: rng.pick(LINK_PURPOSES), confidence: 0.99 });
        const outcome = await suggestion;
        if ('error' in outcome) assert.ok(outcome.error instanceof CloudError && outcome.error.error.code === 'relation_stale', `${where}: ${String(outcome.error)}`);
        const links = pair();
        if (confirmed) {
          const user = links.filter(relation => relation.provenance === 'user');
          assert.equal(user.length, 1, `${where}: confirmed link count ${user.length}`);
          assert.equal(user[0]!.purpose, confirmed, `${where}: the late suggestion overwrote the confirmed purpose`);
          assert.ok(!links.some(relation => relation.provenance === 'decision_gate' && relation.relationId === user[0]!.relationId), where);
        }
      }
      // The gate is consulted at most once per relation id (onceGate), however often a suggestion is requested.
      const byRelation = new Map<string, number>();
      for (const record of store.all<{ key: string }>('decision_gate_call')) byRelation.set(record.key, (byRelation.get(record.key) ?? 0) + 1);
      for (const [relationId, count] of byRelation) assert.equal(count, 1, `seed ${seed}: relation ${relationId} consulted ${count} times`);
      assert.ok(gateCalls.length >= byRelation.size);
    } finally { for (const gate of gates) gate.resolve({ option: 'unspecified', confidence: 0 }); store.close(); rmSync(directory, { recursive: true, force: true }); }
  }
  assert.ok(raced > 3, 'the generator rarely confirmed a link while its suggestion was pending: ' + raced);
});
