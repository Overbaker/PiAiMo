// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Property tests for `aimo-harness-orchestration` (design.md "PBT 属性"): H3 (task 1.5; H1/H4/H8 of the same task
 * live in packages/agent-orchestrator/test/usage-properties.test.ts), H11 (2.3), H9/H10 (3.4) and H5–H7 (4.5).
 * Every property runs a seeded Park–Miller generator, so a failure reproduces from the seed in its message. The
 * worker bridge runs for real (CloudSubagents + orchestrator) with a scripted runner in place of Pi.
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentOrchestrator, MemoryTaskStore, OrchestrationError, modelKey, terminal } from '@aimo/agent-orchestrator';
import type { ModelRef, TaskRecord, WorkerModelPolicy } from '@aimo/agent-orchestrator';
import type { ArtifactRef, CapabilityCatalog, ConversationWorkingSet, OperationCapability, OperationOrCode, TargetAddress, WorkerRunConfig } from '@aimo/contracts';
import { readWorkerConfiguration } from '../src/subagents/config.js';
import type { DecisionPort } from '../src/subagents/decision-gates.js';
import { getPackage, runPackages, type Tier, type WorkPackage } from '../src/subagents/work-packages.js';
import { MAX_CONFLICT_RETRIES, workerConflictReports, workerHostTools, type WorkerHostPort } from '../src/subagents/worker-host-tools.js';
import { executionWrites, findExecutionOperation } from '../src/execution-tools.js';
import { requireWorkingTarget } from '../src/working-set.js';
import { TaskProgress } from '../src/task-progress.js';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { CloudError, Store, fail, id, now } from '../src/store.js';
import { Bridge, eventually, random, runRecord, sleep, waitAbort, type Rng, type Script } from './worker-property-fixture.js';

const errorCode = (error: unknown) => error instanceof CloudError ? error.error.code : error instanceof OrchestrationError ? error.code : String(error);
function tempStore(t: TestContext): Store {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-harness-props-')), store = new Store(directory, true);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return store;
}

// ---------------------------------------------------------------------------------------------------------------
// H3 — a configuration carrying the old token fields always loads, those fields never change any limit, and the
// deprecation notice appears at most once per process.
// ---------------------------------------------------------------------------------------------------------------

test('H3: configurations with legacy token fields always load, the fields never affect a limit, and the deprecation notice is printed at most once per process (property)', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-h3-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const warnings: string[] = [], warn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
  t.after(() => { console.warn = warn; });
  const legacy = ['runTokens', 'hardRunTokens', 'reservationTokens'];
  const valid = ['concurrent', 'perRun', 'perPrincipal', 'perProvider', 'queued', 'perRunQueued', 'queueTimeoutMs', 'taskTimeoutMs'];
  let withLegacy = 0;
  for (const seed of [4, 16, 64, 256, 1024, 4096, 16384, 65536]) {
    const rng = random(seed);
    for (let index = 0; index < 40; index++) {
      const accepted: Record<string, number> = {}, limits: Record<string, unknown> = {};
      for (const key of rng.shuffle(valid).slice(0, rng.int(valid.length + 1))) accepted[key] = limits[key] = 1 + rng.int(rng.pick([4, 1000, 600_000]));
      // Old token fields with any value — including ones no current field would accept.
      const legacyKeys = rng.shuffle(legacy).slice(0, rng.int(legacy.length + 1));
      for (const key of legacyKeys) limits[key] = rng.pick([128000, 16000, 1_280_000, 0, -5, 1.5, 'lots', null, 2 ** 60]);
      if (legacyKeys.length) withLegacy++;
      const ordered = Object.fromEntries(rng.shuffle(Object.entries(limits)));
      const raw = { allowed: [{ provider: 'openrouter', id: 'worker-' + index }], revision: 'h3-' + seed + '-' + index, ...(rng.chance(.9) || Object.keys(ordered).length ? { limits: ordered } : {}) };
      const path = join(directory, `workers-${seed}-${index}.json`); writeFileSync(path, JSON.stringify(raw));
      const where = `seed ${seed} case ${index} ${JSON.stringify(raw.limits)}`;
      let loaded: ReturnType<typeof readWorkerConfiguration>;
      try { loaded = readWorkerConfiguration(path); } catch (error) { assert.fail(`${where}: refused to load (${String(error)})`); }
      assert.deepEqual(loaded!.limits ?? {}, raw.limits ? accepted : {}, `${where}: accepted limits differ from the non-token fields`);
      // The loaded limits are exactly what the orchestrator enforces; the legacy fields never reach it.
      const orchestrator = new AgentOrchestrator({ store: new MemoryTaskStore(), runner: { run: async () => ({ text: '' }) }, id, hash: JSON.stringify, limits: loaded!.limits });
      const reference = new AgentOrchestrator({ store: new MemoryTaskStore(), runner: { run: async () => ({ text: '' }) }, id, hash: JSON.stringify, limits: accepted });
      assert.deepEqual(orchestrator.limits, reference.limits, where);
      assert.equal(orchestrator.usagePolicy().limit, null, where);
      // Loading the same file again changes nothing and prints nothing new.
      const count = warnings.length;
      assert.deepEqual(readWorkerConfiguration(path)!.limits ?? {}, loaded!.limits ?? {}, where);
      assert.ok(warnings.length <= Math.max(count, 1), `${where}: repeated load printed another notice`);
    }
  }
  const notices = warnings.filter(line => line.includes('worker_configuration_deprecated'));
  assert.ok(withLegacy > 0, 'generator never produced a legacy field');
  assert.equal(notices.length, 1, `deprecation notice printed ${notices.length} times in one process`);
});

// ---------------------------------------------------------------------------------------------------------------
// H5 / H6 — routing: the gate is consulted exactly once per new independent package, never for fixed model sets,
// explicit parent choices, continuations or merges; inheritance follows the explicit lineage. Every accepted
// selection dispatches inside the effective allowed set; withdrawn models fail with an actionable error.
// ---------------------------------------------------------------------------------------------------------------

const universe: ModelRef[] = ['m-fast', 'm-strong', 'm-mid', 'm-alt', 'm-old'].map(modelId => ({ provider: 'route-props', id: modelId }));
const key = modelKey;
type TaskKind = 'new' | 'explicit' | 'continue_ref' | 'continue_step' | 'merge';
interface PlannedTask { kind: TaskKind; lineage: string[]; input: Record<string, unknown> }
const candidateRef = (taskId: string): ArtifactRef => ({ artifactId: 'cand-' + taskId, version: 1 });

