// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { TaskRecord, TaskScope, WorkerModelPolicy } from '@aimo/agent-orchestrator';
import type { ArtifactRef } from '@aimo/contracts';
import { Artifacts } from '../src/artifacts.js';
import { Auth, credentialHash } from '../src/auth.js';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { CloudSubagents, workerScope, type WorkerStopAction } from '../src/subagents/bridge.js';
import { readWorkerConfiguration } from '../src/subagents/config.js';
import { correctionInstruction, packageState, stateSentence } from '../src/subagents/correction.js';
import type { DecisionPort } from '../src/subagents/decision-gates.js';
import { admitWorkerExecution, markReceiptsDelivered, packageReceipts, RECEIPT_DETAIL_LIMIT, syncPackageReceipts } from '../src/subagents/execution-receipts.js';
import { markSteersConsumed, packageTransport, recordTransportFailure, reserveTransportResume, steersToCarry, taskSteers } from '../src/subagents/handoff.js';
import { markedSteer, steerToken } from '@aimo/agent-orchestrator/pi';
import { fail } from '../src/store.js';
import { mentionedUuids, unauthorizedArtifactIds } from '../src/subagents/reference-authorization.js';
import { getPackage, linkTask, type WorkPackage } from '../src/subagents/work-packages.js';
import { indexWorkerTask } from '../src/subagents/policy-projection.js';
import { workerCallId } from '../src/subagents/worker-host-tools.js';
import { loadBundle } from '../src/pi.js';
import { id, now, Store } from '../src/store.js';

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
function prng(seed: number): () => number {
  return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const eventually = async (check: () => boolean, message: string) => { const end = Date.now() + 8000; while (!check()) { if (Date.now() >= end) throw new Error(message); await new Promise(resolve => setTimeout(resolve, 10)); } };

interface Fixture { directory: string; store: Store; artifacts: Artifacts; workers: CloudSubagents; scope: TaskScope; record: RunRecord; runtime: ModelRuntime; provider: string; policy: WorkerModelPolicy; hold: { release(): void; held: boolean } }
interface FixtureOptions { handoffIntegrityAccepted?: boolean; limits?: { perRun?: number }; authorize?: (record: RunRecord, ref?: ArtifactRef) => void; referenceAuthorized?: (record: RunRecord, artifactId: string) => boolean; decide?: DecisionPort }
async function fixture(t: import('node:test').TestContext, options: FixtureOptions = {}): Promise<Fixture> {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-handoff-')); const store = new Store(directory, true);
  const account = { principalId: 'handoff-owner', accountName: 'handoff-owner', displayName: 'Handoff owner', credentialHash: credentialHash('test-only') };
  const auth = new Auth(store, [account]); const artifacts = new Artifacts(store, auth, 'http://127.0.0.1:1', () => {});
  const scope: TaskScope = { principalId: account.principalId, projectId: 'project-a', conversationId: id(), runId: id() };
  const record = { projectId: scope.projectId, principalId: scope.principalId, bundle: loadBundle(), modelState: 'running', metrics: {}, run: {
    runId: scope.runId, conversationId: scope.conversationId, phase: 'accepted', outcome: null, acceptedAt: now(), revision: 0, eventCursor: 0,
    frozenInput: { clientRequestId: id(), intent: 'Handoff fixture.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] },
    frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: false, executions: [] },
  } } as unknown as RunRecord;
  store.put('run', scope.runId, record);
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'handoff-' + id().slice(0, 8);
  // Workers wait on `hold` before answering, so a test can observe them while they are live.
  let release!: () => void; let gate = new Promise<void>(resolve => { release = resolve; });
  const hold = { held: false, release: () => { release(); gate = Promise.resolve(); } };
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: [{ id: 'worker', name: 'worker', reasoning: false, input: ['text'], cost, contextWindow: 65536, maxTokens: 1024 }],
    streamSimple: model => {
      const stream = createAssistantMessageEventStream();
      const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'ok' }], api: 'openai-completions' as const, provider, model: model.id, stopReason: 'stop' as const, timestamp: Date.now(), usage: { input: 3, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 5, cost: { ...cost, total: 0 } } };
      stream.push({ type: 'start', partial: message });
      void (hold.held ? gate : Promise.resolve()).then(() => stream.push({ type: 'done', reason: 'stop', message }));
      return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const policy: WorkerModelPolicy = { allowed: [{ provider, id: 'worker' }], revision: 'handoff-v1' };
  const workers = new CloudSubagents({ store, artifacts, candidates: artifacts, configuration: { policy, ...(options.handoffIntegrityAccepted !== undefined ? { handoffIntegrityAccepted: options.handoffIntegrityAccepted } : {}), ...(options.limits ? { limits: options.limits } : {}) }, authorize: options.authorize ?? (() => {}), publish: () => {},
    ...(options.referenceAuthorized ? { referenceAuthorized: options.referenceAuthorized } : {}), ...(options.decide ? { decide: options.decide } : {}) });
  workers.attach(runtime);
  t.after(async () => { hold.release(); workers.manager.shutdown(); await workers.manager.settled(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { directory, store, artifacts, workers, scope, record, runtime, provider, policy, hold };
}
async function call(tools: ToolDefinition[], name: string, args: unknown): Promise<{ text: string; code?: string }> {
  const tool = tools.find(value => value.name === name)!;
  const result = await tool.execute('call-' + id(), args as never, undefined, undefined as never, undefined as never) as { content: { text: string }[]; details?: { aimoErrorCode?: string } };
  return { text: result.content[0]!.text, ...(result.details?.aimoErrorCode ? { code: result.details.aimoErrorCode } : {}) };
}
const artifact = (f: Fixture, name: string, projectId = f.scope.projectId) => f.artifacts.createManaged(projectId, f.scope.runId, name, 'content ' + name, 'json', 'application/json');

test('UUID extraction finds ids inside surrounding text and ignores near-misses', () => {
  const a = 'b0b81e03-219c-4fbc-8baa-19730ddf3ddf', b = '8D66F616-F64D-444E-BB00-B76D398C59BA';
  assert.deepEqual(mentionedUuids(['instance' + b + ' and (' + a + ').', a, 'b0b81e03-219c-4fbc-8baa-19730ddf3ddf0 is longer', undefined]), [b.toLowerCase(), a]);
});

test('property: a batch naming any undelegated artifact is refused before any child starts, and lists exactly the missing ids', { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  const tools = await f.workers.tools(f.scope.runId, f.runtime);
  const pool = { own: [artifact(f, 'plan.json'), artifact(f, 'preview.json'), artifact(f, 'report.json')], other: [artifact(f, 'foreign.json', 'project-b')] };
  for (let seed = 1; seed <= 25; seed++) {
    const random = prng(seed);
    const size = 1 + Math.floor(random() * 3);
    const expected = new Set<string>();
    const tasks = Array.from({ length: size }, (_, index) => {
      const inputRefs = pool.own.filter(() => random() < 0.4);
      const mentions: string[] = [];
      for (const ref of [...pool.own, ...pool.other]) if (random() < 0.3) { mentions.push(ref.artifactId); if (!inputRefs.some(value => value.artifactId === ref.artifactId)) expected.add(ref.artifactId); }
      if (random() < 0.5) mentions.push(id()); // an object GUID or target reference, not an artifact
      return { purpose: 'task ' + index, instruction: 'Use ' + (mentions.join(' and ') || 'the inputs') + ' for part ' + index + '.', inputRefs };
    });
    const before = f.workers.manager.list(workerScope(f.record)).length;
    const result = await call(tools, 'aimo_delegate', { tasks });
    const after = f.workers.manager.list(workerScope(f.record)).length;
    if (expected.size) {
      assert.equal(result.code, 'worker_reference_unauthorized', 'seed ' + seed + ': ' + result.text);
      assert.equal(after, before, 'seed ' + seed + ': no child started');
      const listed = mentionedUuids([result.text.split('\n')[0]]);
      assert.deepEqual(new Set(listed), expected, 'seed ' + seed + ': the error lists exactly the missing ids ' + JSON.stringify({ text: result.text, tasks }));
    } else {
      assert.equal(result.code, undefined, 'seed ' + seed + ': ' + result.text);
      assert.equal(after, before + size);
    }
  }
  // The continuation-chain seam: an authorized predicate admits an id without handing it over.
  const accepted = artifact(f, 'accepted.json');
  assert.deepEqual(unauthorizedArtifactIds(f.store, ['use ' + accepted.artifactId], []), [accepted.artifactId]);
  assert.deepEqual(unauthorizedArtifactIds(f.store, ['use ' + accepted.artifactId], [], value => value === accepted.artifactId), []);
});

test('steering a live worker is checked against what it can read, and gets an ordered delivery record', { timeout: 20_000 }, async t => {
  const f = await fixture(t); f.hold.held = true;
  const tools = await f.workers.tools(f.scope.runId, f.runtime);
  const given = artifact(f, 'given.json'), withheld = artifact(f, 'withheld.json');
  const started = JSON.parse((await call(tools, 'aimo_delegate', { tasks: [{ purpose: 'long task', instruction: 'Work on ' + given.artifactId, inputRefs: [given] }] })).text);
  const taskId: string = started.tasks[0].taskId;
  await eventually(() => f.workers.manager.list(f.scope)[0]?.state === 'running', 'worker started');
  const refused = await call(tools, 'aimo_subagent_control', { action: 'steer', taskIds: [taskId], message: 'Also compare with ' + withheld.artifactId });
  assert.equal(refused.code, 'worker_reference_unauthorized'); assert.match(refused.text, new RegExp(withheld.artifactId));
  assert.equal(f.store.get<TaskRecord>('worker_task', taskId)!.steering.length, 0, 'a refused steer is never queued');
  for (const message of ['first: keep ' + given.artifactId, 'second', 'first: keep ' + given.artifactId]) assert.equal((await call(tools, 'aimo_subagent_control', { action: 'steer', taskIds: [taskId], message })).code, undefined);
  const steers = taskSteers(f.store, taskId);
  assert.deepEqual(steers.map(value => [value.seq, value.source]), [[1, 'control'], [2, 'control'], [3, 'control']]);
  // Consumption is recorded from the request that carries each steer's enqueue marker, once, even when requests repeat.
  const task = f.store.get<TaskRecord>('worker_task', taskId)!;
  assert.deepEqual(task.steering.map(item => steerToken(item.message)), steers.map(value => value.token), 'the persisted message carries the recorded token');
  const messages = [{ role: 'user', content: 'task', timestamp: 1 }, { role: 'toolResult', content: [], timestamp: 5 }, { role: 'user', content: [{ type: 'text', text: task.steering[0]!.message }], timestamp: 6 }];
  markSteersConsumed(f.store, task, messages); const consumed = taskSteers(f.store, taskId)[0]!.consumedAt;
  assert.ok(consumed); markSteersConsumed(f.store, task, messages);
  assert.equal(taskSteers(f.store, taskId)[0]!.consumedAt, consumed); assert.equal(taskSteers(f.store, taskId)[0]!.boundaryAt, new Date(5).toISOString());
  assert.equal(taskSteers(f.store, taskId)[2]!.consumedAt, undefined, 'an identical later steer is a separate delivery');
  // Text alone (no marker) is never taken as a delivery.
  markSteersConsumed(f.store, task, [{ role: 'user', content: [{ type: 'text', text: 'second' }], timestamp: 7 }]);
  assert.equal(taskSteers(f.store, taskId)[1]!.consumedAt, undefined);
  f.hold.release();
});

function seedPackage(f: Fixture, taskIds: string[] = []): WorkPackage {
  const pkg: WorkPackage = { runId: f.scope.runId, workPackageId: id(), explicitStep: false, model: f.policy.allowed[0]!, tier: 'strong', routedBy: 'user_single', resolution: 'user_single', lineage: [], taskIds, createdAt: now(), reroutes: [] };
  f.store.put('work_package', f.scope.runId + ':' + pkg.workPackageId, pkg);
  return pkg;
}
function seedTask(f: Fixture, pkg: WorkPackage, state: TaskRecord['state'], overrides: Partial<TaskRecord> = {}): TaskRecord {
  const task: TaskRecord = { id: id(), batchId: id(), submissionKey: 'seed-' + id(), payloadHash: 'h', scope: f.scope, input: { instruction: 'probe the plan', purpose: 'probe', inputRefs: [] },
    requestedModel: f.policy.allowed[0]!, resolvedModel: f.policy.allowed[0]!, modelPolicyRevision: f.policy.revision, modelVerification: 'matched', state, revision: 3, acceptance: 'pending',
    queuedAt: 1, startedAt: 2, ...(state !== 'running' ? { finishedAt: 3 } : {}), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: null }, priceIncomplete: true, steering: [], ...overrides };
  f.store.transaction(() => {
    f.store.put('worker_task', task.id, task); indexWorkerTask(f.store, task); linkTask(f.store, getPackage(f.store, f.scope.runId, pkg.workPackageId)!, task);
    if (state !== 'queued' && state !== 'running') f.store.put('worker_inbox', task.id, { taskId: task.id, revision: task.revision });
  });
  return task;
}
/** A worker execution as the session service records it: `tool_call` index plus the execution record. */
function seedExecution(f: Fixture, task: TaskRecord, callId: string, outcome: ExecutionRecord['snapshot']['outcome'], readOnly: boolean, artifactRefs: ArtifactRef[] = [], revision = 2, result?: Record<string, unknown>): ExecutionRecord {
  const executionId = id(), toolCallId = workerCallId(task.id, callId);
  const execution = { toolCallId, toolDigest: 'd', sent: true, cancelRequested: false, readOnlySteps: readOnly ? [0] : [], ...(result ? { result } : {}),
    submit: { executionId, runId: f.scope.runId, projectId: f.scope.projectId, conversationId: f.scope.conversationId, target: { kind: 'host_selector', deviceId: 'device', hostKind: 'Rhino' }, operationOrCode: { kind: 'operation', name: 'get_document_summary', version: '1.0.0', parameters: {} } },
    snapshot: { executionId, revision, dispatchState: outcome === 'unknown' ? 'observed_running' : 'terminal', cancelState: 'none', outcome, resultCompleteness: outcome === 'unknown' ? 'pending' : 'complete', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs } } as unknown as ExecutionRecord;
  f.store.transaction(() => { f.store.put('execution', executionId, execution); f.store.put('tool_call', f.scope.runId + ':' + toolCallId, executionId); });
  return execution;
}

test('property: receipts of a crashed worker reach the parent and every successor, once per execution revision, across restarts', { timeout: 60_000 }, async t => {
  const f = await fixture(t);
  for (let seed = 1; seed <= 30; seed++) {
    const random = prng(seed);
    const pkg = seedPackage(f);
    const crashed = seedTask(f, pkg, 'failed', { failureCode: 'worker_model_failed', stop: { reason: 'provider_error', turns: 2, lastToolError: null, contextPercent: 3 } });
    const expected = new Map<string, number>();
    const executions = Array.from({ length: 1 + Math.floor(random() * 4) }, (_, index) => {
      admitWorkerExecution(f.store, { runId: f.scope.runId, toolCallId: workerCallId(crashed.id, 'c' + index), taskId: crashed.id, workPackageId: pkg.workPackageId });
      const point = random();
      if (point < 0.2) return undefined; // crashed after admission, before the execution was created
      const evidence = artifact(f, 'evidence-' + seed + '-' + index);
      const execution = seedExecution(f, crashed, 'c' + index, point < 0.4 ? 'unknown' : point < 0.8 ? 'succeeded' : 'failed', random() < 0.5, [evidence]);
      // Unresolved dispatched executions are receipts too: an unknown write must reach the parent and successors.
      expected.set(execution.submit.executionId, execution.snapshot.revision);
      return execution;
    });
    // The parent's notice of the crashed task carries the package receipts.
    const notice = JSON.parse(f.workers.inbox(f.scope.runId, 512).find(item => item.id.startsWith(crashed.id + ':'))!.content);
    const listed = (notice.packages[0].executionReceipts ?? []) as { executionId: string; revision: number }[];
    assert.deepEqual(new Map(listed.map(value => [value.executionId, value.revision])), expected, 'seed ' + seed);
    // Reads, restart and the successor's context never duplicate a receipt.
    const restarted = new CloudSubagents({ store: f.store, artifacts: f.artifacts, candidates: f.artifacts, configuration: { policy: f.policy }, authorize: () => {}, publish: () => {} });
    const successor = seedTask(f, pkg, 'queued');
    const context = (restarted as unknown as { packageContext(task: TaskRecord): { packageExecutionReceipts?: { executionId: string }[] } }).packageContext(successor);
    assert.deepEqual((context.packageExecutionReceipts ?? []).map(value => value.executionId).sort(), [...expected.keys()].sort(), 'seed ' + seed + ': successor sees all receipts');
    restarted.manager.shutdown();
    // A later revision of a settled execution is a new receipt; repeating it is not.
    const settled = executions.find(value => value && value.snapshot.outcome !== 'unknown');
    if (settled) {
      settled.snapshot = { ...settled.snapshot, revision: settled.snapshot.revision + 1 }; f.store.put('execution', settled.submit.executionId, settled);
      syncPackageReceipts(f.store, f.scope.runId, pkg.workPackageId, pkg.taskIds); syncPackageReceipts(f.store, f.scope.runId, pkg.workPackageId, [crashed.id, successor.id]);
    }
    const receipts = packageReceipts(f.store, f.scope.runId, pkg.workPackageId);
    assert.equal(new Set(receipts.map(value => value.receiptId)).size, receipts.length, 'seed ' + seed + ': deduped by execution and revision');
    assert.equal(receipts.length, expected.size + (settled ? 1 : 0));
    // Consumed once: the notice is gone after acknowledgement.
    f.workers.acknowledge(f.workers.inbox(f.scope.runId, 512).map(item => item.id));
    assert.equal(f.workers.inbox(f.scope.runId, 512).length, 0);
  }
});

test('a successor worker can read evidence produced by an earlier worker of its package', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const pkg = seedPackage(f);
  const crashed = seedTask(f, pkg, 'failed', { failureCode: 'worker_model_failed' });
  const evidence = artifact(f, 'probe-evidence');
  const execution = seedExecution(f, crashed, 'probe', 'succeeded', true, [evidence]);
  f.store.put('artifact', evidence.artifactId + ':' + evidence.version, { ...f.artifacts.get(evidence), sourceExecutionId: execution.submit.executionId });
  const successor = seedTask(f, pkg, 'running');
  const other = seedTask(f, seedPackage(f), 'running');
  const environment = (f.workers as unknown as { runner: { options: { environment(task: TaskRecord): Promise<{ tools: ToolDefinition[] }> } } }).runner.options.environment;
  const read = async (task: TaskRecord) => { try { const tool = (await environment(task)).tools.find(value => value.name === 'aimo_read_artifact')!; await tool.execute('r', { artifactRef: evidence } as never, undefined, undefined as never, undefined as never); return 'ok'; } catch (error) { return (error as { error?: { code?: string } }).error?.code ?? String(error); } };
  assert.equal(await read(successor), 'ok');
  assert.equal(await read(other), 'worker_artifact_forbidden', 'another package still cannot read it');
});

