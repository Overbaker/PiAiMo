// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveWorkerModel } from '@aimo/agent-orchestrator';
import type { WorkerModelPolicy, TaskRecord } from '@aimo/agent-orchestrator';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { Store, CloudError } from '../src/store.js';
import { workerModelCatalog, recordWorkerPolicySnapshot, workerPolicyDiagnostics, recordOrchestrationDecision, UNEXPLAINED, indexWorkerTask } from '../src/subagents/policy-projection.js';
import type { WorkerCapacity } from '@aimo/agent-orchestrator';

const fast = { provider: 'fixture', id: 'fast' }, other = { provider: 'fixture', id: 'other' };
const policy: WorkerModelPolicy = { revision: 'r1', allowed: [fast, other], aliases: { fastAlias: fast, otherAlias: other }, serviceFastModel: 'fastAlias' };
const rejects = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
function fixture(t: { after(fn: () => void): void }) { const path = mkdtempSync(join(tmpdir(), 'worker-projection-')); const store = new Store(path, true); t.after(() => { store.close(); rmSync(path, { recursive: true, force: true }); }); return store; }

test('effective catalog identity agrees with dispatch for service alias, override, lock, and disabled', () => {
  for (const candidate of [policy, { ...policy, fastModel: 'otherAlias' }, { ...policy, fastModel: 'otherAlias', lockedModel: 'fastAlias' }]) {
    assert.deepEqual(workerModelCatalog(candidate).defaultModel, resolveWorkerModel(candidate).model);
  }
  assert.deepEqual(workerModelCatalog(policy).defaultModel, fast);
  assert.deepEqual(workerModelCatalog({ ...policy, fastModel: other }).defaultModel, other);
  assert.deepEqual(workerModelCatalog({ ...policy, fastModel: other, lockedModel: fast }).defaultModel, fast);
  assert.deepEqual(workerModelCatalog(undefined), { enabled: false, models: [] });
  assert.deepEqual(workerModelCatalog({ allowed: [fast], revision: 'no-default' }), { enabled: true, models: [fast] });
  assert.throws(() => workerModelCatalog({ ...policy, allowed: [other] }), /worker_model_not_allowed/);
  assert.throws(() => resolveWorkerModel({ ...policy, lockedModel: fast }, other), /worker_model_policy_conflict/);
});

test('historical runs remain unknown and offline availability never claims network or quota health', t => {
  const store = fixture(t);
  assert.deepEqual(workerPolicyDiagnostics(store, 'old').policy, { state: 'unknown', reason: 'historical_snapshot_missing' });
  const unobserved = recordWorkerPolicySnapshot(store, 'new', policy);
  assert.equal(unobserved.toolExposure.state, 'unknown');
  assert.equal(unobserved.availability.scope, 'not_checked');
  const runtime = { getModel: (provider: string, id: string) => id === 'fast' ? { provider, id } : undefined, hasConfiguredAuth: () => true } as unknown as ModelRuntime;
  const snapshot = recordWorkerPolicySnapshot(store, 'new', policy, { runtime, toolNames: ['aimo_execute', 'aimo_delegate', 'aimo_subagent_results', 'aimo_subagent_control'] });
  assert.equal(snapshot.policyRevision, 'r1');
  assert.equal(snapshot.requestedDefault, 'fastAlias');
  assert.deepEqual(snapshot.defaultModel, fast);
  assert.equal(snapshot.availability.network, 'unknown');
  assert.equal(snapshot.availability.models[0]!.catalog, 'present');
  assert.equal(snapshot.availability.models[1]!.catalog, 'absent');
  assert.equal(snapshot.availability.models[1]!.configuredAuth, 'present');
  assert.deepEqual(snapshot.toolExposure.names, ['aimo_delegate', 'aimo_subagent_control', 'aimo_subagent_results']);
  assert.equal(snapshot.toolExposure.scope, 'bridge_returned');
  assert.equal(workerPolicyDiagnostics(store, 'new').requestEvidence.length, 0);
  assert.equal(workerPolicyDiagnostics(store, 'old').policy.state, 'unknown');
  for (let i = 0; i < 18; i++) recordWorkerPolicySnapshot(store, 'new', policy);
  const history = workerPolicyDiagnostics(store, 'new').policy;
  assert.equal(history.state === 'observed' && history.snapshots.length, 16);
  assert.equal(history.state === 'observed' && history.dropped, 4);
});