test('H5: routing is consulted exactly once per new independent package and never for fixed sets, parent choices, continuations, merges, replays or restarts; lineage decides inheritance (property)', { timeout: 180_000 }, async t => {
  const coverage = new Set<string>();
  for (const seed of [6, 28, 496, 8128, 33550, 1729, 4104, 20683]) {
    const rng = random(seed), store = tempStore(t), runId = 'run-h5-' + seed;
    const mode = rng.pick(['tiered', 'tiered', 'single_service', 'operator_lock', 'user_single'] as const);
    const service: WorkerModelPolicy = mode === 'single_service' ? { allowed: [universe[0]!], serviceFastModel: universe[0], revision: 'h5' }
      : { allowed: universe.slice(0, 4), serviceFastModel: universe[0], presets: { fast: { model: universe[0]! }, strong: { model: universe[1]! } }, revision: 'h5',
        ...(mode === 'operator_lock' ? { lockedModel: key(universe[2]!) } : {}) };
    const workerConfig: WorkerRunConfig | undefined = mode === 'user_single' ? { allowedModels: [universe[3]!] } as WorkerRunConfig : undefined;
    store.put('run', runId, runRecord(runId, workerConfig));
    const catalog = new Set(universe.map(key));
    const routingCalls: Record<string, unknown>[] = [];
    const decide: DecisionPort = async (gate, state) => {
      if (gate !== 'routing') return { option: 'report_to_parent', confidence: 0.99 };
      routingCalls.push(state);
      return { option: rng.pick(['fast', 'strong']), confidence: rng.pick([0.99, 0.9, 0.5, NaN]) };
    };
    // Most workers finish; some stay running so a continuation is steered into the live worker instead.
    const script: Script = async (_task, signal) => { if (rng.chance(.25)) await waitAbort(signal); return { text: 'done' }; };
    let bridge = await new Bridge(store, runId, decide, script, service, catalog).open();
    try {
      const explicitSteps: { stepId: string; pkg: string }[] = [];
      let expectedGate = 0, stepCounter = 0;
      const fixed = mode !== 'tiered';
      for (let round = 0; round < 7; round++) {
        const packages = runPackages(store, runId);
        const size = 1 + rng.int(4), planned: PlannedTask[] = [];
        const usedStep = new Set<string>();
        for (let index = 0; index < size; index++) {
          const options: TaskKind[] = ['new', 'new', 'explicit'];
          if (packages.length) options.push('continue_ref', 'continue_ref');
          if (explicitSteps.some(step => !usedStep.has(step.stepId))) options.push('continue_step');
          if (packages.length > 1) options.push('merge');
          const kind = rng.pick(options);
          const base = { instruction: `round ${round} task ${index} ${kind}`, inputRefs: [] as ArtifactRef[] };
          if (kind === 'new') {
            const stepId = rng.chance(.4) ? 'step-' + seed + '-' + stepCounter++ : undefined;
            planned.push({ kind, lineage: [], input: { ...base, ...(stepId ? { stepId } : {}), ...(rng.chance(.3) ? { toolHints: ['aimo-rhino-executor'] } : {}) } });
          } else if (kind === 'explicit') planned.push({ kind, lineage: [], input: { ...base, ...(rng.chance(.5) ? { model: key(rng.pick(service.allowed)) } : { preset: rng.pick(['fast', 'strong']) }) } });
          else if (kind === 'continue_ref') {
            const pkg = rng.pick(packages), source = rng.pick(pkg.taskIds);
            planned.push({ kind, lineage: [pkg.workPackageId], input: { ...base, inputRefs: [candidateRef(source)] } });
          } else if (kind === 'continue_step') {
            const step = rng.pick(explicitSteps.filter(value => !usedStep.has(value.stepId))); usedStep.add(step.stepId);
            planned.push({ kind, lineage: [step.pkg], input: { ...base, stepId: step.stepId } });
          } else {
            const chosen = rng.shuffle(packages).slice(0, 2 + rng.int(Math.min(3, packages.length - 1)));
            planned.push({ kind, lineage: chosen.map(pkg => pkg.workPackageId), input: { ...base, inputRefs: chosen.map(pkg => candidateRef(rng.pick(pkg.taskIds))) } });
          }
        }
        const callId = `delegate-${seed}-${round}`, inputs = planned.map(value => value.input);
        const gateBefore = routingCalls.length;
        const result = await bridge.delegate(callId, inputs);
        assert.equal(result.error, undefined, `seed ${seed} round ${round}: ${result.text}`);
        if (!fixed) expectedGate += planned.filter(value => value.kind === 'new').length;
        assert.equal(routingCalls.length, fixed ? 0 : expectedGate, `seed ${seed} round ${round} (${mode}): ${routingCalls.length - gateBefore} gate calls for ${planned.map(value => value.kind).join(',')}`);
        const plan = store.require<{ entries: { kind: string; workPackageId: string; tier: Tier; model?: ModelRef; routedBy: string; lineage: string[]; stepId?: string; explicitStep: boolean }[] }>('worker_dispatch_plan', runId + ':' + callId);
        plan.entries.forEach((entry, index) => {
          const value = planned[index]!, where = `seed ${seed} round ${round} task ${index} (${value.kind}, ${mode})`;
          coverage.add(mode + ':' + value.kind);
          if (value.kind === 'continue_ref' || value.kind === 'continue_step') {
            const pkg = getPackage(store, runId, value.lineage[0]!)!;
            assert.equal(entry.kind, 'continuation', where);
            assert.equal(entry.workPackageId, pkg.workPackageId, `${where}: continuation left its package`);
            assert.deepEqual([entry.tier, key(entry.model!)], [pkg.tier, key(pkg.model)], `${where}: continuation changed model or tier`);
            assert.equal(entry.routedBy, 'inherited', where);
          } else if (value.kind === 'merge') {
            const lineage = [...new Set(value.lineage)], deps = lineage.map(pkgId => getPackage(store, runId, pkgId)!);
            if (lineage.length === 1) { assert.equal(entry.kind, 'continuation', where); return; }
            assert.equal(entry.kind, 'merge', where);
            assert.deepEqual([...entry.lineage].sort(), [...lineage].sort(), `${where}: merge lineage`);
            assert.equal(entry.tier, deps.some(pkg => pkg.tier === 'strong') ? 'strong' : 'fast', `${where}: merged tier`);
            assert.equal(entry.routedBy, 'merge', where);
          } else {
            assert.equal(entry.kind, 'new', where);
            if (fixed) assert.ok(['operator_lock', 'user_single'].includes(entry.routedBy), `${where}: routed by ${entry.routedBy}`);
            else if (value.kind === 'explicit') assert.equal(entry.routedBy, 'parent', where);
            else {
              assert.ok(['gate', 'gate_fallback'].includes(entry.routedBy), `${where}: routed by ${entry.routedBy}`);
              assert.equal(key(entry.model!), key(entry.tier === 'fast' ? universe[0]! : universe[1]!), `${where}: tier model`);
            }
            if (fixed && mode === 'operator_lock') assert.equal(key(entry.model!), key(universe[2]!), `${where}: operator lock ignored`);
            if (fixed && mode === 'user_single') assert.equal(key(entry.model!), key(universe[3]!), `${where}: user narrowing ignored`);
          }
        });
        // Every created task saves a candidate; explicit steps become continuable by step identity.
        for (const taskId of result.taskIds) store.put('candidate_origin', 'cand-' + taskId + ':1', { runId, taskId, toolCallId: callId, generation: '0' });
        plan.entries.forEach(entry => { if (entry.kind === 'new' && entry.explicitStep && entry.stepId) explicitSteps.push({ stepId: entry.stepId, pkg: entry.workPackageId }); });
        // A replay of the same call (retry, recovered tool result) consults nothing and changes nothing.
        if (rng.chance(.5)) {
          const before = routingCalls.length, packagesBefore = runPackages(store, runId).length;
          const replay = await bridge.delegate(callId, inputs);
          assert.deepEqual(replay.taskIds, result.taskIds, `seed ${seed} round ${round}: replay returned other tasks`);
          assert.equal(routingCalls.length, before, `seed ${seed} round ${round}: replay consulted the gate`);
          assert.equal(runPackages(store, runId).length, packagesBefore, `seed ${seed} round ${round}: replay created packages`);
          coverage.add('replay');
        }
        // Worker restart: a new service instance over the same store never re-routes recorded packages.
        if (rng.chance(.25)) { bridge.close(); bridge = await new Bridge(store, runId, decide, script, service, catalog).open(); coverage.add('restart'); }
      }
      for (const pkg of runPackages(store, runId)) assert.ok(pkg.routing === undefined || ['gate', 'gate_fallback'].includes(pkg.routedBy) || pkg.reroutes.length, `seed ${seed}: package ${pkg.workPackageId} carries a routing outcome but was ${pkg.routedBy}`);
    } finally { bridge.close(); }
  }
  for (const kind of ['tiered:new', 'tiered:explicit', 'tiered:continue_ref', 'tiered:continue_step', 'tiered:merge', 'replay', 'restart']) assert.ok(coverage.has(kind), 'generator never produced ' + kind);
});

