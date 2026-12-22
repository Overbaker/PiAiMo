// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Message, SessionRunContext } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { chainRequestsModelGeneration, requestsModelGeneration } from '../src/task-intent.js';
import { projectTranscript, type PiCallbacks, type PiFactory, type PiOpenOptions, type PiSession } from '../src/pi.js';
import { credentialHash } from '../src/auth.js';
import { id, now } from '../src/store.js';
import { FAKE_TRIPO_KEY, FakeTripo } from '../../../packages/hybrid-modeling/test/support/fake-tripo.js';

test('only a request that itself asks for a generated 3D model authorizes the paid call', () => {
  for (const text of ['用tripo3d先生成一个轮廓，然后再rhino里逐个构件的重建', '先生成一个三维模型作为参考', 'text to 3D: a glass pavilion', '生成3D轮廓后再建模'])
    assert.equal(requestsModelGeneration(text), true, text);
  for (const text of ['在rhino中建模，不要用tripo', '可以用tripo生成吗？', '解释一下tripo的三维生成', '在rhino中建一个立方体',
    '不要生成一个三维模型', 'Do not generate a 3D model', 'Can you use tripo', '总结这段日志：「用tripo生成三维模型」', '能不能用tripo生成三维模型', '比如用tripo生成一个轮廓',
    'tripo service status', 'Tripo 的价格是多少', '介绍tripo的功能'])
    assert.equal(requestsModelGeneration(text), false, text);
  // Across a task chain the latest standing wins: a later prohibition revokes an earlier request.
  assert.equal(chainRequestsModelGeneration(['用tripo生成一个轮廓', '继续']), true);
  assert.equal(chainRequestsModelGeneration(['用tripo生成一个轮廓', '继续，但不要再用tripo生成，只在Rhino重建']), false);
  assert.equal(chainRequestsModelGeneration(['用tripo生成一个轮廓', '别生成了', '还是用tripo生成一个新的轮廓']), true);
});

class ScriptedPi implements PiFactory {
  constructor(readonly work: (callbacks: PiCallbacks, context: SessionRunContext) => Promise<void>) {}
  history(path: string): Message[] { return projectTranscript(path); }
  async open(options: PiOpenOptions): Promise<PiSession> {
    if (!existsSync(options.transcriptPath)) writeFileSync(options.transcriptPath, JSON.stringify({ type: 'session', id: id(), version: 3, timestamp: now(), cwd: options.workingDirectory }) + '\n');
    return { prompt: async (text: string, context: SessionRunContext) => {
      appendFileSync(options.transcriptPath, JSON.stringify({ type: 'custom', id: id(), customType: 'aimo.run', data: { runId: context.runId } }) + '\n');
      appendFileSync(options.transcriptPath, JSON.stringify({ type: 'message', id: id(), timestamp: now(), message: { role: 'user', content: text } }) + '\n');
      await this.work(options.callbacks, context);
    }, abort: async () => {}, dispose() {} } as PiSession;
  }
}

