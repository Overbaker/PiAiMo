// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertContract } from '@aimo/contracts';
import type { CompletionReport, RunIntent, SessionRunContext, TargetAddress } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import type { PiCallbacks, PiFactory, PiSession } from '../src/pi.js';
import type { RunRecord } from '../src/records.js';
import { credentialHash } from '../src/auth.js';
import { CloudError, id, now } from '../src/store.js';
import { classifyModelFailure } from '../src/workflow-recovery.js';

type Work = (cb: PiCallbacks, context: SessionRunContext, service: AiMoSessionService) => Promise<void>;
async function fixture(t: TestContext, work: Work, intent = 'Answer a text question', prepare?: (service: AiMoSessionService, request: RunIntent) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-completion-ux-'));
  let calls = 0; let workError: unknown;
  const pi: PiFactory = { history: () => [], open: async options => {
    writeFileSync(options.transcriptPath, JSON.stringify({ type: 'session', version: 3, id: id() }) + '\n'); let context: SessionRunContext;
    const invoke = async () => { calls++; options.callbacks.diagnostic?.({ kind: 'model', stopReason: 'stop', durationMs: 1, inputTokens: 1, outputTokens: 1 }); try { await work(options.callbacks, context, service); } catch (error) { workError = error; throw error; } };
    return { prompt: async (_text, value) => { context = value; await invoke(); }, continue: invoke, abort: async () => {}, dispose() {} } as PiSession;
  } };
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost', taskProgress: true, piFactory: pi, accounts: [{ principalId: 'u', accountName: 'u', displayName: 'u', credentialHash: credentialHash('test') }] });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
  const project = service.createProject(actor, 'completion');
  const conversation = service.createConversation(actor, project.projectId, { title: 'completion' });
  const request: RunIntent = { clientRequestId: id(), intent, boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] };
  prepare?.(service, request);
  const receipt = service.submit(actor, conversation.conversationId, request);
  const wait = async (runId: string) => { const deadline = Date.now() + 4000; while (service.store.require<RunRecord>('run', runId).modelState !== 'stopped') { assert.ok(Date.now() < deadline); await new Promise(r => setTimeout(r, 5)); } if (workError) throw workError; return service.store.require<RunRecord>('run', runId); };
  const record = await wait(receipt.runId); if (workError) throw workError;
  return { service, actor, project, conversation, request, record, calls: () => calls, wait };
}
const hostBlocker = { blockedBy: 'host' as const, code: 'host_not_ready', message: 'Open Rhino.', next: { hint: 'Open the Rhino document.' } };
function observation(service: AiMoSessionService, ready = false, age = 0, completeness = 'complete') {
  const pairing = service.devices.pairing('u', 'Studio');
  const device = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, deviceIdentity: id(), connectorInstanceId: id(), connectorVersion: 'test' });
  const record = service.store.require<any>('device', device.deviceId); record.device.connectionState = 'online'; service.store.put('device', device.deviceId, record);
  const target: TargetAddress = { kind: 'host_selector', deviceId: device.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
  const observedAt = new Date(Date.now() - age).toISOString();
  service.store.put('discovery', device.deviceId, { targets: { deviceId: device.deviceId, observedAt, completeness, targets: [{ target, availability: ready ? 'Ready' : 'Unavailable', displayName: 'Rhino', observation: { state: 'available', observedAt } }] }, capabilities: { deviceId: device.deviceId, observedAt, completeness, catalogHash: 'sha256:x', operations: [], codeLanes: [], routerStatus: 'Ready', hostStatus: ready ? 'Ready' : 'Unavailable', supportsHostContinuation: false } });
  return target;
}
async function refused(cb: PiCallbacks): Promise<CompletionReport> {
  try { await cb.complete('done', []); assert.fail('completion should be refused'); } catch (error) {
    assert.ok(error instanceof CloudError);
    const report = (error as CloudError & { completionReport: CompletionReport }).completionReport;
    assert.ok(report, error.message); assertContract('CompletionReport', report); assert.equal(error.error.code, report.unmet[0]?.code); return report;
  }
}

test('quota and refresh_token_reused end blocked without retry or success promotion', async t => {
  for (const message of ['usage limit has been reached', 'refresh_token_reused: network timeout']) {
    const f = await fixture(t, async cb => { cb.diagnostic?.({ kind: 'model', stopReason: 'error', failureKind: classifyModelFailure('error', message), durationMs: 1, inputTokens: 0, outputTokens: 0 }); });
    assert.equal(f.record.run.outcome, 'blocked'); assert.equal(f.record.run.blockers?.[0].blockedBy, message.startsWith('usage') ? 'quota' : 'auth'); assert.equal(f.calls(), 1); assert.equal(f.record.completion, undefined);
  }
});

test('blocked reports need fresh complete server evidence and never occupy completion', async t => {
  for (const [ready, age, completeness, accepted] of [[false, 0, 'complete', true], [true, 0, 'complete', false], [false, 30000, 'complete', false], [false, 0, 'partial', false]] as const) {
    let rejection = '';
    const f = await fixture(t, async (cb, _ctx, service) => { observation(service, ready, age, completeness); try { await cb.complete('Blocked', [], { disposition: 'blocked', blockers: [hostBlocker] }); } catch (e) { rejection = (e as CloudError).error.code; } });
    assert.equal(accepted ? f.record.run.outcome : rejection, accepted ? 'blocked' : 'blocker_unverified'); assert.equal(f.record.completion, undefined);
  }
});

