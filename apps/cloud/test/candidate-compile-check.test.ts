// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { TaskRecord, TaskScope, WorkerModelPolicy } from '@aimo/agent-orchestrator';
import { Artifacts } from '../src/artifacts.js';
import { Auth, credentialHash } from '../src/auth.js';
import { CloudSubagents } from '../src/subagents/bridge.js';
import { indexWorkerTask } from '../src/subagents/policy-projection.js';
import type { CandidateValidation } from '../src/subagents/compile-sidecar.js';
import { CompileSidecar } from '../src/subagents/compile-sidecar.js';
import { loadBundle } from '../src/pi.js';
import { id, Store } from '../src/store.js';
import type { RunRecord } from '../src/records.js';

const model = { provider: 'candidate-check', id: 'worker' };
/** Rewrite a stored task the way the bridge adapter does: record and run/live indexes in one transaction. */
const putTask = (store: Store, record: object) => store.transaction(() => { store.put('worker_task', (record as TaskRecord).id, record); indexWorkerTask(store, record as TaskRecord); });
const policy: WorkerModelPolicy = { allowed: [model], serviceFastModel: model, revision: 'candidate-check-v1' };
const verdict = (validation: CandidateValidation['validation'], extra: Partial<CandidateValidation> = {}): CandidateValidation =>
  ({ validation, diagnostics: [], references: { 'RhinoCommon.dll': '8.0' }, hostVersion: 'unknown', ...extra });

/** A sidecar stand-in: records what it was asked and answers with a fixed verdict. */
class StubSidecar extends CompileSidecar {
  readonly asked: { source: string; lane: string | undefined }[] = [];
  constructor(private readonly answer: CandidateValidation) { super({ service: '', references: '', disabled: 'unused' }); }
  override async compile(source: string, lane: string | undefined): Promise<CandidateValidation> {
    this.asked.push({ source, lane });
    return CompileSidecar.supportsLane(lane) ? this.answer : verdict('not_run', { reason: 'lane_not_supported:' + lane, references: {} });
  }
}