test('correction text follows receipt evidence: failed or unresolved writes may have applied; compile-only never claims writes', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const scenario = (setup: (task: TaskRecord) => void) => {
    const pkg = seedPackage(f), task = seedTask(f, pkg, 'failed', { failureCode: 'worker_model_failed' });
    setup(task);
    return syncPackageReceipts(f.store, f.scope.runId, pkg.workPackageId, [task.id]);
  };
  const admit = (task: TaskRecord, callId: string) => admitWorkerExecution(f.store, { runId: f.scope.runId, toolCallId: workerCallId(task.id, callId), taskId: task.id, workPackageId: f.store.get<{ workPackageId: string }>('worker_task_package', task.id)!.workPackageId });
  const report = (effects: Record<string, unknown> | null, status = 'failed') => ({ snapshot: {}, sourceEvidence: 'router_response', report: { success: false, status, code: 'RuntimeFailed', summary: '', compilation: { phase: 'Succeeded', succeeded: true, diagnostics: [] }, effects, target: null, warnings: [] } });
  const effects = (created: number, extra: Record<string, unknown> = {}) => ({ createdCount: created, deletedCount: 0, createdIds: [], deletedIds: [], createdIdsTruncated: false, deletedIdsTruncated: false, ...extra });

  // Partial effects, then the code threw: the write reported objects created before failing.
  const partial = scenario(task => { admit(task, 'w'); seedExecution(f, task, 'w', 'failed', false, [], 2, report(effects(3))); });
  assert.equal(partial[0]!.disposition, 'may_have_applied'); assert.deepEqual(partial[0]!.effects, { created: 3, deleted: 0, truncated: false, observation: 'unknown' });
  assert.equal(packageState(partial), 'uncertain'); assert.match(stateSentence(partial), /may have changed documents/); assert.doesNotMatch(stateSentence(partial), /nothing was applied|no document was changed|never executed/);
  // Zero reported effects are not proof unless the host said its observation was complete.
  const zero = scenario(task => { admit(task, 'w'); seedExecution(f, task, 'w', 'failed', false, [], 2, report(effects(0))); });
  assert.equal(zero[0]!.disposition, 'may_have_applied');
  const proven = scenario(task => { admit(task, 'w'); seedExecution(f, task, 'w', 'failed', false, [], 2, report(effects(0, { modifiedCount: 0, observation: 'complete' }))); });
  assert.equal(proven[0]!.disposition, 'no_change_observed'); assert.equal(packageState(proven), 'failed'); assert.match(stateSentence(proven), /proven to have changed nothing/);
  const rolled = scenario(task => { admit(task, 'w'); seedExecution(f, task, 'w', 'failed', false, [], 2, report(effects(2, { rolledBack: true }))); });
  assert.equal(rolled[0]!.rolledBack, true); assert.equal(rolled[0]!.disposition, 'may_have_applied'); assert.match(stateSentence(rolled), /host reported rollback/);
  // Refused before dispatch: authoritative that nothing ran.
  const refused = scenario(task => { admit(task, 'w'); const execution = seedExecution(f, task, 'w', 'failed', false, [], 1, { snapshot: {}, report: null, sourceEvidence: 'not_dispatched' }); execution.sent = false; f.store.put('execution', execution.submit.executionId, execution); });
  assert.equal(refused[0]!.disposition, 'not_dispatched'); assert.equal(packageState(refused), 'failed');
  // An unresolved dispatched write is a receipt, and it may have applied.
  const unresolved = scenario(task => { admit(task, 'w'); seedExecution(f, task, 'w', 'unknown', false); });
  assert.equal(unresolved.length, 1); assert.equal(unresolved[0]!.dispatch, 'dispatched'); assert.equal(unresolved[0]!.disposition, 'may_have_applied');
  assert.equal(packageState(unresolved), 'uncertain');
  // A read-only success mixed with a failed write is not "executed without changes".
  const mixed = scenario(task => { admit(task, 'r'); admit(task, 'w'); seedExecution(f, task, 'r', 'succeeded', true); seedExecution(f, task, 'w', 'failed', false); });
  assert.equal(packageState(mixed), 'uncertain'); assert.match(stateSentence(mixed), /1 read-only execution\(s\) succeeded/); assert.match(stateSentence(mixed), /may have changed documents/);
  assert.doesNotMatch(stateSentence(mixed), /no document was changed|No write execution ran/);
  // Read-only only: executed, and no write ran.
  const reads = scenario(task => { admit(task, 'r'); seedExecution(f, task, 'r', 'succeeded', true); });
  assert.equal(packageState(reads), 'executed'); assert.match(stateSentence(reads), /No write execution ran/);
  // Compile-only never claims host writes; the baseline is exact.
  const baseline = { artifactId: id(), version: 3 };
  const compileOnly = correctionInstruction({ receipts: [], baseline, validation: 'compiled', difference: 'Move the core 1200 mm north.' });
  assert.match(compileOnly, /compile-only/); assert.doesNotMatch(compileOnly, /kept its host writes|host write\(s\) succeeded/);
  assert.match(compileOnly, new RegExp(baseline.artifactId + '@3')); assert.match(compileOnly, /Change only what the difference below requires; do not rewrite the whole candidate\./);
});