test('decision attaches to an existing call, replays once, and records unknown instead of invented rationale', t => {
  const store = fixture(t);
  recordOrchestrationDecision(store, 'run', 'call', 'aimo_create_code', { mode: 'direct', reason: 'Short diagnostic with no independent candidate.' });
  recordOrchestrationDecision(store, 'run', 'call', 'aimo_create_code', { mode: 'direct', reason: 'Short diagnostic with no independent candidate.' });
  recordOrchestrationDecision(store, 'run', 'unspecified', 'aimo_create_program');
  const values = workerPolicyDiagnostics(store, 'run').decisions;
  assert.equal(values.length, 2);
  assert.equal(values[0]!.toolCallId, 'call');
  assert.equal(values[1]!.mode, 'unknown');
  assert.equal(values[1]!.reason, undefined);
  assert.equal(store.all('worker_task').length, 0);
  assert.equal(store.all('input_request').length, 0);
  assert.throws(() => recordOrchestrationDecision(store, 'run', 'call', 'aimo_create_code', { mode: 'direct', reason: 'Changed' }), rejects('orchestration_decision_replay_conflict'));
});

/** A capacity reading with everything in range; individual cases override the one field they are about. */
const capacityOf = (overrides: Partial<WorkerCapacity & { modelsAllowed: number }> = {}) => () => ({
  observedAt: '2026-09-21T00:00:00.000Z', admits: true, admissionOpen: true,
  queuedTotal: 0, queuedInRun: 0, liveInRun: 0, availableForAdmission: 128_000, reservationPerTask: 16_000,
  limits: { queued: 256, perRunQueued: 32, perRun: 4, runTokens: 128_000 }, modelsAllowed: 2, ...overrides,
});

test('a generation with no reason counts against the parent only when a worker was actually available', t => {
  const store = fixture(t);
  // Available: the parent wrote this itself while a worker could have taken it. That is the finding.
  recordOrchestrationDecision(store, 'run', 'had-capacity', 'aimo_create_code', undefined, capacityOf());
  // Nobody could have taken it — admission closed, queue full, budget gone, or no models configured.
  recordOrchestrationDecision(store, 'run', 'closed', 'aimo_create_code', undefined, capacityOf({ admits: false, admissionOpen: false }));
  recordOrchestrationDecision(store, 'run', 'no-models', 'aimo_create_program', undefined, capacityOf({ modelsAllowed: 0 }));
  // Delegation is not configured at all: the question cannot be answered, which is not a yes.
  recordOrchestrationDecision(store, 'run', 'unanswerable', 'aimo_create_code', undefined, () => undefined);
  recordOrchestrationDecision(store, 'run', 'no-observer', 'aimo_create_code');
  // A decision tool is not a generation: capacity is never even consulted for it.
  let asked = 0;
  recordOrchestrationDecision(store, 'run', 'decision-tool', 'aimo_execute', undefined, () => { asked++; return capacityOf()(); });
  assert.equal(asked, 0, 'only generation-scale calls pay for a capacity reading');

  const byCall = new Map(workerPolicyDiagnostics(store, 'run').decisions.map(value => [value.toolCallId, value]));
  assert.equal(byCall.get('had-capacity')!.mode, 'direct');
  assert.equal(byCall.get('had-capacity')!.reason, UNEXPLAINED);
  assert.equal(byCall.get('had-capacity')!.capacity?.availableForAdmission, 128_000, 'the snapshot that justified the count is kept with it');
  for (const id of ['closed', 'no-models', 'unanswerable', 'no-observer', 'decision-tool']) {
    assert.equal(byCall.get(id)!.mode, 'unknown', id + ' had no worker available, so it is not a finding');
    assert.equal(byCall.get(id)!.reason, undefined);
    assert.equal(byCall.get(id)!.capacity, undefined);
  }
});

test('a replay does not re-read capacity, so a faithful replay never becomes a conflict', t => {
  const store = fixture(t);
  recordOrchestrationDecision(store, 'run', 'call', 'aimo_create_code', undefined, capacityOf());
  // The second look legitimately differs — a worker finished, the budget moved — and must not matter.
  recordOrchestrationDecision(store, 'run', 'call', 'aimo_create_code', undefined, capacityOf({ admits: false, availableForAdmission: 0 }));
  const values = workerPolicyDiagnostics(store, 'run').decisions;
  assert.equal(values.length, 1);
  assert.equal(values[0]!.reason, UNEXPLAINED);
  assert.equal(values[0]!.capacity?.availableForAdmission, 128_000, 'the first reading stands; a replay observes nothing');
  // A replay that does assert something different is still a conflict.
  assert.throws(() => recordOrchestrationDecision(store, 'run', 'call', 'aimo_create_code', { mode: 'direct', reason: 'Now with a reason.' }), rejects('orchestration_decision_replay_conflict'));
});