test('an offline selected device or no online device proves a host blocker once startup has settled', async t => {
  for (const [selected, state, settled, accepted] of [[true, 'offline', true, true], [true, 'revoked', true, true], [false, 'offline', true, true], [true, 'offline', false, false], [true, 'online', true, false], ['foreign', 'offline', true, false]] as const) {
    let rejection = '';
    const f = await fixture(t, async (cb, ctx, service) => {
      const target = observation(service, false, 60000);
      const device = service.store.require<any>('device', target.deviceId); device.device.connectionState = state; service.store.put('device', target.deviceId, device);
      // A target naming a device this principal does not own is never evidence.
      if (selected) { const record = service.store.require<RunRecord>('run', ctx.runId); record.run.selectedTarget = selected === 'foreign' ? { ...target, deviceId: id() } : target; service.store.put('run', ctx.runId, record); }
      if (settled) (service as any).startedAt = Date.now() - 30000;
      try { await cb.complete('Blocked', [], { disposition: 'blocked', blockers: [hostBlocker] }); } catch (e) { rejection = (e as CloudError).error.code; cb.diagnostic?.({ kind: 'model', stopReason: 'error', failureKind: 'request', durationMs: 1, inputTokens: 0, outputTokens: 0 }); }
    });
    // A stale online observation still proves nothing; only the server-held disconnection does.
    assert.equal(accepted ? f.record.run.outcome : rejection, accepted ? 'blocked' : 'blocker_unverified', `${selected} ${state} ${settled}`);
  }
});

test('unresolved effects retain the provider blocker in recovery_required', async t => {
  const f = await fixture(t, async (cb, ctx, service) => {
    const record = service.store.require<RunRecord>('run', ctx.runId);
    record.run.executionSummaries = [{ executionId: id(), outcome: 'unknown', revision: 1, targetObservation: { state: 'unknown', observedAt: null }, resultCompleteness: 'pending', dispatchState: 'observed_running', cancelState: 'none', artifactRefs: [] } as any]; service.store.put('run', ctx.runId, record);
    cb.diagnostic?.({ kind: 'model', stopReason: 'error', failureKind: 'quota', durationMs: 1, inputTokens: 0, outputTokens: 0 });
  });
  assert.equal(f.record.run.phase, 'recovery_required'); assert.equal(f.record.run.outcome, null); assert.equal(f.record.run.blockers?.[0].blockedBy, 'quota');
  const executionId = f.record.run.executionSummaries[0]!.executionId;
  const settled = { submit: { executionId, runId: f.record.run.runId }, snapshot: { ...f.record.run.executionSummaries[0], outcome: 'succeeded', resultCompleteness: 'complete', dispatchState: 'terminal' } };
  f.service.store.put('execution', executionId, settled);
  (f.service as any).executionChanged(settled);
  assert.equal(f.service.store.require<RunRecord>('run', f.record.run.runId).run.outcome, 'blocked');
});

test('seeded no execution, query-only and foreign delivery cannot satisfy host work; text can succeed', async t => {
  let seed = 719;
  for (let i = 0; i < 12; i++) {
    seed = seed * 16807 % 2147483647; const mode = seed % 3;
    const f = await fixture(t, async (cb, ctx, service) => {
      if (mode) service.store.put('execution', id(), { submit: { executionId: id(), runId: mode === 1 ? ctx.runId : 'foreign', target: { kind: 'host_selector', deviceId: 'd', hostInstanceId: 'h', targetKind: 'Rhino', scope: 'RhinoDocument' }, operationOrCode: { kind: 'operation', name: 'query_objects' } }, snapshot: { outcome: 'succeeded', resultCompleteness: 'complete', artifactRefs: [] }, result: { report: { success: true } }, readOnlySteps: mode === 1 ? [0] : [], mutatesRhino: mode === 2 });
      const report = await refused(cb); assert.ok(report.unmet.some(x => x.code === 'host_delivery_required'));
    }, '新建Rhino文件'); // E7: use a typed inferred document-creation requirement, not a modeling keyword.
    assert.notEqual(f.record.run.outcome, 'succeeded');
  }
  const text = await fixture(t, async cb => { await cb.complete('Text delivered', []); }); assert.equal(text.record.run.outcome, 'succeeded');
});

test('completion lists plan and visual unmet conditions together and pages at 64', async t => {
  let reports: CompletionReport[] = [];
  const f = await fixture(t, async (cb, ctx, service) => {
    const record = service.store.require<RunRecord>('run', ctx.runId);
    const plan = (service as any).progress;
    // Real plan declarations exercise the public plan path without requiring a model provider.
    for (let i = 0; i < 64; i++) await plan.mutate(record, id(), { action: 'create', subject: 'Task ' + i });
    const target = observation(service, true);
    if (!(service as any).visual.list(record).length) (service as any).visual.declare(record, { action: 'declare', title: 'Final model', criteria: ['Correct silhouette'], referenceRefs: [] }, target);
    reports = [await refused(cb)];
    assert.equal(reports[0]!.unmet.length, 64); assert.ok(reports[0]!.nextCursor);
    cb.diagnostic?.({ kind: 'model', stopReason: 'stop', durationMs: 1, inputTokens: 1, outputTokens: 1 });
    try { await cb.complete('done', [], { cursor: reports[0]!.nextCursor }); assert.fail('page two refuses'); } catch (e) { const report = (e as any).completionReport; assert.ok(report); reports.push(report); assert.equal(report.checkedRevision, reports[0]!.checkedRevision); assert.equal(report.unmet.length, 1); assert.equal(report.unmet[0].kind, 'plan'); /* E8 retains legacy visual-before-plan primary refusal. */ }
  });
  assert.notEqual(f.record.run.outcome, 'succeeded'); assert.equal(reports[0]!.status, 'unmet');
});