test('package review sends a receipt-based correction with the exact baseline to a new worker of the package', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const pkg = seedPackage(f);
  const done = seedTask(f, pkg, 'succeeded', { result: { text: 'candidate saved' } });
  const candidate = f.artifacts.createManaged(f.scope.projectId, f.scope.runId, 'gen.cs', 'class A {}', 'code', 'text/plain');
  f.store.put('worker_candidates', done.id, [candidate]);
  const tools = await f.workers.tools(f.scope.runId, f.runtime);
  const unrelated = artifact(f, 'unrelated.json');
  const refused = await call(tools, 'aimo_package_review', { taskId: done.id, verdict: 'revise', reason: 'wrong core', difference: 'Match ' + unrelated.artifactId });
  assert.equal(refused.code, 'worker_reference_unauthorized');
  const review = JSON.parse((await call(tools, 'aimo_package_review', { taskId: done.id, verdict: 'revise', reason: 'wrong core', difference: 'Move the core 1200 mm north.' })).text);
  const created = f.store.get<TaskRecord>('worker_task', review.decision.taskIds[0])!;
  assert.match(created.input.instruction, /State: compile-only/);
  assert.match(created.input.instruction, new RegExp(candidate.artifactId + '@' + candidate.version));
  assert.doesNotMatch(created.input.instruction, /kept its host writes/);
  assert.ok((created.input.inputRefs as ArtifactRef[]).some(ref => ref.artifactId === candidate.artifactId));
});