test('H6: every accepted selection dispatches inside the effective allowed set, and withdrawn or incompatible models fail with an actionable error or re-route inside the set (property)', { timeout: 180_000 }, async t => {
  const actionable = new Set(['worker_model_not_allowed', 'worker_model_selection_empty', 'worker_model_unavailable', 'worker_model_not_authenticated']);
  let accepted = 0, refused = 0, rerouted = 0, withdrawnRefusals = 0, explicitRefusals = 0, presetAccepted = 0;
  for (const seed of [9, 81, 729, 6561, 59049, 531441, 12, 144, 1728, 20736]) {
    const rng = random(seed);
    for (let round = 0; round < 6; round++) {
      const where = `seed ${seed} round ${round}`;
      const serviceAllowed = rng.shuffle(universe).slice(0, 1 + rng.int(4));
      const outside = (pool: ModelRef[]) => rng.chance(.8) ? rng.pick(pool) : rng.pick(universe);
      const service: WorkerModelPolicy = { allowed: serviceAllowed, serviceFastModel: outside(serviceAllowed), revision: 'h6',
        ...(rng.chance(.7) ? { presets: { fast: { model: outside(serviceAllowed) }, strong: { model: outside(serviceAllowed) } } } : {}),
        ...(rng.chance(.2) ? { lockedModel: key(outside(serviceAllowed)) } : {}) };
      const requested: WorkerRunConfig | undefined = rng.chance(.3) ? undefined : { allowedModels: rng.shuffle(rng.chance(.85) ? serviceAllowed : universe).slice(0, rng.int(3) + (rng.chance(.1) ? 0 : 1)) } as WorkerRunConfig;
      const catalog = new Set(universe.filter(() => rng.chance(.85)).map(key));
      const store = tempStore(t), runId = `run-h6-${seed}-${round}`;
      store.put('run', runId, runRecord(runId, requested));
      const decide: DecisionPort = async () => ({ option: rng.pick(['fast', 'strong']), confidence: 0.99 });
      const bridge = new Bridge(store, runId, decide, async () => ({ text: 'done' }), service, catalog);
      try {
        let effective: WorkerModelPolicy;
        try { effective = bridge.workers.acceptRun(requested).policy; }
        catch (error) {
          refused++;
          assert.ok(actionable.has(errorCode(error)), `${where}: acceptance failed with ${errorCode(error)}`);
          continue;
        }
        accepted++;
        assert.ok(effective.allowed.length > 0, where);
        for (const model of effective.allowed) assert.ok(service.allowed.some(value => key(value) === key(model)), `${where}: effective set left the service set (${key(model)})`);
        if (service.lockedModel !== undefined) assert.deepEqual(effective.allowed.map(key), [service.lockedModel], `${where}: operator lock`);
        await bridge.open();
        const inEffective = (model: ModelRef) => effective.allowed.some(value => key(value) === key(model));
        // Routed work (no explicit choice) always dispatches inside the effective set.
        const first = await bridge.delegate('first', Array.from({ length: 1 + rng.int(3) }, (_, index) => ({ instruction: 'task ' + index, inputRefs: [] })));
        assert.equal(first.error, undefined, `${where}: an accepted run could not dispatch: ${first.text}`);
        for (const taskId of first.taskIds) {
          const task = store.require<TaskRecord>('worker_task', taskId);
          assert.ok(inEffective(task.resolvedModel), `${where}: dispatched ${key(task.resolvedModel)} outside ${effective.allowed.map(key)}`);
          assert.ok(catalog.has(key(task.resolvedModel)), `${where}: dispatched a model missing from the catalog`);
          store.put('candidate_origin', 'cand-' + taskId + ':1', { runId, taskId, toolCallId: 'first', generation: '0' });
        }
        // An explicit parent choice (preset or model) either dispatches inside the set or fails actionably; never outside.
        const byPreset = rng.chance(.5);
        const explicit = await bridge.delegate('explicit', [{ instruction: 'explicit', inputRefs: [], ...(byPreset ? { preset: rng.pick(['fast', 'strong']) } : { model: key(rng.pick(universe)) }) }]);
        // A preset outside the user's narrowed set falls back inside it like routed work; it never fails the call on
        // the allowed-set check (only a withdrawn catalog model can still refuse it, as it would routed work).
        if (explicit.error && byPreset) assert.notEqual(explicit.error, 'worker_model_not_allowed', `${where}: explicit preset failed the whole delegate: ${explicit.text}`);
        if (byPreset && !explicit.error) presetAccepted++;
        if (explicit.error) { explicitRefusals++; assert.ok(actionable.has(explicit.error), `${where}: explicit choice failed with ${explicit.error}`); }
        else for (const taskId of explicit.taskIds) {
          const task = store.require<TaskRecord>('worker_task', taskId);
          assert.ok(inEffective(task.resolvedModel) && catalog.has(key(task.resolvedModel)), `${where}: explicit choice dispatched ${key(task.resolvedModel)} outside the usable set`);
        }
        await eventually(() => bridge.tasks().every(task => terminal(task.state)), `${where}: tasks never finished`);
        // The catalog changes: the package's model is withdrawn. Continuing it re-routes inside the set or fails actionably.
        const pkg = rng.pick(runPackages(store, runId).filter(value => first.taskIds.includes(value.taskIds[0]!)));
        catalog.delete(key(pkg.model));
        const next = await bridge.delegate('continue', [{ instruction: 'continue', inputRefs: [candidateRef(pkg.taskIds[0]!)] }]);
        if (next.error) { withdrawnRefusals++; assert.ok(actionable.has(next.error), `${where}: withdrawn model failed with ${next.error}`); continue; }
        const task = store.require<TaskRecord>('worker_task', next.taskIds[0]!);
        assert.notEqual(key(task.resolvedModel), key(pkg.model), `${where}: dispatched the withdrawn model`);
        assert.ok(inEffective(task.resolvedModel) && catalog.has(key(task.resolvedModel)), `${where}: re-routed outside the usable set`);
        const after = getPackage(store, runId, pkg.workPackageId)!;
        assert.equal(after.reroutes.at(-1)?.reason, 'model_unavailable', `${where}: re-route not recorded`);
        rerouted++;
      } finally { bridge.close(); }
    }
  }
  assert.ok(accepted > 10 && refused > 3 && rerouted > 2 && withdrawnRefusals > 0 && presetAccepted > 0, `coverage accepted=${accepted} refused=${refused} rerouted=${rerouted} withdrawnRefusals=${withdrawnRefusals} explicitRefusals=${explicitRefusals} presetAccepted=${presetAccepted}`);
});

