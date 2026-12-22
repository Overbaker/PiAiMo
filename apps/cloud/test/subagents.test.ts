// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import { id } from '../src/store.js';

test('real Cloud/Pi parent delegates two model-specific workers, resumes from inbox and accepts required results', { timeout: 20000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-cloud-workers-'));
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  const provider = 'cloud-worker-test'; const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let parentTurns = 0; const workers: { model: string; start: number; end?: number }[] = []; let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const parentContexts: string[] = []; let latest: any[] = []; let terminalSteerFeedback = '';
  const workerTurns = new Map<string, number>(); let failedCandidateKey = ''; let conflictObserved = false;
  let service!: AiMoSessionService;
  runtime.registerProvider(provider, {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only',
    models: ['parent', 'sol', 'flash'].map(model => ({ id: model, name: model, reasoning: true, input: ['text'], cost, contextWindow: 32768, maxTokens: 1024 })),
    streamSimple: (model, context, options) => {
      const stream = createAssistantMessageEventStream();
      const reply = (content: any[], stopReason: 'stop' | 'toolUse' = 'stop') => {
        const message = { role: 'assistant' as const, content, api: 'openai-completions' as const, provider, model: model.id, stopReason, timestamp: Date.now(), usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { ...cost, total: 0 } } };
        const publish = () => { stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); };
        if (model.id === 'parent') publish();
        else {
          assert.equal(options?.transport, 'sse'); assert.ok(options?.fetch);
          const raw = `data: {"model":"${model.id}"}\n\ndata: [DONE]\n\n`;
          void options.fetch('data:text/event-stream,' + encodeURIComponent(raw)).then(response => response.text()).then(publish);
        }
      };
      const call = (name: string, args: unknown) => reply([{ type: 'toolCall', id: id(), name, arguments: args }], 'toolUse');
      if (model.id !== 'parent') {
        assert.equal(options?.reasoning ?? 'off', model.id === 'sol' ? 'medium' : 'off');
        assert.ok(!getCurrentTools(context.messages)?.some(tool => ['aimo_execute', 'aimo_complete', 'todo', 'aimo_delegate'].includes(tool.name)));
        const turn = (workerTurns.get(model.id) ?? 0) + 1; workerTurns.set(model.id, turn);
        const candidateCallId = model.id + '-candidate'; const candidateArgs = { name: model.id + '.cs', content: '// ' + model.id + ' candidate' };
        const row = workers.find(value => value.model === model.id);
        if (turn === 1) {
          const started = { model: model.id, start: Date.now(), end: undefined as number | undefined }; workers.push(started);
          if (workers.length === 2) release();
          void barrier.then(async () => { await new Promise(resolve => setTimeout(resolve, 15)); reply([{ type: 'toolCall', id: candidateCallId, name: 'aimo_create_candidate', arguments: candidateArgs }], 'toolUse'); });
        } else if (turn === 2 && failedCandidateKey.endsWith(':' + candidateCallId)) {
          reply([{ type: 'toolCall', id: candidateCallId, name: 'aimo_create_candidate', arguments: candidateArgs }], 'toolUse');
        } else if (model.id === 'sol' && turn === (failedCandidateKey.endsWith(':' + candidateCallId) ? 3 : 2)) {
          reply([{ type: 'toolCall', id: candidateCallId, name: 'aimo_create_candidate', arguments: candidateArgs }], 'toolUse');
        } else if (model.id === 'sol' && turn === (failedCandidateKey.endsWith(':' + candidateCallId) ? 4 : 3)) {
          reply([{ type: 'toolCall', id: candidateCallId, name: 'aimo_create_candidate', arguments: { ...candidateArgs, content: candidateArgs.content + ' changed' } }], 'toolUse');
        } else {
          if (model.id === 'sol') { assert.match(JSON.stringify(context.messages), /worker_candidate_replay_conflict/); conflictObserved = true; }
          row!.end = Date.now(); reply([{ type: 'text', text: model.id + ' candidate ready' }]);
        }
        return stream;
      }
      parentContexts.push(JSON.stringify(context.messages));
      for (const message of context.messages) if (message.role === 'toolResult' && message.toolName === 'aimo_subagent_results') {
        const text = (message.content[0] as { text?: string })?.text; if (text) latest = JSON.parse(text).tasks;
      }
      for (const message of context.messages) if (message.role === 'toolResult' && message.toolName === 'aimo_subagent_control') {
        const text = (message.content[0] as { text?: string })?.text; if (text?.startsWith('worker_not_running')) terminalSteerFeedback = text;
      }
      switch (++parentTurns) {
        case 1: call('aimo_delegate', { tasks: [
          { instruction: 'Implement the independent facade module', model: { provider, id: 'sol' }, thinkingLevel: 'medium', inputRefs: [], dependency: 'required' },
          { instruction: 'Check the independent context summary', model: { provider, id: 'flash' }, thinkingLevel: 'off', inputRefs: [], dependency: 'required' },
        ] }); break;
        case 2: reply([{ type: 'text', text: 'The independent workers are running.' }]); break;
        case 3: assert.match(parentContexts.at(-1)!, /candidate ready/); call('aimo_subagent_results', { wait: 'all' }); break;
        case 4: call('aimo_subagent_control', { action: 'steer', taskIds: [latest[0].taskId], message: 'Repair the completed candidate.' }); break;
        case 5: {
          assert.match(terminalSteerFeedback, /^worker_not_running\n/);
          assert.match(terminalSteerFeedback, /queued or running/);
          assert.match(terminalSteerFeedback, /aimo_delegate/);
          assert.match(terminalSteerFeedback, /inputRefs/);
          assert.match(terminalSteerFeedback, /diagnostic/);
          assert.match(terminalSteerFeedback, /accept or reject both the original task result and the repair task result/);
          const afterSteer = service.workers!.snapshot(receiptRunId);
          assert.equal(afterSteer.length, 2, 'terminal steer did not create or revive a task');
          assert.ok(afterSteer.every(task => task.state === 'succeeded'));
          call('aimo_subagent_control', { action: 'accept', taskIds: [latest[0].taskId], expectedRevision: latest[0].revision }); break;
        }
        case 6: call('aimo_subagent_control', { action: 'accept', taskIds: [latest[1].taskId], expectedRevision: latest[1].revision }); break;
        case 7: call('aimo_complete', { summary: 'Both worker outputs have been reviewed.', artifactRefs: [] }); break;
        default: reply([{ type: 'text', text: 'The requested analysis is complete.' }]);
      }
      return stream;
    },
  });
  await runtime.setRuntimeApiKey(provider, 'test-only');
  let receiptRunId = '';
  service = new AiMoSessionService({ dataDirectory: join(directory, 'data'), initialize: true, publicUrl: 'http://127.0.0.1:1',
    accounts: [{ principalId: 'worker-owner', accountName: 'worker-owner', displayName: 'Worker owner', credentialHash: credentialHash('test-only') }],
    pi: { provider, model: 'parent', modelRuntime: runtime },
    workers: { policy: { allowed: ['sol', 'flash'].map(id => ({ provider, id })), revision: 'test' }, responseModelRules: [{ provider, aliases: { sol: 'sol', flash: 'flash' } }] },
  });
  const originalPut = service.store.put.bind(service.store);
  service.store.put = ((bucket: string, key: string, value: unknown) => {
    if (bucket === 'worker_candidate_call' && !failedCandidateKey) { failedCandidateKey = key; throw new Error('injected candidate receipt failure'); }
    originalPut(bucket, key, value);
  }) as typeof service.store.put;
  try {
    const login = service.auth.login('worker-owner', 'test-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = service.createProject(actor, 'Worker fixture'); const conversation = service.createConversation(actor, project.projectId, { title: 'Parallel analysis' });
    const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'Prepare independent code and context analysis.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    receiptRunId = receipt.runId;
    const deadline = Date.now() + 12000;
    while (service.getRun(actor, receipt.runId).run.phase !== 'terminal') {
      assert.ok(Date.now() < deadline, 'parent/worker lifecycle did not settle: ' + JSON.stringify({ parentTurns, workers, tasks: service.workers?.snapshot(receipt.runId) })); await new Promise(resolve => setTimeout(resolve, 10));
    }
    const record = service.getRun(actor, receipt.runId);
    assert.equal(record.run.outcome, 'succeeded', JSON.stringify(record.run));
    assert.equal(workers.length, 2); assert.ok(Math.max(...workers.map(row => row.start)) < Math.min(...workers.map(row => row.end!)));
    assert.equal(record.run.workerTasks!.length, 2);
    assert.ok(record.run.workerTasks!.every(task => task.acceptance === 'accepted' && task.modelVerification === 'matched' && task.observedModel?.provider === provider));
    assert.deepEqual(new Set(workers.map(row => row.model)), new Set(['sol', 'flash']), 'provider callback received each exact requested worker model');
    assert.ok(record.run.workerTasks!.every(task => task.result?.artifactRefs?.length === 1));
    assert.equal(service.store.all('worker_inbox').length, 0);
    assert.equal(record.completionContinuations, 1, 'only one new completion batch wakes the parent');
    assert.match(terminalSteerFeedback, /^worker_not_running\n/);
    assert.ok(failedCandidateKey, 'candidate receipt failure was injected after the durable file write');
    assert.ok(conflictObserved, 'the changed replay reached the worker as worker_candidate_replay_conflict');
    const candidateLists = service.store.all<{ artifactId: string; version: number }[]>('worker_candidates');
    assert.equal(candidateLists.length, 2); assert.ok(candidateLists.every(refs => refs.length === 1));
    const candidateReceipts = service.store.all<{ payloadHash: string; artifactRef: { artifactId: string; version: number } }>('worker_candidate_call');
    assert.equal(candidateReceipts.length, 2); assert.ok(candidateReceipts.every(receipt => receipt.payloadHash.startsWith('sha256:')));
    const effectiveArtifacts = service.store.all<{ artifactId: string; version: number }>('artifact');
    assert.equal(effectiveArtifacts.length, 2, 'only retried candidates became effective artifact records');
    const effectiveFiles = new Set(effectiveArtifacts.map(artifact => artifact.artifactId + '-' + artifact.version));
    const artifactFiles = readdirSync(join(directory, 'data', 'artifacts'));
    assert.equal(artifactFiles.filter(file => !effectiveFiles.has(file)).length, 1, 'the rolled-back durable file remains an identifiable charged orphan');
    const transcript = readFileSync(join(directory, 'data/transcripts', conversation.conversationId + '.jsonl'), 'utf8');
    assert.match(transcript, /aimo.worker-results/);
    assert.equal(service.store.all('execution').length, 0, 'children did not invoke host execution');
  } finally { release(); await service.close(); rmSync(directory, { recursive: true, force: true }); }
});
