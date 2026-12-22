// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { TaskRecord, TaskScope, WorkerModelPolicy } from '@aimo/agent-orchestrator';
import type { Message, SessionRunContext, TargetAddress } from '@aimo/contracts';
import { Artifacts } from '../src/artifacts.js';
import { Auth, credentialHash } from '../src/auth.js';
import { CloudError } from '../src/store.js';
import { AiMoSessionService } from '../src/sessions.js';
import type { RunRecord } from '../src/records.js';
import { CloudSubagents, workerScope } from '../src/subagents/bridge.js';
import { indexWorkerTask } from '../src/subagents/policy-projection.js';
import { digest, fail, id, now, Store } from '../src/store.js';
import { loadBundle, projectTranscript } from '../src/pi.js';
import type { PiCallbacks, PiFactory, PiOpenOptions, PiSession } from '../src/pi.js';

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const eventually = async (check: () => boolean, message: string) => { const end = Date.now() + 8000; while (!check()) { if (Date.now() >= end) throw new Error(message); await new Promise(resolve => setTimeout(resolve, 10)); } };
const code = (expected: string) => (error: unknown) => error instanceof CloudError && error.error.code === expected;

test('worker image reads honor model capability and delegated project scope without creating parent visual evidence', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-worker-evidence-')); const store = new Store(directory, true);
  const account = { principalId: 'evidence-owner', accountName: 'evidence-owner', displayName: 'Evidence owner', credentialHash: credentialHash('test-only') };
  const auth = new Auth(store, [account]); const artifacts = new Artifacts(store, auth, 'http://127.0.0.1:1', () => {});
  const scope: TaskScope = { principalId: account.principalId, projectId: 'project-a', conversationId: id(), runId: id() };
  const bundle = loadBundle();
  const assigned = artifacts.createManaged(scope.projectId, scope.runId, 'assigned.png', '', 'image', 'image/png');
  // A decodable PNG: since 36f7d44 the worker runner decodes and bounds every outgoing image, and an undecodable
  // one fails the request with worker_image_dimensions_unknown before transport.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAADklEQVR4nGM4AQUMMAYAcJIMgTrOzewAAAAASUVORK5CYII=', 'base64'); // 2x2 RGBA
  writeFileSync(artifacts.path(assigned), png); store.put('artifact', assigned.artifactId + ':' + assigned.version, { ...artifacts.get(assigned), size: png.length });
  const reports = [123955, 193172].map((size, i) => artifacts.createManaged(scope.projectId, scope.runId, `report-${i}.json`, JSON.stringify({ units: 'mm', detail: 'x'.repeat(size) }), 'json', 'application/json'));
  const unassigned = artifacts.createManaged(scope.projectId, scope.runId, 'unassigned.png', 'unassigned-image-bytes', 'image', 'image/png');
  const foreign = artifacts.createManaged('project-b', scope.runId, 'foreign.png', 'foreign-image-bytes', 'image', 'image/png');
  const run = { projectId: scope.projectId, principalId: scope.principalId, bundle, modelState: 'running', metrics: {}, run: {
    runId: scope.runId, conversationId: scope.conversationId, phase: 'accepted', outcome: null, acceptedAt: now(), revision: 0, eventCursor: 0,
    frozenInput: { clientRequestId: id(), intent: 'Inspect delegated evidence.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [assigned], selectionRefs: [], annotations: [] },
    frozenInputRefs: [assigned, ...reports], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: false, executions: [] },
  } } as unknown as RunRecord;
  store.put('run', scope.runId, run);

  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'worker-evidence'; const turns = new Map<string, number>();
  const refs: Record<string, typeof assigned> = { vision: assigned, text: assigned, unassigned };
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: [
      { id: 'reports', input: ['text'] as ('text' | 'image')[] }, { id: 'vision', input: ['text', 'image'] as ('text' | 'image')[] }, { id: 'text', input: ['text'] as ('text' | 'image')[] }, { id: 'unassigned', input: ['text', 'image'] as ('text' | 'image')[] },
    ].map(value => ({ ...value, name: value.id, reasoning: false, cost, contextWindow: 32768, maxTokens: 1024 })),
    streamSimple: (model, context) => {
      const stream = createAssistantMessageEventStream(); const turn = (turns.get(model.id) ?? 0) + 1; turns.set(model.id, turn);
      const finish = (content: any[], reason: 'stop' | 'toolUse' = 'stop') => {
        const message = { role: 'assistant' as const, content, api: 'openai-completions' as const, provider, model: model.id, stopReason: reason, timestamp: Date.now(), usage: { input: 3, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 5, cost: { ...cost, total: 0 } } };
        stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason, message });
      };
      if (turn === 1) finish([{ type: 'toolCall', id: model.id + '-read', name: 'aimo_read_artifact', arguments: model.id === 'reports' ? { reads: reports.map(artifactRef => ({ artifactRef, slices: [{ pointer: '/units' }, { pointer: '/detail', limit: 16 }] })) } : { artifactRef: refs[model.id] } }], 'toolUse');
      else {
        const contextText = JSON.stringify(context.messages);
        if (model.id === 'reports') { assert.match(contextText, /artifact_batch/); assert.match(contextText, /nextOffset/); assert.ok(Buffer.byteLength(contextText) < 32768, 'actual worker model context excludes whole reports'); }
        if (model.id === 'vision') assert.match(contextText, /"type":"image"/);
        if (model.id === 'text') assert.match(contextText, /Selected worker model cannot read images/);
        if (model.id === 'unassigned') assert.match(contextText, /Artifact was not delegated to this task/);
        finish([{ type: 'text', text: model.id + ' evidence checked' }]);
      }
      return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const policy: WorkerModelPolicy = { allowed: ['vision', 'text', 'unassigned', 'reports'].map(modelId => ({ provider, id: modelId })), revision: 'evidence-v1' };
  const workers = new CloudSubagents({ store, artifacts, candidates: artifacts, configuration: { policy },
    authorize: (record, ref) => {
      if (!ref) return;
      const artifact = artifacts.get(ref);
      if (artifact.projectId !== record.projectId || !record.run.frozenInputRefs.some(value => value.artifactId === ref.artifactId && value.version === ref.version)) fail(403, 'artifact_forbidden', 'auth', 'Artifact is not authorized for this run.');
    }, publish: () => {},
  });
  workers.attach(runtime);
  try {
    assert.throws(() => workers.manager.submit(scope, 'foreign-batch', [{ instruction: 'Read the foreign image.', model: { provider, id: 'vision' }, inputRefs: [foreign] }], policy), code('artifact_forbidden'));
    assert.equal(workers.snapshot(scope.runId).length, 0, 'cross-project rejection is atomic and launches no worker');
    const tasks = workers.manager.submit(scope, 'evidence-batch', [
      { instruction: 'Read independent delegated fields in one batch.', model: { provider, id: 'reports' }, inputRefs: reports },
      { instruction: 'Read the assigned image and describe it.', model: { provider, id: 'vision' }, inputRefs: [assigned] },
      { instruction: 'Attempt the assigned image and report capability limits.', model: { provider, id: 'text' }, inputRefs: [assigned] },
      { instruction: 'Attempt an image that was not delegated.', model: { provider, id: 'unassigned' }, inputRefs: [assigned] },
    ], policy);
    const results = await workers.manager.wait(scope, tasks.map(task => task.id), 'all', 5000);
    assert.ok(results.every(task => task.state === 'succeeded'), JSON.stringify(results.map(task => [task.resolvedModel.id, task.state, task.failureCode, task.stop, task.result?.text?.slice(0, 300)])));
    assert.deepEqual([...turns.entries()].sort(([left], [right]) => left.localeCompare(right)), [['reports', 2], ['text', 2], ['unassigned', 2], ['vision', 2]], 'each explicitly selected model reached the provider callback and completed its tool-result turn');
    const reads = store.all<{ taskId: string }>('worker_image_read');
    assert.deepEqual(reads.map(read => read.taskId), [tasks[1]!.id], 'only the authorized vision worker records an image read');
    assert.equal(store.all('visual_read').length, 0, 'worker image advice never creates the parent visual receipt');
  } finally { workers.manager.shutdown(); await workers.manager.settled(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

class CompletionPi implements PiFactory {
  constructor(readonly work: (callbacks: PiCallbacks, context: SessionRunContext) => Promise<void>) {}
  history(path: string): Message[] { return projectTranscript(path); }
  async open(options: PiOpenOptions): Promise<PiSession> {
    if (!existsSync(options.transcriptPath)) writeFileSync(options.transcriptPath, JSON.stringify({ type: 'session', id: id(), version: 3, timestamp: now(), cwd: options.workingDirectory }) + '\n');
    const abort = new AbortController();
    return { prompt: async (text, context) => {
      appendFileSync(options.transcriptPath, JSON.stringify({ type: 'custom', id: id(), customType: 'aimo.run', data: { runId: context.runId } }) + '\n');
      appendFileSync(options.transcriptPath, JSON.stringify({ type: 'message', id: id(), timestamp: now(), message: { role: 'user', content: text } }) + '\n');
      await this.work(options.callbacks, context);
    }, abort: async () => abort.abort(), dispose() {} };
  }
}

function persistedTask(record: RunRecord, dependency: 'required' | 'advisory'): TaskRecord {
  return { id: id(), batchId: id(), submissionKey: id(), payloadHash: digest({ dependency }), scope: workerScope(record), input: { instruction: dependency + ' fixture', inputRefs: [], dependency },
    requestedModel: 'fast', resolvedModel: { provider: 'completion-worker', id: 'fast' }, modelPolicyRevision: 'completion-v1', modelVerification: 'unverified',
    state: 'succeeded', revision: 4, acceptance: 'pending', queuedAt: 1, startedAt: 2, modelRequestStartedAt: 3, finishedAt: 4,
    usage: { input: 5, output: 3, cacheRead: 0, cacheWrite: 0, cost: null }, result: { text: dependency + ' result' }, reservedTokens: 100, priceIncomplete: true, steering: [] };
}

test('advisory results do not block text delivery while required acceptance cannot waive host or visual obligations', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-worker-completion-')); let service!: AiMoSessionService; const failures: string[] = [];
  const pi = new CompletionPi(async (callbacks, context) => {
    let record = service.store.require<RunRecord>('run', context.runId);
    const dependency = record.run.frozenInput.intent.includes('advisory') ? 'advisory' : 'required'; const task = persistedTask(record, dependency);
    // The fixture plants a record the orchestrator never admitted, so it also has to keep the run
    // index the bridge maintains on its own writes: an unindexed record is invisible to every
    // run-scoped reader, exactly as it would be in production.
    service.store.put('worker_task', task.id, task); indexWorkerTask(service.store, task);
    if (dependency === 'advisory') { await callbacks.complete('Advisory result may remain unselected.', []); return; }
    await assert.rejects(callbacks.complete('Required result is still pending review.', []), error => { if (code('worker_required_pending')(error)) { failures.push('worker_required_pending'); return true; } return false; });
    service.workers!.control(record, { action: 'abandon', taskIds: [task.id], expectedRevision: task.revision });
    record = service.store.require<RunRecord>('run', context.runId); record.taskIntent = { id: id(), newDocuments: [], ghParametric: true }; service.store.put('run', context.runId, record);
    await assert.rejects(callbacks.complete('Abandon cannot waive host delivery.', []), error => { if (code('gh_delivery_required')(error)) { failures.push('gh_delivery_required'); return true; } return false; });
    record = service.store.require<RunRecord>('run', context.runId); delete record.taskIntent; service.store.put('run', context.runId, record);
    const target: TargetAddress = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Grasshopper', scope: 'GhDocument', documentId: id() };
    const obligation = service.visual.declare(record, { action: 'declare', title: 'Pending parent review', criteria: ['Parent verifies the current preview'] }, target);
    await assert.rejects(callbacks.complete('Abandon cannot waive visual review.', []), error => { if (code('visual_review_required')(error)) { failures.push('visual_review_required'); return true; } return false; });
    service.store.delete('visual_obligation', obligation.obligationId);
    await callbacks.complete('Required result was abandoned, while independent host and visual obligations were demonstrated.', []);
  });
  service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:1',
    accounts: [{ principalId: 'completion-owner', accountName: 'completion-owner', displayName: 'Completion owner', credentialHash: credentialHash('test-only') }], piFactory: pi,
    workers: { policy: { allowed: [{ provider: 'completion-worker', id: 'fast' }], serviceFastModel: { provider: 'completion-worker', id: 'fast' }, revision: 'completion-v1' } },
  });
  try {
    const login = service.auth.login('completion-owner', 'test-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = service.createProject(actor, 'Completion evidence');
    for (const intent of ['normal advisory text delivery', 'required evidence boundaries']) {
      const conversation = service.createConversation(actor, project.projectId, { title: intent });
      const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent, boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
      await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'completion evidence run did not settle');
      const run = service.getRun(actor, receipt.runId).run; assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error));
      const tasks = service.workers!.snapshot(receipt.runId); assert.equal(tasks.length, 1);
      assert.equal(tasks[0]!.acceptance, intent.includes('advisory') ? 'pending' : 'superseded');
    }
    assert.deepEqual(failures, ['worker_required_pending', 'gh_delivery_required', 'visual_review_required']);
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('worker completion waits behind parent input and a dependent child starts only with the consumed result', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-worker-input-driver-'));
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'worker-input-driver'; let parentTurns = 0; let releaseUpstream!: () => void; const upstreamGate = new Promise<void>(resolve => { releaseUpstream = resolve; });
  let upstreamFinished = 0; let downstreamStarted = 0; let downstreamSawValue = false; let latest: any[] = [];
  runtime.registerProvider(provider, { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: ['parent', 'upstream', 'downstream'].map(modelId => ({ id: modelId, name: modelId, reasoning: false, input: ['text'] as ('text' | 'image')[], cost, contextWindow: 32768, maxTokens: 1024 })),
    streamSimple: (model, context) => {
      const stream = createAssistantMessageEventStream();
      const finish = (content: any[], reason: 'stop' | 'toolUse' = 'stop') => {
        const message = { role: 'assistant' as const, content, api: 'openai-completions' as const, provider, model: model.id, stopReason: reason, timestamp: Date.now(), usage: { input: 4, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 6, cost: { ...cost, total: 0 } } };
        stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason, message });
      };
      const call = (name: string, args: unknown) => finish([{ type: 'toolCall', id: id(), name, arguments: args }], 'toolUse');
      if (model.id === 'upstream') { void upstreamGate.then(() => { upstreamFinished = Date.now(); finish([{ type: 'text', text: 'WIDTH=42' }]); }); return stream; }
      if (model.id === 'downstream') { downstreamStarted = Date.now(); downstreamSawValue = JSON.stringify(context.messages).includes('WIDTH=42'); finish([{ type: 'text', text: 'downstream used WIDTH=42' }]); return stream; }
      for (const message of context.messages) if (message.role === 'toolResult' && message.toolName === 'aimo_subagent_results') {
        const text = (message.content[0] as { text?: string })?.text; if (text) latest = JSON.parse(text).tasks;
      }
      switch (++parentTurns) {
        case 1: call('aimo_delegate', { tasks: [{ instruction: 'Return the exact bounded design value WIDTH=42.', purpose: 'Resolve upstream width', model: { provider, id: 'upstream' }, inputRefs: [], dependency: 'required' }] }); break;
        case 2: call('aimo_request_input', { questions: [{ questionId: 'label', prompt: 'Name this calculation?', kind: 'text', required: true }] }); break;
        case 3: finish([{ type: 'text', text: 'User input received; the driver may now consume persisted worker results.' }]); break;
        case 4: assert.match(JSON.stringify(context.messages), /WIDTH=42/); call('aimo_subagent_results', { wait: 'all' }); break;
        case 5: assert.equal(latest[0]?.result?.text, 'WIDTH=42'); call('aimo_delegate', { tasks: [{ instruction: 'Use the consumed upstream result WIDTH=42 to produce the dependent calculation.', purpose: 'Apply upstream width', model: { provider, id: 'downstream' }, inputRefs: [], dependency: 'required' }] }); break;
        case 6: finish([{ type: 'text', text: 'The dependent worker is running after its input was consumed.' }]); break;
        case 7: call('aimo_subagent_results', { wait: 'all' }); break;
        case 8: call('aimo_subagent_control', { action: 'accept', taskIds: [latest.find(task => task.result?.text === 'WIDTH=42').taskId], expectedRevision: latest.find(task => task.result?.text === 'WIDTH=42').revision }); break;
        case 9: call('aimo_subagent_control', { action: 'accept', taskIds: [latest.find(task => task.result?.text === 'downstream used WIDTH=42').taskId], expectedRevision: latest.find(task => task.result?.text === 'downstream used WIDTH=42').revision }); break;
        case 10: call('aimo_complete', { summary: 'The dependent result was produced after user input and upstream consumption.', artifactRefs: [] }); break;
        default: finish([{ type: 'text', text: 'Complete.' }]);
      }
      return stream;
    } });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:1', taskProgress: false,
    accounts: [{ principalId: 'input-owner', accountName: 'input-owner', displayName: 'Input owner', credentialHash: credentialHash('test-only') }],
    pi: { provider, model: 'parent', modelRuntime: runtime }, workers: { policy: { allowed: ['upstream', 'downstream'].map(modelId => ({ provider, id: modelId })), revision: 'input-driver-v1' } },
  });
  try {
    const login = service.auth.login('input-owner', 'test-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = service.createProject(actor, 'Input driver evidence'); const conversation = service.createConversation(actor, project.projectId, { title: 'Single parent driver' });
    const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'Resolve a width, ask for its label, then apply the result.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'waiting_input', 'parent did not enter request_input');
    assert.equal(parentTurns, 2); releaseUpstream();
    await eventually(() => service.workers!.snapshot(receipt.runId).some(task => task.state === 'succeeded'), 'upstream worker did not finish while parent waited');
    await new Promise(resolve => setTimeout(resolve, 50)); assert.equal(parentTurns, 2, 'worker completion did not start a concurrent parent model turn while input was pending');
    const input = service.getRun(actor, receipt.runId).run.inputRequest!;
    service.answer(actor, receipt.runId, { clientRequestId: id(), inputRequestId: input.inputRequestId, inputRevision: input.inputRevision, answers: [{ questionId: 'label', kind: 'text', text: 'Facade width' }] });
    await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'single driver did not finish after the user answer');
    const run = service.getRun(actor, receipt.runId).run; assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error));
    assert.equal(service.workers!.snapshot(receipt.runId).length, 2); assert.ok(downstreamStarted > upstreamFinished); assert.equal(downstreamSawValue, true);
  } finally { releaseUpstream(); await service.close(); rmSync(directory, { recursive: true, force: true }); }
});