test('transport resumes stay within two per package across successors and restart; the stop path honours the bound', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const pkg = seedPackage(f);
  const transient = { class: 'transient' as const, code: 'fetch_failed' };
  assert.deepEqual({ ...reserveTransportResume(f.store, f.scope.runId, pkg.workPackageId, 'first-worker', transient), retryAt: undefined }, { attempt: 1, delayMs: 2000, retryAt: undefined });
  assert.equal(reserveTransportResume(f.store, f.scope.runId, pkg.workPackageId, 'x', { class: 'auth', code: 'auth' }), undefined, 'non-transient failures never reserve');
  // Restart: a separate volume is closed and reopened; the counter is read back, not reset.
  const volume = mkdtempSync(join(tmpdir(), 'aimo-handoff-restart-')); t.after(() => rmSync(volume, { recursive: true, force: true }));
  const before = new Store(volume, true);
  try { assert.equal(reserveTransportResume(before, 'run', 'pkg', 'first-worker', transient)?.attempt, 1); } finally { before.close(); }
  const after = new Store(volume, true);
  try {
    const second = reserveTransportResume(after, 'run', 'pkg', 'successor', { ...transient, retryAfterMs: 9000 }, 'stop:successor');
    assert.equal(second?.attempt, 2); assert.equal(second?.delayMs, 9000);
    assert.deepEqual(reserveTransportResume(after, 'run', 'pkg', 'successor', transient, 'stop:successor'), second, 'a keyed reservation is idempotent, retryAt included');
    assert.equal(reserveTransportResume(after, 'run', 'pkg', 'third', transient), undefined);
    assert.equal(packageTransport(after, 'run', 'pkg').resumes.length, 2);
  } finally { after.close(); }
  assert.equal(reserveTransportResume(f.store, f.scope.runId, pkg.workPackageId, 'successor', transient)?.attempt, 2);
  assert.equal(reserveTransportResume(f.store, f.scope.runId, pkg.workPackageId, 'third', transient), undefined);
  // A third transient failure: the worker stopped, and its stop goes to the parent without another recovery.
  const stopped = seedTask(f, pkg, 'failed', { failureCode: 'worker_model_failed', stop: { reason: 'provider_error', turns: 3, lastToolError: null, contextPercent: 4 } });
  recordTransportFailure(f.store, stopped.id, { failure: transient, resumed: false, afterContent: false });
  const action = await f.workers.workerStop(stopped.id) as WorkerStopAction;
  assert.equal(action.gate, 'skipped'); assert.equal(action.skipReason, 'recovery_limit'); assert.equal(action.option, 'report_to_parent');
});