test('explicit blocked continuation keeps prior plan, visual work and partial artifacts', async t => {
  let prior: string | undefined;
  const f = await fixture(t, async (cb, ctx, service) => {
    if (prior) { await refused(cb); return; }
    prior = ctx.runId;
    const target = observation(service);
    await cb.todo!(id(), { action: 'create', subject: 'Unfinished output' });
    const record = service.store.require<RunRecord>('run', ctx.runId);
    service.visual.declare(record, { action: 'declare', title: 'Model', criteria: ['Visible'], referenceRefs: [] }, target);
    await cb.createCode('partial.cs', '// partial result');
    await cb.complete('Host unavailable', [], { disposition: 'blocked', blockers: [hostBlocker] });
  });
  const receipt = f.service.submit(f.actor, f.conversation.conversationId, { ...f.request, clientRequestId: id(), intent: '宿主阻塞已解除，继续完成未完成部分。', previousRunId: f.record.run.runId, expectedBoardRevision: f.service.board(f.actor, f.project.defaultBoardId).revision });
  const next = await f.wait(receipt.runId);
  assert.notEqual(next.run.runId, f.record.run.runId);
  assert.equal(next.run.continuationOfRunId, f.record.run.runId);
  assert.equal(f.service.progress.stateForModel(next.run.runId).priorPlans.length, 1);
  assert.equal(f.service.visual.list(next).length, 1);
  assert.equal(f.service.store.require<RunRecord>('run', f.record.run.runId).run.artifactRefs.length, 1);
});

