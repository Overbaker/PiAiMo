// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * aimo-run-latency-economy tasks 3.5, 3.6 and 4.7: the run approval mode contract (D12), its freezing at acceptance
 * and YOLO paid generation (D15). The freeze property runs a seeded generator (`random`); a failure names its seed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { assertContract, ContractValidationError } from '@aimo/contracts';
import type { RunIntent } from '@aimo/contracts';
import { CloudHttp } from '../src/http.js';
import { AiMoSessionService } from '../src/sessions.js';
import { approvalModeOf } from '../src/approval-mode.js';
import { credentialHash } from '../src/auth.js';
import type { RunRecord } from '../src/records.js';
import { id } from '../src/store.js';
import { actor, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';
import { deferred, random } from './worker-property-fixture.js';
import { FAKE_TRIPO_KEY, FakeTripo } from '../../../packages/hybrid-modeling/test/support/fake-tripo.js';

test('contract: approvalMode is optional ask|yolo on RunIntent and the area draft; ExecutionPreference has no yolo', () => {
  const base = { clientRequestId: id(), intent: 'x', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] };
  for (const value of [base, { ...base, approvalMode: 'ask' }, { ...base, approvalMode: 'yolo', preference: 'auto' }]) assert.doesNotThrow(() => assertContract('RunIntent', value));
  for (const value of [{ ...base, approvalMode: 'maybe' }, { ...base, approvalMode: null }, { ...base, preference: 'yolo' }]) assert.throws(() => assertContract('RunIntent', value), ContractValidationError);
  assert.doesNotThrow(() => assertContract('CanvasAreaDraft', { intent: '', references: [], preference: 'auto', approvalMode: 'yolo' }));
  assert.throws(() => assertContract('CanvasAreaDraft', { intent: '', references: [], approvalMode: 'always' }), ContractValidationError);
  const choice = { questionId: 'q', kind: 'choice', prompt: 'Spacing?', required: true, options: [{ optionId: 'a', label: '150 mm' }, { optionId: 'b', label: '200 mm' }], defaultOptionId: 'a', assumedOptionId: 'a' };
  assert.doesNotThrow(() => assertContract('InputQuestion', choice));
  assert.doesNotThrow(() => assertContract('InputRequest', { inputRequestId: 'r', runId: 'run', inputRevision: 0, questions: [choice], createdAt: new Date().toISOString(), status: 'open', blocking: false }));
});

