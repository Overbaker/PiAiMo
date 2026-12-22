// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ArtifactRef, SessionRunContext } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import type { PiCallbacks, PiFactory, PiSession } from '../src/pi.js';
import { credentialHash } from '../src/auth.js';
import { CloudError, id } from '../src/store.js';

async function fixture(t: TestContext, work: (callbacks: PiCallbacks, context: SessionRunContext, attempt: number, service: AiMoSessionService) => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-delivery-'));
  let calls = 0;
  const factory: PiFactory = { history: () => [], open: async options => {
    writeFileSync(options.transcriptPath, '');
    let context: SessionRunContext;
    const invoke = async () => { options.callbacks.diagnostic?.({ kind: 'model', provider: 'observed', model: 'actual-model', stopReason: 'stop', durationMs: 1, inputTokens: 1, outputTokens: 1 }); await work(options.callbacks, context, calls++, service); };
    return { prompt: async (_text, value) => { context = value; await invoke(); }, continue: async () => invoke(), abort: async () => {}, dispose: () => {} } as PiSession;
  } };
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost', taskProgress: true, piFactory: factory, accounts: [{ principalId: 'u', accountName: 'u', displayName: 'u', credentialHash: credentialHash('test') }] });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
  const project = service.createProject(actor, 'delivery');
  const conversation = service.createConversation(actor, project.projectId, { title: 'delivery' });
  const receipt = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'complete work', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  const deadline = Date.now() + 3000;
  while (!['terminal', 'recovery_required'].includes(service.getRun(actor, receipt.runId).run.phase)) { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 10)); }
  return { service, run: service.getRun(actor, receipt.runId).run, calls: () => calls };
}

test('normal premature stop continues once and records actual model identity', async t => {
  const f = await fixture(t, async (cb, _context, attempt) => { if (attempt === 1) await cb.complete('delivered', []); });
  assert.equal(f.run.outcome, 'succeeded'); assert.equal(f.calls(), 2);
  assert.deepEqual(f.run.models, [{ provider: 'observed', model: 'actual-model' }]);
});

test('agent callback refuses direct and sequence command macros before discovery or host dispatch', async t => {
  const f = await fixture(t, async (cb, _context, _attempt, service) => {
    t.mock.method(service.devices, 'discover', async () => { throw new Error('Policy refusal must precede discovery'); });
    const macro = { kind: 'operation' as const, name: 'run_command', version: '1.0.0', parameters: { Macro: '! _Zoom _Extents' } };
    for (const call of [macro, { kind: 'sequence' as const, steps: [macro] }]) {
      await assert.rejects(cb.execute(id(), call, [], undefined, undefined, undefined, undefined, true), (error: unknown) => error instanceof CloudError && error.error.code === 'agent_operation_forbidden');
    }
    assert.equal(service.store.all('execution').length, 0);
    await cb.complete('Policy checked', []);
  });
  assert.equal(f.run.outcome, 'succeeded', JSON.stringify(f.run.error));
});

test('repeated normal stops are bounded and persisted', async t => {
  const f = await fixture(t, async () => {});
  assert.equal(f.calls(), 3); assert.equal(f.run.error?.code, 'completion_unverified');
  assert.match(f.run.error!.message, /2 次/);
  assert.equal(f.service.store.get<any>('run', f.run.runId).completionContinuations, 2);
});

test('rejected completion does not continue or publish delivery', async t => {
  const f = await fixture(t, async cb => { await assert.rejects(cb.complete('invalid', [{ artifactId: 'not-authorized', version: 1 }])); });
  assert.equal(f.calls(), 1); assert.equal(f.run.outcome, 'failed'); assert.equal(f.run.deliverableRefs, undefined);
  assert.match(f.run.error!.message, /核验/);
});