test('handoff-integrity flag sets the default per-run limit; explicit limits win; configuration accepts only a boolean', async t => {
  assert.equal((await fixture(t)).workers.manager.limits.perRun, 4);
  assert.equal((await fixture(t, { handoffIntegrityAccepted: true })).workers.manager.limits.perRun, 6);
  assert.equal((await fixture(t, { handoffIntegrityAccepted: true, limits: { perRun: 5 } })).workers.manager.limits.perRun, 5);
  const directory = mkdtempSync(join(tmpdir(), 'aimo-handoff-config-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'workers.json'), base = { allowed: [{ provider: 'p', id: 'm' }], revision: 'v1' };
  writeFileSync(path, JSON.stringify(base)); assert.equal(readWorkerConfiguration(path)!.handoffIntegrityAccepted, undefined);
  writeFileSync(path, JSON.stringify({ ...base, handoffIntegrityAccepted: true })); assert.equal(readWorkerConfiguration(path)!.handoffIntegrityAccepted, true);
  writeFileSync(path, JSON.stringify({ ...base, handoffIntegrityAccepted: 'yes' })); assert.throws(() => readWorkerConfiguration(path), /worker_handoff_integrity_invalid/);
});

type Environment = (task: TaskRecord) => Promise<{ tools: ToolDefinition[]; resumePrompt?: string; context: string }>;
const environmentOf = (f: Fixture) => (f.workers as unknown as { runner: { options: { environment: Environment } } }).runner.options.environment;
const readAs = async (f: Fixture, task: TaskRecord, ref: ArtifactRef) => {
  try { const tool = (await environmentOf(f)(task)).tools.find(value => value.name === 'aimo_read_artifact')!; await tool.execute('r', { artifactRef: ref } as never, undefined, undefined as never, undefined as never); return 'ok'; }
  catch (error) { return (error as { error?: { code?: string } }).error?.code ?? String(error); }
};
const admitted = (f: Fixture, task: TaskRecord, callId: string, pkg: WorkPackage) => admitWorkerExecution(f.store, { runId: f.scope.runId, toolCallId: workerCallId(task.id, callId), taskId: task.id, workPackageId: pkg.workPackageId });

test('a resumed worker gets the receipts recorded since its transcript checkpoint; every execution identity survives beyond the detail bound', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const pkg = seedPackage(f);
  const stopped = seedTask(f, pkg, 'failed', { failureCode: 'worker_model_failed', stop: { reason: 'provider_error', turns: 2, lastToolError: null, contextPercent: 3 } });
  admitted(f, stopped, 'seen', pkg); const seen = seedExecution(f, stopped, 'seen', 'succeeded', true);
  markReceiptsDelivered(f.store, stopped.id, syncPackageReceipts(f.store, f.scope.runId, pkg.workPackageId, [stopped.id]).map(value => value.receiptId)); // the tool result reached its transcript
  admitted(f, stopped, 'late', pkg); const late = seedExecution(f, stopped, 'late', 'unknown', false); // still running when the worker died
  late.snapshot = { ...late.snapshot, revision: 3, dispatchState: 'terminal', outcome: 'failed', resultCompleteness: 'complete' }; f.store.put('execution', late.submit.executionId, late); // settled afterwards
  const directory = join(f.store.directory, 'transcripts', 'workers'); mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, stopped.id + '.jsonl'), '');
  const resumed = seedTask(f, pkg, 'queued', { input: { instruction: stopped.input.instruction, inputRefs: [], resume: { taskId: stopped.id, prompt: 'Continue from where you stopped.' } } });
  const env = await environmentOf(f)(resumed);
  assert.ok(env.resumePrompt?.startsWith('Continue from where you stopped.'));
  assert.match(env.resumePrompt!, new RegExp(late.submit.executionId)); assert.doesNotMatch(env.resumePrompt!, new RegExp(seen.submit.executionId), 'facts already in the transcript are not repeated');
  assert.match(env.resumePrompt!, /may_have_applied/);
  // A second resume from this one repeats nothing: its checkpoint now holds both.
  const again = seedTask(f, pkg, 'queued', { input: { instruction: stopped.input.instruction, inputRefs: [], resume: { taskId: resumed.id, prompt: 'Continue.' } } });
  writeFileSync(join(directory, resumed.id + '.jsonl'), '');
  assert.equal((await environmentOf(f)(again)).resumePrompt, undefined);
  // More executions than the detail bound: every identity stays, details only for the most recent.
  const big = seedPackage(f), worker = seedTask(f, big, 'failed', { failureCode: 'worker_model_failed' });
  for (let index = 0; index < 70; index++) { admitted(f, worker, 'e' + index, big); seedExecution(f, worker, 'e' + index, 'succeeded', true); }
  const successor = seedTask(f, big, 'queued');
  const context = JSON.parse((await environmentOf(f)(successor)).context) as { packageExecutionReceipts: { executionId: string; call?: unknown }[] };
  assert.equal(context.packageExecutionReceipts.length, 70);
  assert.equal(context.packageExecutionReceipts.filter(value => value.call).length, RECEIPT_DETAIL_LIMIT);
});