async function fixture(t: { after(fn: () => void): void }, sidecar: CompileSidecar | undefined, skillHints?: string[]) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-candidate-check-'));
  const store = new Store(directory, true);
  const scope: TaskScope = { principalId: 'owner', projectId: 'project', conversationId: id(), runId: id() };
  const auth = new Auth(store, [{ principalId: scope.principalId, accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('test-only') }]);
  const artifacts = new Artifacts(store, auth, 'http://127.0.0.1:1', () => {});
  const bundle = loadBundle();
  const run = { projectId: scope.projectId, principalId: scope.principalId, bundle, modelState: 'running', metrics: { modelTurns: 0, invalidToolCalls: 0 },
    run: { runId: scope.runId, conversationId: scope.conversationId, phase: 'running', cancelSummary: { requested: false }, executionSummaries: [], artifactRefs: [], frozenInputRefs: [] } } as unknown as RunRecord;
  store.put('run', scope.runId, run);
  store.put('conversation', scope.conversationId, { summary: { conversationId: scope.conversationId }, agentId: id() });

  const workers = new CloudSubagents({ store, artifacts, candidates: artifacts, configuration: { policy }, authorize: () => {}, publish: () => {}, ...(sidecar ? { compileSidecar: sidecar } : {}) });
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const saved: Record<string, unknown>[] = [];
  runtime.registerProvider(model.provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: [{ id: model.id, name: model.id, reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32768, maxTokens: 1024 }],
    streamSimple: (selected, context) => {
      const stream = createAssistantMessageEventStream();
      const results = context.messages.filter(message => message.role === 'toolResult');
      for (const message of results.slice(saved.length)) {
        const text = (message.content as { type: string; text?: string }[]).find(part => part.type === 'text')?.text ?? '{}';
        try { saved.push(JSON.parse(text)); } catch { saved.push({}); }
      }
      const done = saved.length > 0;
      const content = done
        ? [{ type: 'text' as const, text: 'Saved.' }]
        : [{ type: 'toolCall' as const, id: 'candidate-call', name: 'aimo_create_candidate', arguments: pending }];
      const message = { role: 'assistant' as const, content, api: 'openai-completions' as const, provider: selected.provider, model: selected.id,
        stopReason: done ? 'stop' as const : 'toolUse' as const, timestamp: Date.now(), usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: message.stopReason, message });
      return stream;
    },
  });
  await runtime.setRuntimeApiKey(model.provider, 'test-only');
  workers.attach(runtime);
  let pending: Record<string, unknown> = {};
  const save = async (args: Record<string, unknown>) => {
    pending = args; saved.length = 0;
    const [task] = workers.manager.submit(scope, 'save-' + id(), [{ instruction: 'Write a candidate.', inputRefs: [], ...(skillHints ? { skillHints } : {}) }], policy);
    await workers.manager.wait(scope, [task!.id], 'all', 20_000);
    return { result: saved[0] as { artifactRef?: unknown; validation?: string; reason?: string } | undefined, taskId: task!.id };
  };
  // One hook, ordered: stop the orchestrator before the store it reads from goes away.
  t.after(() => { workers.manager.shutdown(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { save, store, workers, scope };
}

test('a declared Rhino lane is compile-checked and the verdict reaches the worker', async t => {
  const sidecar = new StubSidecar(verdict('errors', { diagnostics: [{ line: 5, column: 12, code: 'CS1061', message: 'no HealNakedEdges', severity: 'error' }] }));
  const { save } = await fixture(t, sidecar);
  const { result } = await save({ name: 'a.cs', content: '// candidate', lane: 'CSharpCode' });
  assert.equal(result?.validation, 'errors', 'the worker is told its candidate does not compile, in its own turn');
  assert.deepEqual(sidecar.asked, [{ source: '// candidate', lane: 'CSharpCode' }]);
  assert.ok(result?.artifactRef, 'the candidate is still saved: the check reports, it does not veto');
});

test('an undeclared lane is not guessed, and skill hints are the only other honest signal', async t => {
  const guessed = new StubSidecar(verdict('compiled'));
  const { save: withoutHints } = await fixture(t, guessed);
  const bare = await withoutHints({ name: 'a.cs', content: '// candidate' });
  assert.equal(bare.result?.validation, 'not_run');
  assert.equal(bare.result?.reason, 'lane_undeclared', 'checking against the wrong references would invent faults');
  assert.deepEqual(guessed.asked, [], 'the sidecar is not even asked');

  const hinted = new StubSidecar(verdict('compiled'));
  const { save: withHints } = await fixture(t, hinted, ['aimo-rhino-executor', 'aimo-design']);
  const inferred = await withHints({ name: 'a.cs', content: '// candidate' });
  assert.equal(inferred.result?.validation, 'compiled');
  assert.equal(hinted.asked[0]?.lane, 'CSharpCode');
});

test('a Grasshopper candidate is sent to the check under its own lane', async t => {
  // Run 1580d00f: every GhCode candidate came back lane_not_supported, so a CS0029 reached the host.
  const sidecar = new StubSidecar(verdict('compiled'));
  const { save } = await fixture(t, sidecar, ['aimo-gh-executor']);
  const { result } = await save({ name: 'a.cs', content: '// gh candidate' });
  assert.equal(result?.validation, 'compiled');
  assert.equal(sidecar.asked[0]?.lane, 'GhCode', 'never checked against the Rhino lane');
});

test('with no sidecar the save behaves exactly as it did before the check existed', async t => {
  const { save } = await fixture(t, undefined);
  const { result } = await save({ name: 'a.cs', content: '// candidate', lane: 'CSharpCode' });
  assert.equal(result?.validation, 'not_run');
  assert.equal(result?.reason, 'sidecar_absent');
  assert.ok(result?.artifactRef);
});

test('the verdict is recorded with the candidate so a replay cannot answer differently', async t => {
  const sidecar = new StubSidecar(verdict('compiled'));
  const { save, store } = await fixture(t, sidecar);
  const { result, taskId } = await save({ name: 'a.cs', content: '// candidate', lane: 'CSharpCode' });
  assert.equal(result?.validation, 'compiled');
  const receipt = store.get<{ validation?: CandidateValidation }>('worker_candidate_call', taskId + ':candidate-call');
  assert.equal(receipt?.validation?.validation, 'compiled', 'the receipt carries the verdict the original save recorded');
  assert.equal(sidecar.asked.length, 1);
});

/**
 * The orchestrator swallows exceptions from its `changed` callback on purpose, so a projection that
 * throws does not surface as an error — it silently stops updating the parent's view of its workers.
 * That makes contract drift between the verdict we record and the verdict we publish invisible, which
 * is exactly how `hostVersion` slipped through once. Assert the projection round-trips.
 */
test('the recorded verdict survives the contract projection', async t => {
  const { aggregateValidation, projectWorkerTask } = await import('../src/subagents/bridge.js');
  const sidecar = new StubSidecar(verdict('errors', { diagnostics: [{ line: 5, column: 12, code: 'CS1061', message: 'no HealNakedEdges', severity: 'error' }] }));
  const { save, store, workers, scope } = await fixture(t, sidecar);
  const { taskId } = await save({ name: 'a.cs', content: '// candidate', lane: 'CSharpCode' });
  const record = store.require<{ result?: { text: string } }>('worker_task', taskId);
  record.result ??= { text: 'done' };
  putTask(store, record);

  const receipts = [store.require<{ validation?: CandidateValidation }>('worker_candidate_call', taskId + ':candidate-call')];
  const aggregate = aggregateValidation(receipts as never);
  assert.equal(aggregate?.validation, 'errors');
  // Throws if the published shape and the recorded shape have drifted.
  const summary = projectWorkerTask(store.require('worker_task', taskId), aggregate);
  assert.equal(summary.result?.validation?.validation, 'errors');
  assert.equal(summary.result?.validation?.diagnostics[0]?.code, 'CS1061');
  assert.ok(workers.snapshot(scope.runId).length >= 1, 'the snapshot projects without throwing');
});

/**
 * 3.5's readiness projection, held back until the 4.5 real-machine gate passed (it now has: run
 * `0ccceeb7` loaded and ran a `compiled` candidate on windows-test-host, and the host's own compiler agreed).
 *
 * The rule has two halves and the second one matters more: only a `compiled` candidate is announced as
 * ready for review, *and* a task whose candidate does not compile is still announced. Dropping the
 * notice entirely would be the worse bug — the parent would wait forever for a worker that already
 * finished.
 */
test('only a compiled candidate is announced as ready, and a failing one is still announced', async t => {
  const failing = new StubSidecar(verdict('errors', { diagnostics: [{ line: 13, column: 14, code: 'CS1061', message: 'no HealNakedEdges', severity: 'error' }] }));
  const { save, store, workers, scope } = await fixture(t, failing);
  const { taskId } = await save({ name: 'a.cs', content: '// candidate', lane: 'CSharpCode' });

  // Finish the task the way the orchestrator does, so it reaches the parent's inbox at all.
  const record = store.require<{ result?: { text: string; artifactRefs?: unknown[] }; state: string; revision: number }>('worker_task', taskId);
  const candidates = store.get<unknown[]>('worker_candidates', taskId) ?? [];
  record.result = { text: 'done', artifactRefs: candidates };
  record.state = 'succeeded';
  putTask(store, record);
  store.put('worker_inbox', taskId, { taskId, revision: record.revision });

  const [notice] = workers.inbox(scope.runId);
  assert.ok(notice, 'a worker that finished is always announced; silence would strand the parent');
  const content = JSON.parse(notice.content) as { candidateReady?: boolean; candidateNotice?: string; result?: { validation?: CandidateValidation } };
  assert.equal(content.candidateReady, false, 'a candidate that does not compile is not ready for review');
  assert.equal(content.result?.validation?.validation, 'errors', 'the verdict travels with the notice');
  assert.equal(content.result?.validation?.diagnostics[0]?.line, 13, 'so does the line to fix');
  assert.match(content.candidateNotice!, /不要直接执行/);
});

test('an unchecked candidate is never announced as ready', async t => {
  const { save, store, workers, scope } = await fixture(t, undefined);   // no sidecar at all
  const { taskId } = await save({ name: 'a.cs', content: '// candidate', lane: 'CSharpCode' });
  const record = store.require<{ result?: unknown; state: string; revision: number }>('worker_task', taskId);
  record.result = { text: 'done', artifactRefs: store.get<unknown[]>('worker_candidates', taskId) ?? [] };
  record.state = 'succeeded';
  putTask(store, record);
  store.put('worker_inbox', taskId, { taskId, revision: record.revision });

  const content = JSON.parse(workers.inbox(scope.runId)[0]!.content) as { candidateReady?: boolean; candidateNotice?: string };
  assert.equal(content.candidateReady, false, 'not_run means nothing was checked, which is not a pass');
  assert.match(content.candidateNotice!, /未检查不等于通过/);
});

test('a compiled candidate is announced as ready, and a task with no candidate says nothing either way', async t => {
  const sidecar = new StubSidecar(verdict('compiled'));
  const { save, store, workers, scope } = await fixture(t, sidecar);
  const { taskId } = await save({ name: 'a.cs', content: '// candidate', lane: 'CSharpCode' });
  const record = store.require<{ result?: unknown; state: string; revision: number }>('worker_task', taskId);
  record.result = { text: 'done', artifactRefs: store.get<unknown[]>('worker_candidates', taskId) ?? [] };
  record.state = 'succeeded';
  putTask(store, record);
  store.put('worker_inbox', taskId, { taskId, revision: record.revision });
  const ready = JSON.parse(workers.inbox(scope.runId)[0]!.content) as { candidateReady?: boolean; candidateNotice?: string };
  assert.equal(ready.candidateReady, true);
  assert.equal(ready.candidateNotice, undefined, 'a ready candidate needs no warning attached');

  // A research task that saved no candidate is not a candidate at all: the field stays absent rather
  // than claiming either readiness or failure about something that was never produced.
  record.result = { text: 'a written answer', artifactRefs: [] };
  putTask(store, record);
  const plain = JSON.parse(workers.inbox(scope.runId)[0]!.content) as { candidateReady?: boolean };
  assert.equal('candidateReady' in plain, false);
});