test('delivery selection separates same-format code and images from evidence and intermediate files', async t => {
  let delivered: ArtifactRef, intermediate: ArtifactRef, report: ArtifactRef;
  const f = await fixture(t, async (cb, context, _attempt, service) => {
    const record = service.store.get<any>('run', context.runId);
    delivered = service.artifacts.createManaged(record.projectId, context.runId, 'final.png', 'image', 'image', 'image/png');
    intermediate = service.artifacts.createManaged(record.projectId, context.runId, 'check.png', 'image', 'image', 'image/png');
    report = service.artifacts.createManaged(record.projectId, context.runId, 'result.json', '{}', 'json', 'application/json');
    const artifact = service.store.get<any>('artifact', report.artifactId + ':1'); artifact.sourceExecutionId = 'report-execution'; service.store.put('artifact', report.artifactId + ':1', artifact);
    service.store.put('execution', 'report-execution', { submit: { runId: 'historical' }, result: { report: { dataArtifactRef: report } } });
    await cb.complete('final image', [delivered, report]);
  });
  assert.equal(f.run.outcome, 'succeeded'); assert.deepEqual(f.run.deliverableRefs, [delivered!]);
  assert.equal(f.service.artifacts.get(delivered!).presentation, 'deliverable');
  assert.equal(f.service.artifacts.get(intermediate!).presentation, 'intermediate');
  assert.equal(f.service.artifacts.get(report!).presentation, 'evidence');
  assert.equal(f.run.artifactRefs.length, 3);
});

test('generated C# stays intermediate unless explicitly delivered; legacy files are retained', async t => {
  let source: ArtifactRef, working: ArtifactRef;
  const f = await fixture(t, async (cb) => {
    source = await cb.createCode('source.cs', 'class Source {}');
    working = await cb.createCode('working.cs', 'class Working {}');
    await cb.complete('Requested source delivered', [source]);
  });
  assert.equal(f.service.artifacts.get(source!).presentation, 'deliverable');
  assert.equal(f.service.artifacts.get(working!).presentation, 'intermediate');
  const saved = f.service.store.get<any>('run', f.run.runId); delete saved.run.deliverableRefs; f.service.store.put('run', f.run.runId, saved);
  assert.equal(f.service.artifacts.get(source!).presentation, 'intermediate');
  assert.equal(f.service.artifacts.list(saved.projectId).length, 2);
});

test('new work invalidates the previous selection and a failed finish cannot publish it', async t => {
  let first: ArtifactRef;
  const f = await fixture(t, async cb => {
    first = await cb.createCode('first.cs', 'class First {}'); await cb.complete('initial delivery', [first]);
    await cb.createCode('revision.cs', 'class Revision {}');
    await assert.rejects(cb.complete('', [first]));
  });
  assert.equal(f.run.outcome, 'failed'); assert.equal(f.run.deliverableRefs, undefined);
  assert.equal(f.service.artifacts.get(first!).presentation, 'intermediate');
});

test('both reserved Connector report outputs remain evidence even if only the last has dataArtifactRef', async t => {
  let report: ArtifactRef;
  const f = await fixture(t, async (cb, context, _attempt, service) => {
    const saved = service.store.get<any>('run', context.runId);
    report = service.artifacts.createManaged(saved.projectId, context.runId, 'result.json', '{}', 'json', 'application/json');
    const artifact = service.store.get<any>('artifact', report.artifactId + ':1'); artifact.sourceExecutionId = 'legacy-execution'; service.store.put('artifact', report.artifactId + ':1', artifact);
    await cb.complete('text-only result', [report]);
  });
  assert.deepEqual(f.run.deliverableRefs, []); assert.equal(f.service.artifacts.get(report!).presentation, 'evidence');
});

test('durable continuation count is not reset for a recovered run', async t => {
  const f = await fixture(t, async (_cb, context, _attempt, service) => {
    const saved = service.store.get<any>('run', context.runId); saved.completionContinuations = 2; service.store.put('run', context.runId, saved);
  });
  assert.equal(f.calls(), 1); assert.equal(f.run.outcome, 'failed');
});

test('cancellation prevents continuation', async t => {
  const f = await fixture(t, async (_cb, context, _attempt, service) => {
    const saved = service.store.get<any>('run', context.runId); saved.run.cancelSummary.requested = true; service.store.put('run', context.runId, saved);
  });
  assert.equal(f.calls(), 1); assert.equal(f.run.outcome, 'cancelled');
});

test('provider abnormal stop prevents continuation and reports a specific cause', async t => {
  const f = await fixture(t, async cb => {
    cb.diagnostic?.({ kind: 'model', provider: 'observed', model: 'actual-model', stopReason: 'length', durationMs: 1, inputTokens: 1, outputTokens: 1 });
  });
  assert.equal(f.calls(), 1); assert.equal(f.run.outcome, 'failed'); assert.match(f.run.error!.message, /响应长度/);
});