test('H6 (explicit preset): a preset outside the user\'s narrowed set falls back inside it like routed work, carries no thinking level onto the fallback, and the delegate hint lists only allowed presets', async t => {
  const [fast, strong, mid, alt] = universe as [ModelRef, ModelRef, ModelRef, ModelRef];
  const service: WorkerModelPolicy = { allowed: [fast, strong, mid, alt], serviceFastModel: fast, revision: 'h6-preset',
    presets: { fast: { model: fast }, strong: { model: strong, thinkingLevel: 'high' }, wide: { model: mid } } };
  const store = tempStore(t), runId = 'run-h6-preset';
  store.put('run', runId, runRecord(runId, { allowedModels: [mid, alt] } as WorkerRunConfig));
  const bridge = await new Bridge(store, runId, undefined, async () => ({ text: 'done' }), service, new Set(universe.map(key))).open();
  try {
    const hint = JSON.parse(bridge.delegateTool.description.split('Configured model hints: ')[1]!) as { presets: Record<string, unknown> };
    assert.deepEqual(Object.keys(hint.presets), ['wide'], 'hint lists a preset the user selection does not allow');
    const outside = await bridge.delegate('preset-outside', [{ instruction: 'strong work', inputRefs: [], preset: 'strong' }]);
    assert.equal(outside.error, undefined, outside.text);
    const fallback = store.require<TaskRecord>('worker_task', outside.taskIds[0]!);
    assert.ok([mid, alt].some(model => key(model) === key(fallback.resolvedModel)), `fell back outside the set: ${key(fallback.resolvedModel)}`);
    assert.equal(fallback.thinkingLevel, undefined, 'the out-of-set preset\'s thinking level rode onto the fallback model');
    assert.equal(fallback.input.preset, undefined);
    const inside = await bridge.delegate('preset-inside', [{ instruction: 'wide work', inputRefs: [], preset: 'wide' }]);
    assert.equal(inside.error, undefined, inside.text);
    assert.equal(key(store.require<TaskRecord>('worker_task', inside.taskIds[0]!).resolvedModel), key(mid), 'an allowed preset is honoured');
    // An explicit model id outside the set is still an explicit request and refuses actionably.
    const model = await bridge.delegate('model-outside', [{ instruction: 'x', inputRefs: [], model: key(strong) }]);
    assert.ok(['worker_model_not_allowed', 'worker_model_unavailable'].includes(model.error!), String(model.error));
    await eventually(() => bridge.tasks().every(task => terminal(task.state)), 'tasks never finished');
  } finally { bridge.close(); }
});

// ---------------------------------------------------------------------------------------------------------------
// H7 — write classification comes from the operation catalog alone (never plan state); only an operation the
// catalog registers exactly once as read_only for the target reads. Physical per-host-process serialization is in
// the host (C#) and not reachable from this suite.
// ---------------------------------------------------------------------------------------------------------------