test('legacy HTTP admissions are rejected while library approval inheritance and Durable HTTP validation remain intact', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-approval-http-'));
  const service = serviceAt(directory, new ManagedPiFactory(), true);
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
  try {
    await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    const session = service.auth.login('round2', 'round2-test-only');
    const post = (conversationId: string, body: unknown) => fetch(`http://127.0.0.1:${address.port}/api/v1/conversations/${conversationId}/runs`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'aimo_session=' + session.sessionId, 'x-csrf-token': session.session.csrfToken, origin: 'http://127.0.0.1:3000' }, body: JSON.stringify(body) });
    for (const [mode, expected] of [[undefined, 'yolo'], ['ask', 'ask'], ['yolo', 'yolo']] as const) {
      const task = newTask(service);
      service.updateProjectSettings(actor, task.project.projectId, { approvalMode: 'yolo', expectedRevision: 0 });
      http.durable.metadata.insert(task.conversation.conversationId, { runtime: 'legacy-0.85', frozen: false });
      const response = await post(task.conversation.conversationId, { ...task.intent, ...(mode ? { approvalMode: mode } : {}) });
      assert.equal(response.status, 410, await response.clone().text()); assert.equal((await response.json()).code, 'runtime_unsupported');
      const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, ...(mode ? { approvalMode: mode } : {}) });
      assert.equal(service.getRun(actor, receipt.runId).run.frozenInput.approvalMode, expected);
      assert.deepEqual(service.getRun(actor, receipt.runId).run.approvalResolution, { source: mode ? 'intent' : 'project', projectSettingsRevision: 1 });
      await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'Run did not finish');
    }
    for (const body of [{ approvalMode: 'maybe' }, { approvalMode: 'YOLO' }, { preference: 'yolo' }]) {
      const task = newTask(service);
      http.durable.metadata.insert(task.conversation.conversationId, { runtime: 'durable-1', frozen: false, durableId: task.conversation.conversationId });
      const response = await post(task.conversation.conversationId, { ...task.intent, ...body });
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.equal((await response.json() as { code: string }).code, 'invalid_contract');
      assert.equal(service.store.all<RunRecord>('run').filter(run => run.run.conversationId === task.conversation.conversationId).length, 0);
    }
  } finally { await http.close(); await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------------------------------------------
// 3.6 — whatever changes after acceptance (the client's request object, the next run's mode, a restart and resume),
// the mode the working-set callback acts on equals the accepted snapshot.
// ---------------------------------------------------------------------------------------------------------------
test('PBT freeze: the callback mode always equals the accepted snapshot across mutation, restart and mixed chains', { timeout: 180_000 }, async () => {
  for (let seed = 1; seed <= 10; seed++) {
    const rng = random(seed * 31337), directory = mkdtempSync(join(tmpdir(), 'aimo-approval-freeze-'));
    const observed = new Map<string, { seen: string; behaved: string }>(); const gates = new Map<string, ReturnType<typeof deferred<void>>>();
    let service!: AiMoSessionService;
    const factory = new ManagedPiFactory(async (_manager, callbacks, context, signal) => {
      const gate = gates.get(context.runId);
      if (gate) await Promise.race([gate.promise, new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }))]);
      const seen = approvalModeOf(service.store.require<RunRecord>('run', context.runId).run.frozenInput);
      const set = service.getWorkingSet(actor, context.conversationId);
      await callbacks.workingSet!({ expectedRevision: set.revision, routingMode: set.routingMode === 'auto' ? 'fixed' : 'auto', entries: set.entries, reason: 'Toggle routing.' }, signal, 'scope-' + context.runId);
      const asked = service.store.all<{ runId: string }>('input_answer').some(answer => answer.runId === context.runId);
      observed.set(context.runId, { seen, behaved: asked ? 'ask' : 'yolo' });
      await callbacks.complete('Done.', []);
    });
    service = serviceAt(directory, factory, true);
    const answerAsk = () => { for (const record of service.store.all<RunRecord>('run')) if (record.run.phase === 'waiting_input' && record.run.inputRequest?.status === 'open') service.answer(actor, record.run.runId, { clientRequestId: id(), inputRequestId: record.run.inputRequest.inputRequestId, inputRevision: record.run.inputRequest.inputRevision, answers: [{ questionId: 'working_set', kind: 'choice', optionId: 'reject' }] }); };
    try {
      const task = newTask(service); const expected = new Map<string, string>(); let previous: string | undefined;
      for (let step = 0, length = 2 + rng.int(3); step < length; step++) {
        const mode = rng.pick([undefined, 'ask', 'yolo', 'bogus'] as const);
        const intent: RunIntent = { ...task.intent, clientRequestId: id(), intent: step ? '继续' : 'Adjust the scope.', ...(previous ? { previousRunId: previous } : {}), ...(mode ? { approvalMode: mode as RunIntent['approvalMode'] } : {}) };
        if (mode === 'bogus') { assert.throws(() => assertContract('RunIntent', intent), ContractValidationError, `seed ${seed}`); continue; }
        const projectMode = rng.pick(['ask', 'yolo'] as const);
        const revision = service.project(actor, task.project.projectId).settings!.revision;
        service.updateProjectSettings(actor, task.project.projectId, { approvalMode: projectMode, expectedRevision: revision });
        const restart = rng.chance(0.35);
        // The gate holds the model until the test has mutated the request (and possibly restarted the service).
        const gate = deferred<void>();
        const receipt = service.submit(actor, task.conversation.conversationId, assertContract<RunIntent>('RunIntent', intent));
        gates.set(receipt.runId, gate);
        expected.set(receipt.runId, mode ?? projectMode);
        service.updateProjectSettings(actor, task.project.projectId, { approvalMode: projectMode === 'ask' ? 'yolo' : 'ask', expectedRevision: revision + 1 });
        assert.equal(service.submit(actor, task.conversation.conversationId, intent).runId, receipt.runId, `seed ${seed}: duplicate`);
        assert.deepEqual(service.getRun(actor, receipt.runId).run.approvalResolution, { source: mode ? 'intent' : 'project', projectSettingsRevision: revision + 1 });
        // The client keeps and mutates its own object; the next draft switches mode.
        intent.approvalMode = mode === 'yolo' ? 'ask' : 'yolo';
        if (restart) {
          await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'running', `seed ${seed}: run did not start`);
          await service.close();
          service = serviceAt(directory, factory);
          const run = service.getRun(actor, receipt.runId).run; assert.equal(run.phase, 'interrupted');
          service.resume(actor, receipt.runId, { resumeRequestId: id(), expectedRunRevision: run.revision });
        }
        gate.resolve();
        await eventually(() => { answerAsk(); return service.getRun(actor, receipt.runId).run.phase === 'terminal'; }, `seed ${seed}: run did not finish`, 15_000);
        previous = receipt.runId;
      }
      for (const [runId, mode] of expected) {
        assert.equal(service.getRun(actor, runId).run.frozenInput.approvalMode, mode, `seed ${seed}: frozen snapshot`);
        assert.deepEqual(observed.get(runId), { seen: mode, behaved: mode }, `seed ${seed}: callback acted on the accepted mode`);
      }
    } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
  }
});