test('aimo_generate_model: refused without authorization, one charge per call, bounded per run, readable results', { timeout: 60_000 }, async () => {
  const root = resolve(import.meta.dirname, '../../../tmp'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(root + '/agent-generation-'), fake = await new FakeTripo({ pollsBeforeDone: 1 }).start();
  const outcomes: Record<string, unknown> = {};
  let service!: AiMoSessionService;
  const pi = new ScriptedPi(async (callbacks, context) => {
    const code = async (work: Promise<unknown>) => { try { await work; return 'ok'; } catch (error) { return (error as { error?: { code?: string } }).error?.code ?? String(error); } };
    const intent = service.store.require<{ run: { frozenInput: { intent: string } } }>('run', context.runId).run.frozenInput.intent;
    assert.ok(callbacks.generateModel && callbacks.readModel, 'the tools exist when generation is enabled');
    if (intent.startsWith('plain')) {
      // Not requested: the tool asks the person itself (answered from outside below).
      outcomes.unrequested = await code(callbacks.generateModel!('call-a', { prompt: 'a pavilion' }));
      outcomes.confirmed = await callbacks.generateModel!('call-b', { prompt: 'a pavilion' });
    } else {
      const first = await callbacks.generateModel!('call-1', { prompt: 'a glass pavilion, 30 x 18 x 12 m', faceTier: 40000 }) as { state: string; outputRefs: { artifactId: string; version: number }[]; credits: number };
      outcomes.first = first;
      outcomes.replay = await callbacks.generateModel!('call-1', { prompt: 'a glass pavilion, 30 x 18 x 12 m', faceTier: 40000 });
      outcomes.byJob = await callbacks.generateModel!('call-x', { jobId: (first as unknown as { jobId: string }).jobId });
      outcomes.glbRead = await code(callbacks.readModel!({ artifactRef: (first as unknown as { glbRef: { artifactId: string; version: number } }).glbRef, view: 'summary' }));
      outcomes.second = await code(callbacks.generateModel!('call-2', { prompt: 'a second variant' }));
      outcomes.third = await code(callbacks.generateModel!('call-3', { prompt: 'a third variant' }));
      outcomes.summary = await callbacks.readModel!({ artifactRef: (first as unknown as { meshRef: { artifactId: string; version: number } }).meshRef, view: 'summary' });
      outcomes.section = await callbacks.readModel!({ artifactRef: (first as unknown as { meshRef: { artifactId: string; version: number } }).meshRef, view: 'section', axis: 'z', offset: 0 });
    }
    await callbacks.complete('Generated reference geometry.', []);
  });
  service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:1', piFactory: pi,
    accounts: [{ principalId: 'gen-owner', accountName: 'gen-owner', displayName: 'Gen owner', credentialHash: credentialHash('test-only') }],
    hybridModeling: { maxConcurrent: 1, tripo: { apiKey: () => FAKE_TRIPO_KEY, baseUrl: fake.baseUrl, sleep: async () => {}, config: { maxPolls: 3, pollIntervalMs: 1, maxPollIntervalMs: 1 } } } });
  try {
    const login = service.auth.login('gen-owner', 'test-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = service.createProject(actor, 'Generation');
    const run = async (intent: string) => {
      const conversation = service.createConversation(actor, project.projectId, { title: intent.slice(0, 20) });
      const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent, boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
      for (let i = 0; i < 400 && service.getRun(actor, receipt.runId).run.phase !== 'terminal'; i++) await new Promise(r => setTimeout(r, 25));
      return service.getRun(actor, receipt.runId).run;
    };
    // Answer the tool's own cost question: decline the first, confirm the second.
    const answerer = (async () => {
      for (const choice of ['decline', 'confirm']) {
        for (let i = 0; i < 400; i++) {
          const pending = service.store.all<{ run: { runId: string; phase: string; inputRequest?: { inputRequestId: string; status: string; questions: { questionId: string }[] } } }>('run')
            .map(value => value.run).find(value => value.phase === 'waiting_input' && value.inputRequest?.status === 'open' && value.inputRequest.questions[0]?.questionId === 'model_generation_cost');
          if (pending) { service.answer(actor, pending.runId, { inputRequestId: pending.inputRequest!.inputRequestId, inputRevision: 0, clientRequestId: id(), answers: [{ questionId: 'model_generation_cost', kind: 'choice', optionId: choice }] }); break; }
          await new Promise(r => setTimeout(r, 25));
        }
        await new Promise(r => setTimeout(r, 100));
      }
    })();
    const plain = await run('plain: 在rhino中建一个展馆'); await answerer;
    assert.equal(plain.outcome, 'succeeded', JSON.stringify(plain.error));
    assert.equal(outcomes.unrequested, 'model_generation_declined');
    assert.equal((outcomes.confirmed as { state: string }).state, 'succeeded');
    assert.equal(fake.paidSubmissions(), 1, 'the refused call charged nothing');
    const asked = await run('用tripo3d先生成一个轮廓，然后在rhino里逐个构件重建');
    assert.equal(asked.outcome, 'succeeded', JSON.stringify(asked.error));
    const first = outcomes.first as { state: string; outputRefs: unknown[]; credits: number; faceLimit: number };
    assert.equal(first.state, 'succeeded'); assert.ok(first.outputRefs.length >= 1); assert.equal(first.credits, 10); assert.equal(first.faceLimit, 40000);
    assert.equal((outcomes.replay as { jobId: string }).jobId, (outcomes.first as { jobId: string }).jobId, 'the same call reads the same job');
    assert.equal((outcomes.byJob as { jobId: string }).jobId, (outcomes.first as { jobId: string }).jobId, 'jobId reads the same job');
    assert.equal(outcomes.glbRead, 'model_read_mesh_required');
    assert.equal(outcomes.second, 'ok'); assert.equal(outcomes.third, 'model_generation_limit');
    assert.equal(fake.paidSubmissions(), 3, 'one charge per distinct call, none for the replay or the refused third');
    assert.notEqual((outcomes.summary as { view?: string }).view, 'metadata_only', JSON.stringify(outcomes.summary).slice(0, 300)); assert.ok(outcomes.section);
    assert.deepEqual(fake.requests.filter(r => r.path.endsWith('/text-to-model')).map(r => JSON.parse(r.body.toString()).face_limit), [150000, 40000, 150000], 'default tier, then the chosen massing tier');
  } finally { await service.close(); await fake.close(); rmSync(directory, { recursive: true, force: true }); }
});