test('seeded cancellation and duplicate blocked reports retain one terminal outcome under late worker and execution results', async t => {
  let seed = 8191;
  for (let i = 0; i < 12; i++) {
    seed = seed * 16807 % 2147483647;
    const cancel = seed % 2 === 0, copies = seed % 4 + 1;
    const f = await fixture(t, async (cb, ctx, service) => {
      observation(service);
      for (let j = 0; j < copies; j++) await cb.complete('Blocked', [], { disposition: 'blocked', blockers: [hostBlocker] });
      if (cancel) service.cancel({ kind: 'user', principalId: 'u', sessionId: '', csrfToken: '' }, ctx.runId, id());
    });
    const expected = cancel ? 'cancelled' : 'blocked';
    assert.equal(f.record.run.outcome, expected);
    // Deliver a worker notification through the service's real projection callback after finalization.
    const worker = assertContract('WorkerTaskSummary', { taskId: id(), batchId: id(), purpose: 'Late candidate', requestedModel: 'auto', resolvedModel: { provider: 'test', id: 'worker' }, modelVerification: 'matched', state: 'succeeded', dependency: 'required', acceptance: 'pending', revision: 2, queuedAt: 0, finishedAt: 1, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 }, result: { text: 'Late worker result' } });
    (f.service as any).workers = { snapshot: () => [worker] };
    try { for (let j = 0; j < copies; j++) (f.service as any).workerChanged(f.record.run.runId); }
    finally { (f.service as any).workers = undefined; }
    assert.equal(f.service.store.require<RunRecord>('run', f.record.run.runId).run.outcome, expected);
    const late = { submit: { runId: f.record.run.runId, executionId: id() }, snapshot: { executionId: id(), revision: 1, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', artifactRefs: [], targetObservation: { state: 'unknown', observedAt: null } } };
    late.snapshot.executionId = late.submit.executionId;
    f.service.store.put('execution', late.submit.executionId, late);
    (f.service as any).executionChanged(late);
    assert.equal(f.service.store.require<RunRecord>('run', f.record.run.runId).run.outcome, expected);
    assert.equal(f.service.store.require<RunRecord>('run', f.record.run.runId).completion, undefined);
    assert.equal(f.service.store.replay(f.conversation.conversationId, 0).filter(event => event.runId === f.record.run.runId && event.type === 'run.finished').length, 1);
  }
});

test('a later refused finish cannot retain an earlier success marker', async t => {
  const f = await fixture(t, async (cb, ctx, service) => {
    await cb.complete('Initial answer', []);
    observation(service, true);
    await assert.rejects(cb.complete('Blocked', [], { disposition: 'blocked', blockers: [hostBlocker] }), (e: unknown) => e instanceof CloudError && e.error.code === 'blocker_unverified');
    // Prevent an automatic retry from repairing this intentional failed finish.
    cb.diagnostic?.({ kind: 'model', stopReason: 'error', failureKind: 'request', durationMs: 1, inputTokens: 0, outputTokens: 0 });
  });
  assert.equal(f.record.completion, undefined); assert.equal(f.record.run.outcome, 'failed');
});

test('capability blockers require the exact missing operation on the selected observed target', async t => {
  for (const present of [true, false]) {
    const f = await fixture(t, async (cb, ctx, service) => {
      const target = observation(service, true);
      const record = service.store.require<RunRecord>('run', ctx.runId); record.run.selectedTarget = target; service.store.put('run', ctx.runId, record);
      const discovery = service.store.require<any>('discovery', target.deviceId);
      discovery.capabilities.operations = present ? [{ name: 'required_op', version: '1.0.0', source: 'host', scope: 'RhinoDocument', targetKind: 'Rhino' }] : [];
      service.store.put('discovery', target.deviceId, discovery);
      // E5 requires a target-bound observation on the authenticated current epoch.
      const device = service.store.require<any>('device', target.deviceId);
      device.device.connectionEpoch = 'current'; service.store.put('device', target.deviceId, device);
      const { actionObservation } = await import('../src/action-observation.js');
      (service as any).actionObservations.set(ctx.runId, actionObservation(target, 'current', 0, discovery, 'discover'));
      const report = () => cb.complete('Missing operation', [], { disposition: 'blocked', blockers: [{ ...hostBlocker, blockedBy: 'capability', code: 'operation_missing:required_op@1.0.0' }] });
      if (present) { await assert.rejects(report(), (e: unknown) => e instanceof CloudError && e.error.code === 'blocker_unverified'); cb.diagnostic?.({ kind: 'model', stopReason: 'error', failureKind: 'request', durationMs: 1, inputTokens: 0, outputTokens: 0 }); }
      else await report();
    });
    assert.equal(f.record.run.outcome, present ? 'failed' : 'blocked');
  }
});


test('E5 capability absence requires the exact target and current authenticated epoch', async t => {
  await fixture(t, async (cb, ctx, service) => {
    const { actionObservation } = await import('../src/action-observation.js');
    const target = observation(service, true);
    const device = service.store.require<any>('device', target.deviceId);
    device.device.connectionEpoch = 'current'; service.store.put('device', target.deviceId, device);
    const record = service.store.require<RunRecord>('run', ctx.runId);
    record.run.selectedTarget = target; service.store.put('run', ctx.runId, record);
    const observed = service.devices.observed(target.deviceId);
    const blocker = { blockedBy: 'capability' as const, code: 'operation_missing:missing@1.0.0', message: 'Missing operation', next: { hint: 'Install the operation' } };
    const report = () => cb.complete('Cannot execute', [], { disposition: 'blocked', blockers: [blocker] });
    const rejected = () => assert.rejects(report(), (e: unknown) => e instanceof CloudError && e.error.code === 'blocker_unverified');
    await rejected(); // A device-wide catalog is not selected-target evidence.
    const cache = (service as any).actionObservations;
    const other = { ...target, documentId: id() };
    cache.set(ctx.runId, actionObservation(other, 'current', 0, observed, 'discover')); await rejected();
    cache.set(ctx.runId, actionObservation(target, 'old', 0, observed, 'discover')); await rejected();
    cache.set(ctx.runId, actionObservation(target, 'current', 0, { ...observed, capabilities: { ...observed.capabilities, completeness: 'partial' } }, 'discover')); await rejected();
    cache.set(ctx.runId, actionObservation(target, 'current', 0, observed, 'discover'));
    await report();
  });
});

for (const resolution of ['remove', 'complete']) test('E4 blocked continuation resolves inherited steps explicitly: ' + resolution, async t => {
  let first = true;
  const f = await fixture(t, async (cb, ctx, service) => {
    if (first) {
      first = false;
      await cb.todo!(id(), { action: 'create', subject: 'Remaining response', delivery: 'response' });
      cb.diagnostic?.({ kind: 'model', stopReason: 'error', failureKind: 'auth', durationMs: 1, inputTokens: 0, outputTokens: 0 });
      await cb.complete('Login required', [], { disposition: 'blocked', blockers: [{ blockedBy: 'auth', code: 'auth', message: 'Login required', next: { hint: 'Login' } }] });
      return;
    }
    const report = await refused(cb);
    assert.equal(report.unmet[0]?.code, 'plan_incomplete');
    assert.equal((await cb.todo!(id(), { action: 'delete', id: 1 }) as any).isError, true);
    assert.equal((await refused(cb)).unmet[0]?.code, 'plan_incomplete');
    if (resolution === 'remove') {
      const removal = await cb.todo!(id(), { action: 'delete', id: 1, reason: 'User no longer needs this response.' });
      assert.notEqual((removal as any).isError, true);
    } else {
      assert.notEqual((await cb.todo!(id(), { action: 'update', id: 1, status: 'in_progress' }) as any).isError, true);
      const messageId = id(); cb.messageStarted?.(messageId);
      service.progress.delivered({ role: 'assistant', runId: ctx.runId, messageId, text: 'The remaining response is delivered.' } as any);
      assert.notEqual((await cb.todo!(id(), { action: 'update', id: 1, status: 'completed' }) as any).isError, true);
    }
    await cb.complete('Remaining work explicitly resolved.', []);
  });
  const before = JSON.stringify(f.service.progress.planView(f.record.run.runId));
  const receipt = f.service.submit(f.actor, f.conversation.conversationId, { ...f.request, clientRequestId: id(), intent: '继续', previousRunId: f.record.run.runId, expectedBoardRevision: f.service.board(f.actor, f.project.defaultBoardId).revision });
  const next = await f.wait(receipt.runId);
  assert.equal(next.run.outcome, 'succeeded', JSON.stringify(next.run.error));
  assert.equal(JSON.stringify(f.service.progress.planView(f.record.run.runId)), before);
});

test('E19 public run preserves the specific refusal behind completion_unverified', async t => {
  const f = await fixture(t, async cb => {
    await cb.todo!(id(), { action: 'create', subject: 'Remaining work' });
    await refused(cb);
  });
  const view = f.service.runView(f.actor, f.record.run.runId);
  assert.equal(view.error?.code, 'completion_unverified');
  assert.equal(view.completionRefusalCode, 'plan_incomplete');
});


test('E7 an explicit edit entry remains a delivery obligation even with the automatic binding label', async t => {
  await fixture(t, async (cb, ctx, service) => {
    const target = observation(service, true);
    const record = service.store.require<RunRecord>('run', ctx.runId);
    const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
    const set = service.getWorkingSet(actor, record.run.conversationId);
    service.updateWorkingSet(actor, record.run.conversationId, { expectedRevision: set.revision, routingMode: set.routingMode, entries: [{ entryId: id(), target, role: 'edit', label: 'User selected target', provenance: 'user' }] });
    assert.ok((await refused(cb)).unmet.some(item => item.code === 'host_delivery_required'));
  });
});


test('E7 mixed inspection and edit with explicit scope requires host write evidence', async t => {
  const f = await fixture(t, async (cb, ctx, service) => {
    const target = observation(service, true);
    const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
    const set = service.getWorkingSet(actor, ctx.conversationId);
    service.updateWorkingSet(actor, ctx.conversationId, { expectedRevision: set.revision, routingMode: set.routingMode,
      entries: [{ entryId: id(), target, role: 'edit', label: 'Roof', provenance: 'user' }] });
    assert.ok((await refused(cb)).unmet.some(item => item.code === 'host_delivery_required'));
  }, '检查模型并把屋顶高度改为20米');
  assert.notEqual(f.record.run.outcome, 'succeeded');
});

test('residual: implicit binding alone does not create an obligation', async t => {
  // E7 redesign intentionally leaves affirmative edits without typed scope/plan requirements to existing gates.
  const f = await fixture(t, async cb => { await cb.complete('No typed host obligation was declared.', []); },
    '在Rhino中建模', (service, request) => { request.selectedTarget = observation(service, true); });
  assert.equal(f.record.run.outcome, 'succeeded');
  assert.equal(f.service.getWorkingSet(f.actor, f.conversation.conversationId).entries[0]?.provenance, 'implicit');
});

test('E7 independent later question after implicit binding succeeds', async t => {
  const f = await fixture(t, async cb => { await cb.complete('A mesh is a collection of vertices, edges and faces.', []); },
    '当前文档是什么', (service, request) => { request.selectedTarget = observation(service, true); });
  const request = { ...f.request, clientRequestId: id(), intent: '什么是网格', expectedBoardRevision: f.service.board(f.actor, f.project.defaultBoardId).revision };
  delete request.selectedTarget;
  const receipt = f.service.submit(f.actor, f.conversation.conversationId, request);
  const later = await f.wait(receipt.runId);
  assert.equal(later.run.continuationOfRunId, undefined);
  assert.equal(later.run.outcome, 'succeeded');
  assert.equal(f.service.getWorkingSet(f.actor, f.conversation.conversationId).entries[0]?.provenance, 'implicit');
});

for (const skipped of [0, 63]) test('E4 64-step blocked continuation can clear and add replacement: ' + skipped + ' prior skipped', async t => {
  let first = true;
  let originalIds: string[] = [];
  const f = await fixture(t, async (cb, ctx, service) => {
    if (first) {
      first = false;
      for (let i = 0; i < 64; i++) assert.notEqual((await cb.todo!(id(), { action: 'create', subject: 'Step ' + i, delivery: 'response' }) as any).isError, true);
      for (let i = 1; i <= skipped; i++) assert.notEqual((await cb.todo!(id(), { action: 'delete', id: i, reason: 'No longer needed' }) as any).isError, true);
      originalIds = service.progress.planView(ctx.runId)!.steps.filter(step => step.status !== 'skipped').map(step => step.stepId);
      cb.diagnostic?.({ kind: 'model', stopReason: 'error', failureKind: 'auth', durationMs: 1, inputTokens: 0, outputTokens: 0 });
      await cb.complete('Login required', [], { disposition: 'blocked', blockers: [{ blockedBy: 'auth', code: 'auth', message: 'Login', next: { hint: 'Login' } }] });
      return;
    }
    const inherited = service.progress.planView(ctx.runId)!;
    assert.deepEqual(inherited.steps.map(step => step.stepId), originalIds);
    assert.ok((await refused(cb)).unmet.some(item => item.code === 'plan_incomplete'));
    assert.notEqual((await cb.todo!(id(), { action: 'clear', reason: 'Replace remaining work with one bounded response' }) as any).isError, true);
    const added = await cb.todo!(id(), { action: 'create', subject: 'Replacement', delivery: 'response' }) as any;
    assert.notEqual(added.isError, true, JSON.stringify(added));
    assert.ok((await refused(cb)).unmet.some(item => item.code === 'plan_incomplete'));
    cb.diagnostic?.({ kind: 'model', stopReason: 'error', failureKind: 'request', durationMs: 1, inputTokens: 0, outputTokens: 0 });
  });
  const original = JSON.stringify(f.service.progress.planView(f.record.run.runId));
  const next = f.service.submit(f.actor, f.conversation.conversationId, { ...f.request, clientRequestId: id(), intent: '继续', previousRunId: f.record.run.runId, expectedBoardRevision: f.service.board(f.actor, f.project.defaultBoardId).revision });
  await f.wait(next.runId);
  assert.equal(JSON.stringify(f.service.progress.planView(f.record.run.runId)), original);
  assert.equal(f.service.progress.stateForModel(next.runId).priorPlans[0].totalSteps, 64);
});


test('E7 host-delivery plan declaration requires a write without explicit working scope', async t => {
  await fixture(t, async cb => {
    await cb.todo!(id(), { action: 'create', subject: 'Deliver roof', delivery: 'host' });
    assert.ok((await refused(cb)).unmet.some(item => item.code === 'host_delivery_required'));
  });
});

test('E7 person edits promote implicit provenance and cannot downgrade explicit entries', async t => {
  await fixture(t, async (cb, ctx, service) => {
    const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
    let set = service.getWorkingSet(actor, ctx.conversationId);
    assert.equal(set.entries[0]?.provenance, 'implicit');
    set = service.updateWorkingSet(actor, ctx.conversationId, { routingMode: set.routingMode, expectedRevision: set.revision, entries: set.entries.map(entry => ({ ...entry, label: 'Explicitly edited roof' })) });
    assert.equal(set.entries[0]?.provenance, 'explicit');
    set = service.updateWorkingSet(actor, ctx.conversationId, { expectedRevision: set.revision, routingMode: set.routingMode, entries: set.entries.map(entry => ({ ...entry, provenance: 'implicit' })) });
    assert.equal(set.entries[0]?.provenance, 'explicit');
    assert.ok((await refused(cb)).unmet.some(item => item.code === 'host_delivery_required'));
    cb.diagnostic?.({ kind: 'model', stopReason: 'error', failureKind: 'request', durationMs: 1, inputTokens: 0, outputTokens: 0 });
  }, 'Inspect', (service, request) => { request.selectedTarget = observation(service, true); });
});

test('E7 YOLO accepted model proposal promotes an existing implicit edit entry', async t => {
  await fixture(t, async (cb, ctx, service) => {
    const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
    const set = service.getWorkingSet(actor, ctx.conversationId);
    const accepted = await cb.workingSet!({ expectedRevision: set.revision, routingMode: 'fixed', entries: set.entries.map(entry => ({ ...entry, label: 'Edited roof' })), reason: 'Edit this roof' /* E7: routingMode alone does not change resource content. */ }) as any;
    assert.equal(accepted.entries[0].provenance, 'explicit');
    assert.ok((await refused(cb)).unmet.some(item => item.code === 'host_delivery_required'));
  }, 'Inspect', (service, request) => { request.selectedTarget = observation(service, true); request.approvalMode = 'yolo'; });
});

for (const provenance of [undefined, 'user', 'legacy', 'host'] as const) test('E7 historical provenance remains explicit: ' + provenance, async t => {
  await fixture(t, async (cb, ctx, service) => {
    const target = observation(service, true);
    const entry = { entryId: id(), target, role: 'edit', label: 'Historical roof', ...(provenance ? { provenance } : {}) };
    service.store.put('working_set', ctx.conversationId, { conversationId: ctx.conversationId, revision: 1, routingMode: 'auto', entries: [entry], updatedAt: now() });
    assert.ok((await refused(cb)).unmet.some(item => item.code === 'host_delivery_required'));
  });
});


test('E4 completed ancestor dependencies stay referenced without occupying active plan steps', async t => {
  let first = true, dependency = '';
  const f = await fixture(t, async (cb, ctx, service) => {
    if (first) {
      first = false;
      await cb.todo!(id(), { action: 'create', subject: 'Verified response', delivery: 'response' });
      await cb.todo!(id(), { action: 'create', subject: 'Dependent response', delivery: 'response', blockedBy: [1] });
      await cb.todo!(id(), { action: 'update', id: 1, status: 'in_progress' });
      const messageId = id(); cb.messageStarted?.(messageId);
      service.progress.delivered({ role: 'assistant', runId: ctx.runId, messageId, text: 'Verified source response.' } as any);
      await cb.todo!(id(), { action: 'update', id: 1, status: 'completed' });
      dependency = service.progress.planView(ctx.runId)!.steps[0]!.stepId;
      cb.diagnostic?.({ kind: 'model', stopReason: 'error', failureKind: 'auth', durationMs: 1, inputTokens: 0, outputTokens: 0 });
      await cb.complete('Login required', [], { disposition: 'blocked', blockers: [{ blockedBy: 'auth', code: 'auth', message: 'Login', next: { hint: 'Login' } }] });
      return;
    }
    const plan = service.progress.planView(ctx.runId)!;
    assert.equal(plan.steps.length, 1);
    const state = service.progress.stateForModel(ctx.runId) as any;
    assert.equal(state.inheritedDependencies[plan.steps[0]!.stepId][0].stepId, dependency);
    assert.notEqual((await cb.todo!(id(), { action: 'update', id: 2, status: 'in_progress' }) as any).isError, true);
    const messageId = id(); cb.messageStarted?.(messageId);
    service.progress.delivered({ role: 'assistant', runId: ctx.runId, messageId, text: 'Dependent response delivered.' } as any);
    await cb.todo!(id(), { action: 'update', id: 2, status: 'completed' });
    await cb.complete('Both responses delivered.', []);
  });
  const before = JSON.stringify(f.service.progress.planView(f.record.run.runId));
  const next = f.service.submit(f.actor, f.conversation.conversationId, { ...f.request, clientRequestId: id(), intent: '继续', previousRunId: f.record.run.runId, expectedBoardRevision: f.service.board(f.actor, f.project.defaultBoardId).revision });
  assert.equal((await f.wait(next.runId)).run.outcome, 'succeeded');
  assert.equal(JSON.stringify(f.service.progress.planView(f.record.run.runId)), before);
});

async function scopePromotionCase(t: TestContext, mode: 'ask' | 'yolo' | 'person', newEntryId: boolean,
  role: 'edit' | 'output', deliveryMode?: 'auto' | 'rhino_geometry' | 'gh_parametric') {
  await fixture(t, async (cb, ctx, service) => {
    const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
    const before = service.getWorkingSet(actor, ctx.conversationId);
    const original = before.entries[0]!;
    assert.equal(original.provenance, 'implicit');
    const change = { expectedRevision: before.revision, routingMode: before.routingMode,
      entries: [{ ...original, entryId: newEntryId ? id() : original.entryId, role }],
      ...(deliveryMode ? { deliveryMode } : {}), reason: 'Explicitly use this resource for delivery.' };
    // E7: row-ID/provenance-only changes are the documented implicit-binding residual.
    const promoted = role !== original.role || (deliveryMode ?? before.deliveryMode ?? 'auto') !== (before.deliveryMode ?? 'auto');
    const expectedProvenance = promoted ? 'explicit' : 'implicit';
    let accepted: any;
    if (mode === 'person') {
      const proposal = service.proposeWorkingSet(actor, ctx.conversationId, change, 'user');
      accepted = service.decideWorkingSet(actor, ctx.conversationId, { proposalId: proposal.proposalId, expectedRevision: before.revision, accept: true });
    } else {
      let settled = false;
      const pending = cb.workingSet!(change, undefined, 'promotion-case');
      void pending.then(() => { settled = true; }, () => { settled = true; });
      if (mode === 'ask') {
        const deadline = Date.now() + 2000;
        while (!settled && service.getRun(actor, ctx.runId).run.phase !== 'waiting_input' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
        const waiting = service.getRun(actor, ctx.runId);
        assert.equal(waiting.run.phase, 'waiting_input', 'implicit scope promotion must not use either shortcut in ask mode');
        assert.equal(service.getWorkingSet(actor, ctx.conversationId).entries[0]!.provenance, 'implicit', 'not promoted before acceptance');
        assert.ok(waiting.workingSetProposalId);
        service.decideWorkingSet(actor, ctx.conversationId, { proposalId: waiting.workingSetProposalId, expectedRevision: before.revision, accept: true });
      }
      accepted = await pending;
    }
    assert.equal(accepted.entries[0].provenance, expectedProvenance);
    const stored = service.getWorkingSet(actor, ctx.conversationId);
    assert.equal(stored.entries[0]!.provenance, expectedProvenance);
    assert.deepEqual(stored.entries[0]!.target, original.target, 'entry IDs do not change resource identity');
    assert.equal(stored.entries[0]!.role, role);
    assert.equal(stored.revision, before.revision + 1, 'one accepted scope revision');
    if (mode === 'yolo') {
      const audit = service.store.all<any>('working_set_instruction').find(value => value.toolCallId === 'promotion-case');
      assert.equal(audit?.basis, 'yolo');
      assert.equal(service.store.require<any>('working_set_proposal', audit.proposalId).status, 'accepted');
      assert.equal(service.store.all('input_answer').length, 0);
    }
    if (promoted) assert.ok((await refused(cb)).unmet.some(item => item.code === 'host_delivery_required'));
    else await cb.complete('Identical implicit scope creates no delivery obligation.', []);
    assert.equal(service.store.all('execution').length, 0);
    cb.diagnostic?.({ kind: 'model', stopReason: 'error', failureKind: 'request', durationMs: 1, inputTokens: 0, outputTokens: 0 });
  }, 'Inspect', (service, request) => { request.selectedTarget = observation(service, true); request.approvalMode = mode === 'yolo' ? 'yolo' : 'ask'; });
}

test('residual: E7 identical scope with a different entryId keeps implicit provenance', async t => {
  await scopePromotionCase(t, 'yolo', true, 'edit');
});

test('E7 promotion precedes redundant rhino_geometry delivery preference', async t => {
  await scopePromotionCase(t, 'yolo', false, 'edit', 'rhino_geometry');
});

test('property: accepted scopes follow E7 content and delivery-mode changes across entryId and role permutations', async t => {
  for (const mode of ['ask', 'yolo', 'person'] as const)
    for (const newEntryId of [false, true])
      for (const role of ['edit', 'output'] as const)
        for (const deliveryMode of [undefined, 'auto', 'rhino_geometry', 'gh_parametric'] as const)
          await scopePromotionCase(t, mode, newEntryId, role, deliveryMode);
});

test('E7 named person authorization promotes implicit Rhino scope in ask mode without waiting', async t => {
  const f = await fixture(t, async (cb, ctx, service) => {
    const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
    const before = service.getWorkingSet(actor, ctx.conversationId);
    assert.equal(before.entries.length, 1);
    assert.equal(before.entries[0]!.provenance, 'implicit');
    assert.equal(service.getRun(actor, ctx.runId).run.frozenInput.approvalMode, 'ask');
    let settled = false;
    const pending = cb.workingSet!({ expectedRevision: before.revision, routingMode: before.routingMode,
      entries: [{ ...before.entries[0]!, role: 'edit', label: 'Explicit Rhino edit', provenance: 'explicit' }], reason: 'Apply the person-authorized edit to Rhino.' /* E7: a real content change, not provenance alone. */ }, undefined, 'named-promotion');
    void pending.then(() => { settled = true; }, () => { settled = true; });
    const deadline = Date.now() + 2000;
    while (!settled && service.getRun(actor, ctx.runId).run.phase !== 'waiting_input' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.notEqual(service.getRun(actor, ctx.runId).run.phase, 'waiting_input', 'the person already authorized the uniquely named document');
    assert.equal(settled, true, 'named authorization must complete without another answer');
    const accepted = await pending as import('@aimo/contracts').ConversationWorkingSet;
    const stored = service.getWorkingSet(actor, ctx.conversationId);
    assert.equal(accepted.entries[0]!.provenance, 'explicit');
    assert.equal(stored.entries[0]!.provenance, 'explicit');
    assert.deepEqual(stored.entries[0]!.target, before.entries[0]!.target);
    assert.equal(stored.revision, before.revision + 1);
    assert.deepEqual(service.store.get('working_set_instruction', ctx.runId + ':' + stored.revision), { intent: '修改 Rhino', revision: stored.revision });
    assert.equal(service.store.all('working_set_proposal').length, 0);
    assert.equal(service.store.replay(ctx.conversationId, 0).filter(event => event.type === 'input.requested').length, 0);
    assert.ok((await refused(cb)).unmet.some(item => item.code === 'host_delivery_required'));
    assert.equal(service.store.all('execution').length, 0);
    cb.diagnostic?.({ kind: 'model', stopReason: 'error', failureKind: 'request', durationMs: 1, inputTokens: 0, outputTokens: 0 });
  }, '修改 Rhino', (service, request) => { request.selectedTarget = observation(service, true); request.approvalMode = 'ask'; });
  assert.equal(f.record.run.outcome, 'failed', 'authorization alone is not host delivery');
});

for (const acceptance of ['named', 'proposal', 'yolo'] as const) test('E7 reading implicit A leaves unchanged implicit B untouched: ' + acceptance, async t => {
  const f = await fixture(t, async (cb, ctx, service) => {
    const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
    const initial = service.getWorkingSet(actor, ctx.conversationId);
    const a = initial.entries[0]!;
    const bTarget = observation(service, true);
    const discovery = service.store.require<any>('discovery', bTarget.deviceId);
    discovery.targets.targets[0].displayName = 'Other document'; service.store.put('discovery', bTarget.deviceId, discovery);
    const current = service.updateWorkingSet(actor, ctx.conversationId, { expectedRevision: initial.revision, routingMode: 'auto',
      entries: [...initial.entries, { entryId: id(), target: bTarget, role: 'edit', label: 'B', provenance: 'implicit' }] }, 'implicit');
    assert.ok(current.entries.every(entry => entry.provenance === 'implicit'));
    const change = { expectedRevision: current.revision, routingMode: current.routingMode, reason: 'Read A only',
      entries: current.entries.map(entry => entry.entryId === a.entryId ? { ...entry, role: 'read' as const } : entry) };
    if (acceptance === 'proposal') {
      const proposal = service.proposeWorkingSet(actor, ctx.conversationId, change, 'user');
      service.decideWorkingSet(actor, ctx.conversationId, { proposalId: proposal.proposalId, expectedRevision: current.revision, accept: true });
    } else await cb.workingSet!(change, undefined, 'read-a');
    const stored = service.getWorkingSet(actor, ctx.conversationId);
    assert.equal(stored.entries[0]!.provenance, 'explicit');
    assert.equal(stored.entries[0]!.role, 'read');
    assert.deepEqual(stored.entries[1], current.entries[1], 'carried-over B keeps its provenance and content');
    if (acceptance === 'named') {
      assert.deepEqual(service.store.get('working_set_instruction', ctx.runId + ':' + stored.revision), { intent: '读取 Rhino', revision: stored.revision });
      assert.equal(service.store.replay(ctx.conversationId, 0).filter(event => event.type === 'input.requested').length, 0);
    }
    await cb.complete('The authorized diagnostic is complete.', []);
    assert.equal(service.store.all('execution').length, 0);
  }, acceptance === 'named' ? '读取 Rhino' : 'Inspect', (service, request) => {
    request.selectedTarget = observation(service, true); request.approvalMode = acceptance === 'yolo' ? 'yolo' : 'ask';
  });
  assert.equal(f.record.run.outcome, 'succeeded');
});