const device = 'device-1', hostA = '00000000-0000-4000-8000-00000000000a', hostB = '00000000-0000-4000-8000-00000000000b';
const targets: TargetAddress[] = [
  { kind: 'router_local', deviceId: device },
  { kind: 'host_selector', deviceId: device, hostInstanceId: hostA, targetKind: 'Rhino', scope: 'Host' },
  { kind: 'host_selector', deviceId: device, hostInstanceId: hostA, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: 'doc-1' },
  { kind: 'host_selector', deviceId: device, hostInstanceId: hostA, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: 'doc-2' },
  { kind: 'host_selector', deviceId: device, hostInstanceId: hostB, targetKind: 'Grasshopper', scope: 'GhDocument', documentId: 'gh-1' },
  { kind: 'host_selector', deviceId: device, hostInstanceId: hostB, targetKind: 'Grasshopper', scope: 'GhComponent', documentId: 'gh-1', componentId: 'comp-1' },
  { kind: 'host_selector', deviceId: device, hostInstanceId: hostB, targetKind: 'Grasshopper', scope: 'GhComponent', documentId: 'gh-1', componentId: 'comp-2' },
] as unknown as TargetAddress[];
const scopeOf = (target: TargetAddress) => target.kind === 'router_local' ? 'Host' : (target.kind === 'host_handle' ? target.metadata : target).scope;
const kindOf = (target: TargetAddress) => target.kind === 'router_local' ? undefined : (target.kind === 'host_handle' ? target.metadata : target).targetKind;
/** A catalog biased towards entries that match `target` (so read-only matches are common), with occasional duplicates. */
function randomCatalog(rng: Rng, target: TargetAddress): CapabilityCatalog {
  const operations: OperationCapability[] = [];
  for (let index = 0; index < 5; index++) for (let copy = 0; copy < 1 + rng.int(3); copy++) {
    if (copy > 0 && !rng.chance(.35)) continue;
    const matching = rng.chance(.6);
    const identity = matching
      ? target.kind === 'router_local' ? { source: 'router' as const, scope: 'Host' as const, targetKind: rng.pick(['Rhino', 'Grasshopper', 'Any'] as const) }
        : { source: 'host' as const, scope: scopeOf(target) as OperationCapability['scope'], targetKind: rng.chance(.3) ? 'Any' as const : kindOf(target)! }
      : { source: rng.pick(['host', 'host', 'router'] as const), targetKind: rng.pick(['Rhino', 'Grasshopper', 'Any'] as const), scope: rng.pick(['Host', 'RhinoDocument', 'GhDocument', 'GhComponent'] as const) };
    operations.push({ name: 'op' + index, version: rng.pick(['1.0.0', '1.0.0', '2.0.0']), ...identity, parameterSchema: {}, resultSchema: {},
      ...(rng.chance(.9) ? { mutability: rng.pick(['read_only', 'read_only', 'mutating', 'unknown'] as const) } : {}) } as OperationCapability);
  }
  return { deviceId: device, observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: ['CSharpCode', 'GhCode'] } as unknown as CapabilityCatalog;
}
function randomCall(rng: Rng): OperationOrCode {
  const step = (): OperationOrCode => rng.chance(.8) ? { kind: 'operation', name: 'op' + rng.int(6), version: rng.pick(['1.0.0', '2.0.0']), parameters: {} } as OperationOrCode
    : { kind: 'code', lane: 'CSharpCode', codeArtifactRef: { artifactId: 'code', version: 1 } } as OperationOrCode;
  const roll = rng.int(10);
  if (roll < 6) return step();
  if (roll < 9) return { kind: 'sequence', steps: Array.from({ length: 1 + rng.int(4) }, step), onFailure: 'Abort' } as OperationOrCode;
  return { kind: 'compose', action: rng.pick(['ComponentScaffold', 'ComponentApply']) } as unknown as OperationOrCode;
}
/** Independent reference: an operation reads only when the catalog registers exactly one matching identity as read_only. */
function referenceWrites(call: OperationOrCode, catalog: CapabilityCatalog, target: TargetAddress): boolean {
  const steps = call.kind === 'sequence' ? call.steps : [call];
  return steps.some(step => {
    if (step.kind !== 'operation') return true;
    const matches = catalog.operations.filter(op => op.name === step.name && op.version === step.version
      && (target.kind === 'router_local' ? op.source === 'router' && op.scope === 'Host' : op.source === 'host' && op.scope === scopeOf(target) && (op.targetKind === 'Any' || op.targetKind === kindOf(target))));
    return matches.length !== 1 || matches[0]!.mutability !== 'read_only';
  });
}

test('H7: whether an execution writes is decided from the operation catalog alone — code, compose, unregistered, ambiguous and non-read-only steps write; a sequence writes when any step does (property)', () => {
  let writes = 0, reads = 0;
  for (const seed of [10, 100, 1000, 10000, 100000, 7777]) {
    const rng = random(seed);
    for (let index = 0; index < 400; index++) {
      const target = rng.pick(targets), catalog = randomCatalog(rng, target), call = randomCall(rng);
      const where = `seed ${seed} case ${index} ${JSON.stringify(call)} on ${JSON.stringify(target)}`;
      const actual = executionWrites(call, catalog, target);
      assert.equal(actual, referenceWrites(call, catalog, target), where);
      // Compositional: a sequence writes exactly when one of its steps would write on its own.
      if (call.kind === 'sequence') assert.equal(actual, call.steps.some(step => executionWrites(step as OperationOrCode, catalog, target)), `${where}: sequence is not the union of its steps`);
      // Catalog order never matters, and without a catalog everything writes.
      assert.equal(executionWrites(call, { ...catalog, operations: rng.shuffle(catalog.operations) }, target), actual, `${where}: catalog order changed the answer`);
      assert.equal(executionWrites(call, undefined, target), true, `${where}: no catalog must mean writing`);
      if (actual) writes++; else reads++;
    }
  }
  assert.ok(writes > 100 && reads > 100, `coverage writes=${writes} reads=${reads}`);
});
test.todo('H7 (host half): writes of one host process never overlap until physical termination, whatever the plan state — enforced by the Rhino global execution queue and the GH SessionHost queue (C#: AiMo.Rhino/Pipeline/RhinoExecutionQueue.cs, AiMo.Grasshopper/Pipeline/SessionHost.cs; covered by AiMo.Concurrency.Tests / AiMo.Router.Tests GhAdmissionExecutionTests). Not runnable in this Node suite (no dotnet on this host).');

// ---------------------------------------------------------------------------------------------------------------
// H9 — a worker (like the parent) writes only to documents the working set grants for editing; anything else is
// refused before dispatch. Workers' aimo_host_execute runs the parent's execute path, which applies
// `requireWorkingTarget(workingSet, target, call, catalog)` before dispatch (sessions.ts execute).
// ---------------------------------------------------------------------------------------------------------------