test('retry accounting: non-retryable stops skip the gate; a transient stop reserves once, persists retryAt and waits; report-only spends nothing', { timeout: 30_000 }, async t => {
  let option = 'resume'; let consulted = 0;
  const f = await fixture(t, { decide: async () => { consulted++; return { option, confidence: 1 }; } });
  const stop = { reason: 'provider_error' as const, turns: 2, lastToolError: null, contextPercent: 3 };
  // (a) auth, quota, invalid request, length and abort never reach the gate.
  for (const failure of [{ class: 'auth', code: 'auth' }, { class: 'quota', code: 'quota_exhausted' }, { class: 'invalid_request', code: 'invalid_request' }, { class: 'length', code: 'length' }, { class: 'aborted', code: 'aborted' }] as const) {
    const pkg = seedPackage(f), task = seedTask(f, pkg, 'failed', { failureCode: 'worker_model_failed', stop });
    recordTransportFailure(f.store, task.id, { failure, resumed: false, afterContent: true });
    const action = await f.workers.workerStop(task.id) as WorkerStopAction;
    assert.equal(action.skipReason, 'not_retryable', failure.class); assert.equal(action.option, 'report_to_parent');
    assert.equal(f.store.get('decision_gate_call', f.scope.runId + ':worker_stop:' + task.id), undefined, 'gate not consulted for ' + failure.class);
  }
  assert.equal(consulted, 0);
  // (c) transient: concurrent calls share one decision and one reservation; the successor starts after retryAt.
  const pkg = seedPackage(f), task = seedTask(f, pkg, 'failed', { failureCode: 'worker_model_failed', stop });
  recordTransportFailure(f.store, task.id, { failure: { class: 'transient', code: 'connection_reset' }, resumed: false, afterContent: true });
  const started = Date.now();
  const [first, second] = await Promise.all([f.workers.workerStop(task.id), f.workers.workerStop(task.id)]);
  assert.deepEqual(first, second); assert.ok(first!.recoveryTaskId); assert.equal(first!.option, 'resume');
  const resumes = packageTransport(f.store, f.scope.runId, pkg.workPackageId).resumes;
  assert.equal(resumes.length, 1); assert.equal(resumes[0]!.key, 'stop:' + task.id); assert.equal(resumes[0]!.delayMs, 2000);
  assert.ok(Date.now() - started >= 1900, 'the scheduled delay was honoured before submitting the successor');
  assert.ok(Date.parse(resumes[0]!.retryAt) <= Date.parse(f.store.get<TaskRecord>('worker_task', first!.recoveryTaskId!)!.queuedAt ? new Date(f.store.get<TaskRecord>('worker_task', first!.recoveryTaskId!)!.queuedAt).toISOString() : ''));
  assert.deepEqual(await f.workers.workerStop(task.id), first, 'a replay applies nothing twice');
  assert.equal(packageTransport(f.store, f.scope.runId, pkg.workPackageId).resumes.length, 1);
  // Report-only outcome consumes no reservation.
  option = 'report_to_parent';
  const quiet = seedPackage(f), reported = seedTask(f, quiet, 'failed', { failureCode: 'worker_model_failed', stop });
  recordTransportFailure(f.store, reported.id, { failure: { class: 'transient', code: 'fetch_failed' }, resumed: false, afterContent: false });
  assert.equal((await f.workers.workerStop(reported.id))!.option, 'report_to_parent');
  assert.equal(packageTransport(f.store, f.scope.runId, quiet.workPackageId).resumes.length, 0);
});