test('fallback cannot duplicate active worker and integration requires reviewed same-run candidates', t => {
  const store = fixture(t);
  const task = { id: 'child', scope: { runId: 'run' }, state: 'running', acceptance: 'pending' } as TaskRecord;
  // Seed the way the bridge adapter writes: the record and its indexes together.
  const seed = () => store.transaction(() => { store.put('worker_task', task.id, task); indexWorkerTask(store, task); });
  seed();
  // Run-scoped readers go through the index, never a scan of every worker_task; an unindexed seed is invisible here.
  assert.deepEqual(workerPolicyDiagnostics(store, 'run').requestEvidence.map(evidence => evidence.taskId), ['child'], 'the seeded task must be indexed for its run');
  assert.throws(() => recordOrchestrationDecision(store, 'other-run', 'call', 'aimo_create_code', { mode: 'fallback', reason: 'Repair', workerTaskIds: [task.id] }), rejects('worker_scope_invalid'));
  assert.throws(() => recordOrchestrationDecision(store, 'run', 'call', 'aimo_create_code', { mode: 'fallback', reason: 'Repair', workerTaskIds: [task.id] }), rejects('worker_still_active'));
  task.state = 'succeeded'; seed();
  assert.throws(() => recordOrchestrationDecision(store, 'run', 'call', 'aimo_create_code', { mode: 'integrate', reason: 'Combine reviewed modules', workerTaskIds: [task.id] }), rejects('worker_candidate_not_accepted'));
  task.acceptance = 'accepted'; seed();
  recordOrchestrationDecision(store, 'run', 'call', 'aimo_create_code', { mode: 'integrate', reason: 'Combine reviewed modules', workerTaskIds: [task.id] });
  assert.equal(workerPolicyDiagnostics(store, 'run').decisions[0]!.mode, 'integrate');
  task.acceptance = 'superseded'; seed();
  recordOrchestrationDecision(store, 'run', 'call', 'aimo_create_code', { mode: 'integrate', reason: 'Combine reviewed modules', workerTaskIds: [task.id] });
  assert.equal(workerPolicyDiagnostics(store, 'run').decisions.length, 1, 'receipt replay preserves the original dispatch after later review changes');
});

test('bridge returns delegation guidance and persists the same effective lock before any child request', async t => {
  const { CloudSubagents } = await import('../src/subagents/bridge.js');
  const { Artifacts } = await import('../src/artifacts.js');
  const { Auth, credentialHash } = await import('../src/auth.js');
  const store = fixture(t);
  const artifacts = new Artifacts(store, new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('test-only') }]), 'http://127.0.0.1:1', () => {});
  const runId = 'guidance-run';
  store.put('run', runId, { principalId: 'owner', projectId: 'project', run: { runId, conversationId: 'conversation', phase: 'running', cancelSummary: { requested: false }, frozenInput: { workerConfig: { fastModel: 'otherAlias', lockedModel: 'fastAlias' } } } });
  const bridge = new CloudSubagents({ store, artifacts, candidates: artifacts, configuration: { policy }, authorize: () => {}, publish: () => {} });
  let refreshes = 0;
  const runtime = { refresh: async (options: { allowNetwork: boolean }) => { refreshes++; assert.equal(options.allowNetwork, false); }, getModel: (_provider: string, id: string) => ({ id }), hasConfiguredAuth: () => true } as unknown as ModelRuntime;
  const tools = await bridge.tools(runId, runtime);
  assert.equal(refreshes, 1);
  assert.deepEqual(tools.map(tool => tool.name), ['aimo_delegate', 'aimo_subagent_results', 'aimo_subagent_control', 'aimo_package_review'], 'aimo_package_review is the parent package review tool (add8c81)');
  const guidance = JSON.parse(tools[0]!.description.split('Configured model hints: ')[1]!);
  assert.deepEqual(guidance.defaultModel, fast);
  assert.equal(guidance.policyRevision, 'r1');
  const evidence = workerPolicyDiagnostics(store, runId);
  assert.deepEqual(evidence.policy.state === 'observed' && evidence.policy.snapshots[0]!.defaultModel, guidance.defaultModel);
  assert.equal(evidence.policy.state === 'observed' && evidence.policy.snapshots[0]!.availability.network, 'unknown');
  assert.equal(evidence.requestEvidence.length, 0);
  assert.equal(evidence.decisions.length, 0, 'tool exposure does not fabricate a scheduling decision');
  bridge.manager.shutdown();
});

test('production code has exactly one worker_task writer: the bridge adapter that indexes in the same transaction', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const writers: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { if (!['node_modules', 'dist'].includes(entry.name)) walk(path); continue; }
      if (!/\.(ts|mts|js)$/.test(entry.name)) continue;
      const count = (readFileSync(path, 'utf8').match(/\bput\(\s*['"]worker_task['"]/g) ?? []).length;
      if (count) writers.push(path.slice(root.length) + ':' + count);
    }
  };
  for (const source of ['apps/cloud/src', 'packages/agent-orchestrator/src']) walk(join(root, source));
  assert.deepEqual(writers, ['apps/cloud/src/subagents/bridge.ts:1'], 'every production worker_task write goes through the bridge adapter, which indexes it');
});