for (const outcome of ['unknown', 'failed'] as const) test(`${outcome} host execution is a fact: recovery continues to its stall bound and preserves evidence`, async t => {
  const f = await fixture(t, async (_cb, context, _attempt, service) => {
    const saved = service.store.get<any>('run', context.runId);
    saved.run.executionSummaries = [{ executionId: 'prior-execution', revision: 1, dispatchState: outcome === 'unknown' ? 'observed_running' : 'terminal', cancelState: 'none', outcome, resultCompleteness: outcome === 'unknown' ? 'pending' : 'complete', artifactRefs: [], targetObservation: { state: 'unknown', observedAt: null } }];
    service.store.put('run', context.runId, saved);
  });
  assert.equal(f.calls(), 3); assert.equal(f.run.phase, outcome === 'unknown' ? 'recovery_required' : 'terminal');
  assert.equal(f.run.executionSummaries[0]?.executionId, 'prior-execution');
});

test('a refused completion with an execution still unknown ends recoverable, not failed', async t => {
  const f = await fixture(t, async (cb, context, _attempt, service) => {
    const saved = service.store.get<any>('run', context.runId);
    saved.run.executionSummaries = [{ executionId: 'prior-execution', revision: 1, dispatchState: 'observed_running', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending', artifactRefs: [], targetObservation: { state: 'unknown', observedAt: null } }];
    service.store.put('run', context.runId, saved);
    await cb.complete('Delivered with a historical unknown execution.', []);
  });
  // The protocol keeps "succeeded" for fully reconciled results; the unknown write is reconciled later, never failed.
  assert.equal(f.calls(), 1); assert.equal(f.run.phase, 'recovery_required'); assert.notEqual(f.run.outcome, 'failed');
  assert.equal(f.service.store.get<any>('run', f.run.runId).completion, undefined);
});

async function deliverStep(cb: PiCallbacks, context: SessionRunContext, service: AiMoSessionService, step: number): Promise<void> {
  await cb.todo!(id(), { action: 'update', id: step, status: 'in_progress' });
  const messageId = id(); service.progress.associate(context.runId, 'message:' + messageId);
  service.progress.delivered({ messageId, runId: context.runId, role: 'assistant', text: '已交付步骤 ' + step, artifactRefs: [], createdAt: new Date().toISOString() });
  await cb.todo!(id(), { action: 'update', id: step, status: 'completed' });
}

test('new verified steps allow a final finish beyond two total continuations', async t => {
  const f = await fixture(t, async (cb, context, attempt, service) => {
    if (attempt === 0) for (let i = 0; i < 3; i++) await cb.todo!(id(), { action: 'create', subject: '步骤 ' + i, delivery: 'response' });
    if (attempt < 3) await deliverStep(cb, context, service, attempt + 1);
    else await cb.complete('All three steps delivered', []);
  });
  assert.equal(f.run.outcome, 'succeeded'); assert.equal(f.calls(), 4);
  assert.equal(f.service.store.get<any>('run', f.run.runId).completionContinuations, 3);
});

test('verified progress still has an eight-continuation overall bound', async t => {
  const f = await fixture(t, async (cb, context, attempt, service) => {
    if (attempt === 0) for (let i = 0; i < 10; i++) await cb.todo!(id(), { action: 'create', subject: '步骤 ' + i, delivery: 'response' });
    await deliverStep(cb, context, service, attempt + 1);
  });
  assert.equal(f.run.outcome, 'failed'); assert.equal(f.calls(), 9); assert.match(f.run.error!.message, /8 次/);
});

test('creating plans without verified delivery does not reset the stagnant bound', async t => {
  const f = await fixture(t, async (cb, _context, attempt) => { await cb.todo!(id(), { action: 'create', subject: '未交付计划 ' + attempt, delivery: 'response' }); });
  assert.equal(f.calls(), 3); assert.equal(f.run.outcome, 'failed'); assert.match(f.run.error!.message, /2 次/);
});

test('a rejected finish with an unfinished response step continues to deliver and verify that step', async t => {
  const f = await fixture(t, async (cb, context, attempt, service) => {
    if (attempt === 0) {
      await cb.todo!(id(), { action: 'create', subject: '交付剩余说明', delivery: 'response' });
      await assert.rejects(cb.complete('Not delivered yet', []), /剩余任务步骤/);
    } else {
      await deliverStep(cb, context, service, 1);
      await cb.complete('Delivered the missing response', []);
    }
  });
  assert.equal(f.run.outcome, 'succeeded'); assert.equal(f.calls(), 2);
  assert.equal(f.run.recovery?.cause, 'repair');
});