test('continuation authorization: one predicate admits the mention at delegation and the read in the child', { timeout: 20_000 }, async t => {
  const earlierRun = id();
  let accepted!: ArtifactRef;
  const f = await fixture(t, {
    // Run authorization only knows this run's frozen inputs; the earlier run's accepted candidate is not among them.
    authorize: (record, ref) => { if (ref && !record.run.frozenInputRefs.some(value => value.artifactId === ref.artifactId)) fail(403, 'artifact_forbidden', 'auth', 'Artifact is not authorized for this run.'); },
    referenceAuthorized: (_record, artifactId) => artifactId === accepted.artifactId,
  });
  accepted = f.artifacts.createManaged(f.scope.projectId, earlierRun, 'accepted-candidate.cs', 'class Accepted {}', 'code', 'text/plain');
  const other = f.artifacts.createManaged(f.scope.projectId, earlierRun, 'unaccepted.cs', 'class Other {}', 'code', 'text/plain');
  const tools = await f.workers.tools(f.scope.runId, f.runtime);
  const refused = await call(tools, 'aimo_delegate', { tasks: [{ purpose: 'reuse', instruction: 'Build on ' + other.artifactId + '.', inputRefs: [] }] });
  assert.equal(refused.code, 'worker_reference_unauthorized');
  const result = await call(tools, 'aimo_delegate', { tasks: [{ purpose: 'reuse', instruction: 'Build on the accepted candidate ' + accepted.artifactId + ' version ' + accepted.version + '.', inputRefs: [] }] });
  assert.equal(result.code, undefined, result.text);
  const child = f.store.get<TaskRecord>('worker_task', JSON.parse(result.text).tasks[0].taskId)!;
  assert.equal(await readAs(f, child, accepted), 'ok', 'the child reads what the predicate admitted');
  assert.equal(await readAs(f, child, other), 'worker_artifact_forbidden');
  // Handing the chained ref over explicitly is admitted by the same predicate.
  assert.equal((await call(tools, 'aimo_delegate', { tasks: [{ purpose: 'reuse', instruction: 'Build on it.', inputRefs: [accepted] }] })).code, undefined);
});