// ---------------------------------------------------------------------------------------------------------------
// 4.7 — a YOLO run generates without the cost question, basis yolo, and the third generation is still refused.
// ---------------------------------------------------------------------------------------------------------------
test('YOLO paid generation: no cost question, basis yolo, the per-run limit of two still refuses the third', { timeout: 60_000 }, async () => {
  const root = resolve(import.meta.dirname, '../../../tmp'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(root + '/approval-generation-'), fake = await new FakeTripo({ pollsBeforeDone: 1 }).start();
  const outcomes: string[] = [];
  const factory = new ManagedPiFactory(async (_manager, callbacks) => {
    for (const call of ['g-1', 'g-2', 'g-3']) {
      try { await callbacks.generateModel!(call, { prompt: 'a pavilion ' + call }); outcomes.push('ok'); }
      catch (error) { outcomes.push((error as { error?: { code?: string } }).error?.code ?? String(error)); }
    }
    await callbacks.complete('Done.', []);
  });
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:1', piFactory: factory,
    accounts: [{ principalId: 'round2', accountName: 'round2', displayName: 'Round2', credentialHash: credentialHash('test-only') }],
    hybridModeling: { maxConcurrent: 1, tripo: { apiKey: () => FAKE_TRIPO_KEY, baseUrl: fake.baseUrl, sleep: async () => {}, config: { maxPolls: 3, pollIntervalMs: 1, maxPollIntervalMs: 1 } } } });
  try {
    const task = newTask(service);
    const receipt = service.submit(actor, task.conversation.conversationId, { ...task.intent, intent: '在 Rhino 里做一个展亭', approvalMode: 'yolo' });
    await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'Generation run did not finish', 50_000);
    assert.deepEqual(outcomes, ['ok', 'ok', 'model_generation_limit']);
    assert.equal(service.store.all('input_answer').length, 0, 'no cost question was asked');
    assert.equal(service.getRun(actor, receipt.runId).run.inputRequest, undefined);
    assert.deepEqual(service.store.all<{ basis: string }>('agent_model_generation').map(value => value.basis), ['yolo', 'yolo']);
  } finally { await service.close(); await fake.close(); rmSync(directory, { recursive: true, force: true }); }
});