test('H9: the working-set check admits a writing call only on edit/output entries, read entries only for catalog-verified read-only calls, and nothing on reference or ungranted targets (property)', () => {
  const roles = ['reference', 'read', 'edit', 'output'] as const;
  const identity = (target: TargetAddress) => JSON.stringify(target);
  const seen = new Set<string>(), routerReads: string[] = [];
  let ambiguousRefusals = 0;
  const ambiguous = (call: OperationOrCode, catalog: CapabilityCatalog, target: TargetAddress) => (call.kind === 'sequence' ? call.steps : [call]).some(step => {
    if (step.kind !== 'operation') return false;
    try { findExecutionOperation(catalog, target, step.name, step.version); return false; } catch { return true; }
  });
  for (const seed of [15, 225, 3375, 50625, 759375, 11390625]) {
    const rng = random(seed);
    for (let index = 0; index < 400; index++) {
      const entries = rng.shuffle(targets.filter(target => scopeOf(target) !== 'GhComponent' || rng.chance(.3))).slice(0, rng.int(5))
        .map((target, position) => ({ entryId: 'entry-' + position, target, role: rng.pick(roles), label: 'entry', provenance: 'user' as const }));
      const set = { conversationId: 'c', revision: 0, routingMode: 'auto', entries, updatedAt: now() } as ConversationWorkingSet;
      const target = rng.pick(targets), catalog = randomCatalog(rng, target), call = randomCall(rng);
      const where = `seed ${seed} case ${index}: ${JSON.stringify(call)} on ${JSON.stringify(target)} with ${JSON.stringify(entries.map(entry => [entry.role, entry.target]))}`;
      // Reference grant: the exact entry, else the GH document containing a component target.
      const exact = entries.find(entry => identity(entry.target) === identity(target));
      const container = !exact && scopeOf(target) === 'GhComponent' ? entries.find(entry => scopeOf(entry.target) === 'GhDocument' && (entry.target as { documentId?: string }).documentId === (target as { documentId?: string }).documentId) : undefined;
      const entry = exact ?? container;
      const writes = executionWrites(call, catalog, target);
      let outcome: string;
      try { requireWorkingTarget(set, target, call, catalog); outcome = 'allowed'; } catch (error) { outcome = errorCode(error); }
      // A read entry classifies exactly like execute: target-aware catalog identity (router operations match a
      // router_local target whatever target kind they declare), and an identity listed more than once is refused
      // with execute's own code. The first step that is not a single read-only operation decides.
      const firstNonRead = (call.kind === 'sequence' ? call.steps : [call]).find(step => step.kind !== 'operation' || executionWrites(step as OperationOrCode, catalog, target));
      const readRefusal = firstNonRead && firstNonRead.kind === 'operation' && ambiguous(firstNonRead as OperationOrCode, catalog, target) ? 'operation_identity_ambiguous' : 'working_set_read_only';
      const expected = !entry || entry.role === 'reference' ? 'working_set_target_required' : entry.role === 'edit' || entry.role === 'output' ? 'allowed' : writes ? readRefusal : 'allowed';
      seen.add((entry?.role ?? 'none') + ':' + (writes ? 'write' : 'read') + ':' + outcome);
      if (outcome === 'allowed' && entry?.role === 'read' && !writes && target.kind === 'router_local') routerReads.push(where);
      if (outcome === 'operation_identity_ambiguous') ambiguousRefusals++;
      assert.equal(outcome, expected, where);
      if (outcome === 'allowed' && writes) assert.ok(entry && ['edit', 'output'].includes(entry.role), `${where}: a write was admitted on a ${entry?.role} entry`);
    }
  }
  // Formerly divergent (router read-only operations declared for Rhino/Grasshopper were refused on read entries;
  // ambiguous identities passed the read check and failed only at execute): both now agree with execute.
  assert.ok(routerReads.length > 0, 'generator never admitted a router_local read on a read entry');
  assert.ok(ambiguousRefusals > 0, 'generator never produced an ambiguous identity on a read entry');
  // Pin the ambiguous case once so it is always exercised, whatever the generator draws.
  const docTarget = targets[2]!, duplicate = (mutability: 'read_only' | 'mutating') => ({ name: 'dup', version: '1.0.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: {}, resultSchema: {}, mutability }) as OperationCapability;
  const duplicated = { operations: [duplicate('read_only'), duplicate('mutating')] } as unknown as CapabilityCatalog, dupCall = { kind: 'operation', name: 'dup', version: '1.0.0', parameters: {} } as OperationOrCode;
  assert.equal(executionWrites(dupCall, duplicated, docTarget), true, 'an ambiguous identity is treated as writing');
  assert.throws(() => requireWorkingTarget({ entries: [{ entryId: 'e', target: docTarget, role: 'read', label: 'x', provenance: 'user' }] } as unknown as ConversationWorkingSet, docTarget, dupCall, duplicated),
    (error: unknown) => errorCode(error) === 'operation_identity_ambiguous', 'the working-set check refuses the ambiguous identity like execute');
  // Pin the router case: a router read-only operation declared for Rhino is admitted on a read router_local entry.
  const router = targets[0]!, routerCatalog = { operations: [{ name: 'status', version: '1.0.0', source: 'router', targetKind: 'Rhino', scope: 'Host', parameterSchema: {}, resultSchema: {}, mutability: 'read_only' }] } as unknown as CapabilityCatalog;
  const statusCall = { kind: 'operation', name: 'status', version: '1.0.0', parameters: {} } as OperationOrCode;
  assert.equal(executionWrites(statusCall, routerCatalog, router), false);
  assert.doesNotThrow(() => requireWorkingTarget({ entries: [{ entryId: 'r', target: router, role: 'read', label: 'x', provenance: 'user' }] } as unknown as ConversationWorkingSet, router, statusCall, routerCatalog));
  assert.throws(() => findExecutionOperation(duplicated, docTarget, 'dup', '1.0.0'), /operation_identity_ambiguous/, 'execute refuses the ambiguous identity before dispatch');
  for (const value of ['none:write:working_set_target_required', 'reference:read:working_set_target_required', 'read:write:working_set_read_only', 'read:read:allowed', 'edit:write:allowed', 'output:write:allowed']) assert.ok(seen.has(value), 'generator never produced ' + value);
});

// ---------------------------------------------------------------------------------------------------------------
// H10 — conflict/busy rejections are retried at most three consecutive times and then reported to the parent;
// each dispatched write is its own call (its own undo checkpoint) attributed to its package and step.
// ---------------------------------------------------------------------------------------------------------------

type Outcome = 'ok' | 'conflict_error' | 'busy_error' | 'conflict_result' | 'busy_result' | 'other_error' | 'other_failure';
const CONFLICTS: ReadonlySet<Outcome> = new Set(['conflict_error', 'busy_error', 'conflict_result', 'busy_result']);

test('H10: conflicts are retried at most three consecutive times per target, then reported and refused before dispatch; every dispatched write is separately attributed to its package and step (property)', async t => {
  let reports = 0, refusals = 0;
  for (const seed of [8, 64, 512, 4096, 32768, 262144, 99, 999]) {
    const rng = random(seed), store = tempStore(t), runId = 'run-h10-' + seed, taskId = 'task-' + seed;
    const pkg = 'pkg-' + seed, stepId = rng.chance(.7) ? 'step-' + seed : undefined;
    store.put('worker_task_package', taskId, { runId, taskId, workPackageId: pkg, ...(stepId ? { stepId } : {}) });
    const task = { id: taskId, scope: { runId }, input: { instruction: 'x', inputRefs: [] } } as unknown as TaskRecord;
    const attributions: { key: string; stepId?: string; workPackageId: string; host: boolean }[] = [];
    const dispatched: { toolCallId: string; targetRef: string }[] = [];
    let next: Outcome = 'ok';
    const port: WorkerHostPort = {
      targets: async () => ({}),
      attribute: (_runId, key, step, workPackageId, host) => { attributions.push({ key, ...(step ? { stepId: step } : {}), workPackageId, host }); },
      execute: async (_runId, toolCallId, _call, _bindings, targetRef) => {
        dispatched.push({ toolCallId, targetRef });
        switch (next) {
          case 'ok': return { snapshot: { outcome: 'succeeded' } } as never;
          case 'conflict_error': fail(409, rng.pick(['TargetGenerationMismatch', 'TargetChanged', 'target_stale', 'target_generation_conflict']), 'conflict', 'conflict');
          case 'busy_error': fail(409, rng.pick(['TargetAiMoGHBusy', 'RouterBusy', 'HostBusy']), 'busy', 'busy');
          case 'conflict_result': return { snapshot: { outcome: 'failed', error: { code: 'TargetGenerationMismatch', category: 'conflict' } }, report: { code: 'TargetGenerationMismatch' } } as never;
          case 'busy_result': return { snapshot: { outcome: 'failed', error: { code: 'HostQueueFull', category: 'busy' } } } as never;
          case 'other_error': fail(409, 'working_set_read_only', 'conflict', 'not granted');
          default: return { snapshot: { outcome: 'failed', error: { code: 'CompileFailed', category: 'execution' } }, report: { code: 'CompileFailed' } } as never;
        }
      },
    };
    const tool = workerHostTools(store, port, task).find(value => value.name === 'aimo_host_execute')!;
    const model = new Map<string, { consecutive: number; reported: boolean }>();
    for (let call = 0; call < 60; call++) {
      const targetRef = rng.pick(['tref-a', 'tref-b', 'tref-c']);
      const state = model.get(targetRef) ?? { consecutive: 0, reported: false }; model.set(targetRef, state);
      next = rng.pick<Outcome>(['ok', 'conflict_error', 'busy_error', 'conflict_result', 'busy_result', 'conflict_error', 'other_error', 'other_failure']);
      const callId = 'call-' + call, before = dispatched.length, where = `seed ${seed} call ${call} ${next} on ${targetRef}`;
      let thrown: unknown, result: { isError?: boolean; content: { text: string }[] } | undefined;
      try { result = await tool.execute(callId, { targetRef, operationOrCode: { kind: 'operation', name: 'write', version: '1.0.0', parameters: {} }, inputBindings: [] } as never, undefined, undefined, undefined as never) as never; }
      catch (error) { thrown = error; }
      if (state.reported) {
        refusals++;
        assert.equal(errorCode(thrown), 'worker_conflict_reported', `${where}: a reported target was written again`);
        assert.equal(dispatched.length, before, `${where}: dispatched after the conflict was reported`);
        continue;
      }
      assert.equal(dispatched.length, before + 1, `${where}: not dispatched exactly once`);
      assert.equal(dispatched.at(-1)!.toolCallId, 'w:' + taskId + ':' + callId, where);
      const attribution = attributions.at(-1)!;
      assert.deepEqual(attribution, { key: 'tool:w:' + taskId + ':' + callId, ...(stepId ? { stepId } : {}), workPackageId: pkg, host: true }, `${where}: attribution`);
      if (CONFLICTS.has(next)) {
        state.consecutive++;
        const detail = JSON.parse((result ?? { content: [{ text: '{}' }] }).content[0]!.text) as { conflict?: { consecutive: number; limit: number; next: string } };
        assert.equal(thrown, undefined, `${where}: a conflict must come back as a result for the worker to re-read`);
        assert.equal(detail.conflict?.consecutive, state.consecutive, `${where}: consecutive count`);
        if (state.consecutive >= MAX_CONFLICT_RETRIES) { state.reported = true; reports++; assert.equal(detail.conflict?.next, 'reported_to_parent_stop_writing', where); }
        else assert.equal(detail.conflict?.next, 'reread_with_aimo_host_targets_then_retry', where);
      } else {
        state.consecutive = 0;
        if (next === 'other_error') assert.equal(errorCode(thrown), 'working_set_read_only', `${where}: a refusal must surface unchanged`);
        else assert.equal(thrown, undefined, where);
      }
      assert.ok(state.consecutive <= MAX_CONFLICT_RETRIES, `${where}: ${state.consecutive} consecutive conflicts dispatched`);
    }
    // Reports: one per exhausted target, attributed to the package and step, each with exactly three codes.
    const recorded = workerConflictReports(store, taskId);
    assert.deepEqual(recorded.map(report => report.targetRef).sort(), [...model].filter(([, value]) => value.reported).map(([targetRef]) => targetRef).sort(), `seed ${seed}: reports`);
    for (const report of recorded) {
      assert.equal(report.workPackageId, pkg); assert.equal(report.stepId, stepId); assert.equal(report.codes.length, MAX_CONFLICT_RETRIES);
    }
    // Every dispatched call is distinct: its own execution, its own undo checkpoint.
    assert.equal(new Set(dispatched.map(value => value.toolCallId)).size, dispatched.length, `seed ${seed}: two writes shared one call identity`);
  }
  assert.ok(reports > 3 && refusals > 3, `coverage reports=${reports} refusals=${refusals}`);
});

// ---------------------------------------------------------------------------------------------------------------
// H11 — evidence attribution is decided only by workPackageId/stepId, independent of completion order and of
// which leaf is in progress, including results arriving after their step completed.
// ---------------------------------------------------------------------------------------------------------------

type Evidence = { kind: 'call' | 'execution' | 'candidate' | 'message'; stepIndex: number; pkg: string; host: boolean; ident: string };
interface Attribution { calls: string[]; artifacts: string[]; messages: string[] }

async function replayEvidence(t: TestContext, seed: number, order: Evidence[], rng: Rng, leaves: number, bound: Map<number, string>): Promise<Attribution[]> {
  const store = tempStore(t), progress = new TaskProgress(store, true);
  const run = { run: { runId: 'run-h11-' + seed, conversationId: 'conversation-h11-' + seed, frozenInput: { intent: '生成体量并检查约束' }, phase: 'running', cancelSummary: { requested: false }, executionSummaries: [] } } as unknown as RunRecord;
  const runId = run.run.runId;
  store.put('run', runId, run);
  const call = (args: unknown) => progress.mutate(run, id(), args);
  for (let index = 0; index < leaves; index++) await call({ action: 'create', subject: '步骤 ' + (index + 1), ...(index % 2 ? { delivery: 'host' } : {}) });
  const stepOf = (index: number) => progress.record(runId)!.mapping[String(index + 1)]!;
  for (const [index, pkg] of bound) progress.bindStep(runId, stepOf(index), pkg);
  for (const item of order) {
    // The parent works its own leaves meanwhile: starting, completing and reopening steps in any order.
    for (let noise = rng.int(3); noise > 0; noise--) {
      const taskId = 1 + rng.int(leaves);
      try { await call(rng.pick([{ action: 'update', id: taskId, status: 'in_progress' }, { action: 'update', id: taskId, status: 'completed' }, { action: 'update', id: taskId, status: 'pending', reason: '重新安排' }])); } catch { /* A refused transition is part of the noise. */ }
      if (rng.chance(.3)) progress.associate(runId, 'tool:parent-' + id(), rng.chance(.5));
    }
    const stepId = stepOf(item.stepIndex), generation = String(progress.record(runId)!.generation);
    if (item.kind === 'call') progress.attribute(runId, 'tool:w:' + item.ident, stepId, item.pkg, item.host);
    else if (item.kind === 'execution') {
      const toolCallId = 'w:' + item.ident, executionId = 'exec-' + item.ident;
      progress.attribute(runId, 'tool:' + toolCallId, stepId, item.pkg, true);
      store.put('execution', executionId, { toolCallId, submit: { runId, executionId }, snapshot: { outcome: 'succeeded', resultCompleteness: 'complete', dispatchState: 'terminal', artifactRefs: [] } } as unknown as ExecutionRecord);
      progress.artifactAvailable({ artifactId: 'art-' + item.ident, version: 1, sourceRunId: runId, sourceExecutionId: executionId } as never);
    } else if (item.kind === 'candidate') {
      store.put('candidate_origin', 'cand-' + item.ident + ':1', { runId, taskId: 'task-' + item.ident, toolCallId: 'delegate-' + item.ident, generation, workPackageId: item.pkg, stepId });
      progress.artifactAvailable({ artifactId: 'cand-' + item.ident, version: 1, sourceRunId: runId } as never);
    } else {
      const messageId = 'msg-' + item.ident;
      progress.attribute(runId, 'message:' + messageId, stepId, item.pkg);
      progress.delivered({ messageId, runId, role: 'assistant', text: '结果 ' + item.ident, artifactRefs: [], createdAt: now() } as never);
    }
  }
  const steps = progress.record(runId)!.plan.steps.filter(step => step.kind !== 'group');
  return Array.from({ length: leaves }, (_, index) => {
    const step = steps.find(value => value.stepId === stepOf(index))!;
    return { calls: step.toolCallIds.filter(value => value.startsWith('w:')).sort(), artifacts: step.artifactRefs.map(ref => ref.artifactId).filter(value => /^(art|cand)-/.test(value)).sort(), messages: step.messageIds.filter(value => value.startsWith('msg-')).sort() };
  });
}

test('H11: worker evidence lands on the step named by its workPackageId/stepId whatever the completion order, the parent\'s in-progress leaf or late arrival (property)', { timeout: 180_000 }, async t => {
  for (const seed of [21, 34, 55, 89, 144, 233]) {
    const rng = random(seed), leaves = 3 + rng.int(4);
    const bound = new Map<number, string>();
    for (let index = 0; index < leaves; index++) if (rng.chance(.6)) bound.set(index, 'pkg-' + rng.int(3));
    const items: Evidence[] = Array.from({ length: 10 + rng.int(12) }, (_, index) => {
      const stepIndex = rng.int(leaves);
      return { kind: rng.pick(['call', 'execution', 'candidate', 'message'] as const), stepIndex, pkg: bound.get(stepIndex) ?? 'pkg-free-' + rng.int(2), host: rng.chance(.5), ident: seed + '-' + index };
    });
    const expected: Attribution[] = Array.from({ length: leaves }, (_, index) => {
      const own = items.filter(item => item.stepIndex === index);
      return { calls: own.filter(item => item.kind === 'call' || item.kind === 'execution').map(item => 'w:' + item.ident).sort(),
        artifacts: own.filter(item => item.kind === 'execution' || item.kind === 'candidate').map(item => (item.kind === 'execution' ? 'art-' : 'cand-') + item.ident).sort(),
        messages: own.filter(item => item.kind === 'message').map(item => 'msg-' + item.ident).sort() };
    });
    const first = await replayEvidence(t, seed, items, random(seed * 3), leaves, bound);
    const second = await replayEvidence(t, seed, rng.shuffle(items), random(seed * 7), leaves, bound);
    assert.deepEqual(first, expected, `seed ${seed}: attribution differs from the declared identities`);
    assert.deepEqual(second, expected, `seed ${seed}: another arrival order and parent progress changed the attribution`);
  }
});