test('a live successor can read the package baseline named in a correction', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const pkg = seedPackage(f);
  const done = seedTask(f, pkg, 'succeeded', { result: { text: 'candidate saved' } });
  const baseline = f.artifacts.createManaged(f.scope.projectId, f.scope.runId, 'gen.cs', 'class A {}', 'code', 'text/plain');
  f.store.put('worker_candidates', done.id, [baseline]);
  const live = seedTask(f, pkg, 'running');
  assert.equal(await readAs(f, live, baseline), 'ok');
  const tools = await f.workers.tools(f.scope.runId, f.runtime);
  const review = await call(tools, 'aimo_package_review', { taskId: done.id, verdict: 'revise', reason: 'core offset', difference: 'In ' + baseline.artifactId + ' move the core 1200 mm north.' });
  assert.equal(review.code, undefined, review.text);
  const steered = f.store.get<TaskRecord>('worker_task', live.id)!.steering;
  assert.equal(steered.length, 1); assert.match(steered[0]!.message, new RegExp(baseline.artifactId + '@' + baseline.version));
});

test('steer consumption follows the enqueue token across identical text, compaction and a resumed transcript', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const pkg = seedPackage(f);
  const worker = seedTask(f, pkg, 'running');
  const steer = (taskId: string, message: string) => (f.workers as unknown as { steerTask(scope: TaskScope, taskId: string, message: string, source: string): TaskRecord }).steerTask(f.scope, taskId, message, 'control');
  steer(worker.id, 'same text'); const current = steer(worker.id, 'same text');
  const [one, two] = taskSteers(f.store, worker.id);
  assert.notEqual(one!.token, two!.token);
  // Compacted history: the first steer was summarized away; only the second is in the request.
  markSteersConsumed(f.store, current, [{ role: 'toolResult', content: [], timestamp: 9 }, { role: 'user', content: [{ type: 'text', text: current.steering[1]!.message }], timestamp: 10 }]);
  assert.equal(taskSteers(f.store, worker.id)[0]!.consumedAt, undefined, 'identical text is not taken for the first steer');
  assert.ok(taskSteers(f.store, worker.id)[1]!.consumedAt);
  // The worker stops; its unconsumed steer travels to the resumed session under a new token.
  const recovery = seedTask(f, pkg, 'queued');
  const carried = steersToCarry(f.store, current, 'resume');
  assert.deepEqual(carried.map(value => [value.seq, value.message]), [[1, 'same text']]);
  const resumedTask = steer(recovery.id, carried[0]!.message);
  // The resumed request holds the copied transcript (the stopped task's marked steer) and the carried one.
  const request = [{ role: 'user', content: [{ type: 'text', text: current.steering[1]!.message }], timestamp: 10 }, { role: 'assistant', content: [], timestamp: 11 },
    { role: 'user', content: [{ type: 'text', text: resumedTask.steering[0]!.message }], timestamp: 12 }];
  markSteersConsumed(f.store, resumedTask, request);
  const [carriedRecord] = taskSteers(f.store, recovery.id);
  assert.ok(carriedRecord!.consumedAt); assert.equal(carriedRecord!.boundaryAt, new Date(11).toISOString());
  assert.equal(taskSteers(f.store, worker.id)[0]!.consumedAt, undefined, 'the stopped task record is not rewritten by the recovery delivery');
  assert.equal(markedSteer(carriedRecord!.token!, 'same text'), resumedTask.steering[0]!.message);
});
