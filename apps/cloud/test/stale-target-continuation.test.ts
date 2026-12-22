// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertContract, canonicalJson } from '@aimo/contracts';
import { assertContract as webContract } from '@aimo/contracts/web';
import type { TargetAddress, TargetRecovery, DiscoveryResult, RunIntent } from '@aimo/contracts';
import type { ConversationRecord, RunRecord } from '../src/records.js';
import type { DeviceRecord } from '../src/auth.js';
import type { PiCallbacks, PiOpenOptions } from '../src/pi.js';
import { CloudError, digest, id, now } from '../src/store.js';
import { hybridWorkerTools } from '../src/hybrid-modeling/tools.js';
import { actor, eventually, executionResult, ManagedPiFactory, newTask, openManager, serviceAt, waitForAbort } from './support/round2.js';
import { textOnlyPi } from './support/text-only-pi.js';

const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const operation = { kind: 'operation', name: 'test_write', version: '1.0.0', parameters: {} } as const;
const random = (seed: number) => (n: number) => (seed = seed * 16807 % 2147483647) % n;
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };
const document = (deviceId: string, gh = false): TargetAddress => ({ kind: 'host_selector', deviceId, hostInstanceId: '11111111-1111-4111-8111-111111111111', documentId: id(), targetKind: gh ? 'Grasshopper' : 'Rhino', scope: gh ? 'GhDocument' : 'RhinoDocument' });
const observation = (deviceId: string, targets: TargetAddress[]): DiscoveryResult => ({
  targets: { deviceId, observedAt: now(), completeness: 'complete', targets: targets.map(target => ({ target, availability: 'Ready', displayName: '同名文档', observation: { state: 'available', observedAt: now() } })) },
  capabilities: { deviceId, observedAt: now(), completeness: 'complete', catalogHash: digest([]), routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: [], supportsHostContinuation: false },
});

/** Real SQLite/session service; only device transport and the model provider are scripted.
 * Private access is confined to test seams: no production exports or alternative recovery implementation.
 */
function fixture(t: TestContext, live = false, factory = new ManagedPiFactory(async () => {})) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-stale-'));
  const service = serviceAt(directory, factory, true);
  const internal = service as any;
  if (!live) t.mock.method(internal, 'start', () => {});
  const views = new Map<string, DiscoveryResult>();
  const observed = t.mock.method(service.devices, 'observed', (deviceId: string) => structuredClone(views.get(deviceId)!));
  const discover = t.mock.method(service.devices, 'discover', async (deviceId: string) => structuredClone(views.get(deviceId)!));
  const submits = t.mock.method(service.devices, 'submit', async () => { throw new Error('Unexpected device submission'); });
  const device = (owner = actor.principalId) => {
    const p = service.devices.pairing(owner, 'Recovery fixture');
    const c = service.devices.pair({ pairingId: p.pairingId, pairingCode: p.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: id() });
    state(c.deviceId, 'online'); views.set(c.deviceId, observation(c.deviceId, [])); return c.deviceId;
  };
  const state = (deviceId: string, value: 'online' | 'offline' | 'revoked') => {
    const r = service.store.require<DeviceRecord>('device', deviceId); r.device.connectionState = value; service.store.put('device', deviceId, r);
  };
  const deviceId = device(), old = document(deviceId), current = document(deviceId);
  views.set(deviceId, observation(deviceId, [current]));
  const task = (target = old) => {
    const task = newTask(service), c = service.store.require<ConversationRecord>('conversation', task.conversation.conversationId);
    c.selectedTarget = target; service.store.put('conversation', c.summary.conversationId, c);
    service.getWorkingSet(actor, c.summary.conversationId); // Materialize legacy scope before taking snapshots.
    return task;
  };
  const record = (runId: string) => service.store.require<RunRecord>('run', runId);
  const submit = (task = f.task(), extra: Partial<RunIntent> = {}) => service.submit(actor, task.conversation.conversationId, { ...task.intent, ...extra }).runId;
  const snapshot = (conversationId: string) => ({ conversation: service.store.require<ConversationRecord>('conversation', conversationId), set: service.getWorkingSet(actor, conversationId), runs: service.store.all('run'), requests: service.store.all('request') });
  const choose = (runId: string, target = current, expectedRevision = record(runId).run.targetRecovery!.revision) => service.resolveTargetRecovery(actor, runId, { action: 'select', target, expectedRevision });
  const history = (runId: string) => service.resolveTargetRecovery(actor, runId, { action: 'history_only', expectedRevision: record(runId).run.targetRecovery!.revision });
  const wait = (runId: string) => eventually(() => record(runId).run.recovery?.cause === 'target', 'Target recovery did not reach waiting');
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const f = { directory, service, internal, factory, views, observed, discover, submits, device, state, deviceId, old, current, task, record, submit, snapshot, choose, history, wait };
  return f;
}

/** Uses the same durable SessionManager as ManagedPiFactory; records actual continuation calls. */
class RecoveryPi extends ManagedPiFactory {
  sends = 0; active = 0; maxActive = 0; aborts = 0;
  async open(options: PiOpenOptions) {
    this.opens++;
    const manager = openManager(options), abort = new AbortController();
    const has = (type: string, runId: string) => manager.getBranch().some((e: any) => e.type === 'custom_message' && e.customType === type && e.details?.runId === runId);
    const append = (type: string, runId: string) => manager.appendCustomMessageEntry(type, type, false, { runId });
    return {
      prompt: async (text: string, context: any) => {
        this.prompts.push(text); this.contexts.push(context);
        manager.appendCustomEntry('aimo.run', { runId: context.runId });
        manager.appendMessage({ role: 'user', content: text, timestamp: Date.now() });
        if (context.targetRecovery?.status === 'awaiting_confirmation' && !has('aimo.target-recovery', context.runId)) append('aimo.target-recovery', context.runId);
        await this.work(manager, options.callbacks, context, abort.signal);
      },
      hasTargetRecoveryExplained: (runId: string) => has('aimo.target-recovery', runId),
      hasTargetRecoveryResolved: (runId: string) => has('aimo.target-recovery-resolved', runId),
      resolveTargetRecovery: async (runId: string) => {
        this.sends++; this.active++; this.maxActive = Math.max(this.maxActive, this.active);
        try { append('aimo.target-recovery-resolved', runId); await options.callbacks.complete('History answered.', []); }
        finally { this.active--; }
      },
      abort: async () => { this.aborts++; abort.abort(); }, dispose() {},
    };
  }
}
const transcript = (f: ReturnType<typeof fixture>, runId: string) => {
  const c = f.service.store.require<ConversationRecord>('conversation', f.record(runId).run.conversationId);
  return readFileSync(c.transcriptPath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
};
const proofCount = (f: ReturnType<typeof fixture>, runId: string, type = 'aimo.target-recovery-resolved') => transcript(f, runId).filter(e => e.type === 'custom_message' && e.customType === type && e.details?.runId === runId).length;

// 5.1: one service-side test for each specification scenario. Browser rendering belongs to 5.10.
test('5.1 Rhino restarted after the last task', async t => {
  const f = fixture(t), task = f.task(), before = f.snapshot(task.conversation.conversationId), runId = f.submit(task), run = f.record(runId).run;
  assert.equal(run.selectedTarget, undefined); assert.deepEqual(run.targetRecovery!.previousTarget, f.old);
  assert.deepEqual(run.targetRecovery!.candidates.map(c => c.target), [f.current]);
  assert.deepEqual(f.snapshot(task.conversation.conversationId).set, before.set);
  assert.deepEqual(f.snapshot(task.conversation.conversationId).conversation.selectedTarget, f.old);
});
test('5.9b P10 other project members see recovery state but no candidates or document paths', t => {
  const f = fixture(t), task = f.task(), runId = f.submit(task);
  const member = { kind: 'user' as const, principalId: 'other-member', sessionId: '', csrfToken: '' };
  const authorize = f.service.auth.authorize.bind(f.service.auth);
  t.mock.method(f.service.auth, 'authorize', (who: typeof member, projectId: string) => who.principalId === member.principalId ? undefined : authorize(who, projectId));
  const own = f.service.runView(actor, runId).targetRecovery!, seen = f.service.runView(member, runId).targetRecovery!;
  assert.ok(own.candidates.length > 0);
  assert.deepEqual(seen.candidates, []); assert.equal(seen.candidatesTruncated, false); assert.equal(seen.observedAt, undefined);
  assert.deepEqual(seen.previous, { hostKind: own.previous.hostKind, labelSource: 'address' });
  assert.equal(seen.status, own.status); assert.equal(seen.revision, own.revision);
  const current = f.service.conversation(member, task.conversation.conversationId).currentRun!;
  assert.deepEqual(current.targetRecovery!.candidates, []);
  assert.equal(JSON.stringify(f.service.visibleRun(member, f.record(runId).run)).includes('filePath'), false);
});

test('5.1 Explicit unavailable target changes no run, request or working set', t => {
  const f = fixture(t), task = f.task(), before = f.snapshot(task.conversation.conversationId);
  assert.throws(() => f.submit(task, { selectedTarget: f.old }), denied('target_not_observed'));
  assert.deepEqual(f.snapshot(task.conversation.conversationId), before);
});
test('5.1 Revoked device returns only the authorization error', t => {
  const f = fixture(t), task = f.task(); f.state(f.deviceId, 'revoked');
  assert.throws(() => f.submit(task), (error: any) => {
    assert.ok(denied('device_revoked')(error)); assert.equal(error.status, 403); assert.equal(error.error.details, undefined); return true;
  });
  assert.equal(f.service.store.all('run').length, 0);
});
test('5.1 Assistant answers a history question first; recovery is visible before Pi opens', async t => {
  const pi = new RecoveryPi(async () => {}), f = fixture(t, true, pi);
  const runId = f.submit(undefined, { intent: 'Which Grasshopper definition did we change?' });
  assert.equal(pi.opens, 0); assert.equal(f.service.runView(actor, runId).targetRecovery!.status, 'awaiting_confirmation');
  await f.wait(runId); assert.deepEqual(pi.contexts[0]!.targetRecovery!.previousTarget, f.old);
  assert.equal(proofCount(f, runId, 'aimo.target-recovery'), 1); await f.history(runId);
});
test('5.1 No document is available; offline caches are excluded', t => {
  const f = fixture(t); f.state(f.deviceId, 'offline');
  const recovery = f.record(f.submit()).run.targetRecovery!;
  assert.equal(recovery.reason, 'device_offline'); assert.deepEqual(recovery.candidates, []);
});
test('5.1 Model fails on its first turn and waits instead of failing', async t => {
  const f = fixture(t, true, new RecoveryPi(async () => { throw new Error('Scripted provider failure'); }));
  const runId = f.submit(); await f.wait(runId);
  assert.equal(f.record(runId).run.outcome, null); assert.ok(f.record(runId).run.targetRecovery!.explainedAt); await f.history(runId);
});
test('5.1 User selects a current document and continues once', async t => {
  const pi = new RecoveryPi(async () => {}), f = fixture(t, true, pi), runId = f.submit(); await f.wait(runId);
  await Promise.all([f.choose(runId), f.choose(runId)]);
  await eventually(() => f.record(runId).run.phase === 'terminal', 'Selection did not finish');
  const run = f.record(runId).run, set = f.service.getWorkingSet(actor, run.conversationId);
  assert.deepEqual(run.selectedTarget, f.current); assert.deepEqual(f.snapshot(run.conversationId).conversation.selectedTarget, f.current);
  assert.ok(set.entries.some(e => canonicalJson(e.target) === canonicalJson(f.current) && e.role === 'edit' && e.provenance === 'implicit'));
  assert.equal(pi.sends, 1); assert.equal(proofCount(f, runId), 1);
});
test('5.1 Selected document disappears before the selection arrives', async t => {
  const f = fixture(t), runId = f.submit(); f.views.set(f.deviceId, observation(f.deviceId, []));
  await assert.rejects(f.choose(runId), denied('target_choice_invalid'));
  const run = f.record(runId).run; assert.equal(run.targetRecovery!.revision, 1); assert.deepEqual(run.targetRecovery!.candidates, []);
  assert.equal(run.selectedTarget, undefined); assert.ok(f.internal.recoveryBlocks(f.record(runId)));
});
test('5.1 Assistant attempts host work early, including an explicit worker target', async t => {
  const f = fixture(t), runId = f.submit();
  for (const targetRef of [undefined, 'worker-target']) await assert.rejects(f.internal.execute(runId, id(), operation, [], undefined, targetRef), denied('target_recovery_pending'));
  assert.equal(f.submits.mock.callCount(), 0); assert.deepEqual(f.service.store.all('execution'), []);
});
test('5.1 Send with an explicit stale target returns the complete D6 actionable error', t => {
  const f = fixture(t), task = f.task();
  assert.throws(() => f.submit(task, { selectedTarget: f.old }), (error: any) => {
    assert.ok(denied('target_not_observed')(error)); assert.equal(error.status, 409); assert.match(error.message, /^请在 Rhino 中打开原文件后刷新/);
    assert.deepEqual(error.error.details, { sourceLayer: 'cloud', field: 'selectedTarget', dispatched: false, targetSource: 'explicit', targetReason: 'target_not_ready', currentTargets: f.internal.targetCandidates(actor, task.project.projectId, f.old).candidates, currentTargetsTruncated: false, discoveryComplete: true, observedAt: f.views.get(f.deviceId)!.targets.observedAt, actions: ['refresh_devices', 'select_target', 'send_without_target'] }); return true;
  });
});
test('5.1 Send without a target from the error preserves the semantic input and enters recovery', t => {
  const f = fixture(t), task = f.task(), frozen = structuredClone(task.intent);
  assert.throws(() => f.submit(task, { selectedTarget: f.old }), denied('target_not_observed'));
  const run = f.record(f.submit(task, { clientRequestId: id() })).run;
  assert.equal(run.frozenInput.intent, frozen.intent); assert.deepEqual(run.frozenInput.selectionRefs, frozen.selectionRefs);
  assert.equal(run.selectedTarget, undefined); assert.equal(run.targetRecovery!.status, 'awaiting_confirmation');
});
test('5.1 GH output unavailable has its own reason; GH deliveryMode still updates', t => {
  const f = fixture(t), gh = { ...document(f.deviceId, true), rhinoDocumentId: id() } as TargetAddress;
  f.views.set(f.deviceId, observation(f.deviceId, [gh, f.current]));
  const task = f.task(gh), before = f.service.getWorkingSet(actor, task.conversation.conversationId);
  assert.throws(() => f.submit(task, { selectedTarget: gh }), (e: any) => { assert.equal(e.error.details.targetReason, 'rhino_output_not_ready'); assert.match(e.message, /Grasshopper 的 Rhino 输出/); return true; });
  const run = f.record(f.submit(task, { intent: '使用 Grasshopper 生成参数化模型' })).run;
  assert.equal(run.targetRecovery!.reason, 'rhino_output_not_ready');
  const after = f.service.getWorkingSet(actor, task.conversation.conversationId);
  assert.equal(after.deliveryMode, 'gh_parametric'); assert.equal(after.revision, before.revision + 1); assert.deepEqual(after.entries, before.entries);
});

test('5.2 P1 seeded source oracle preserves validation errors and the program exception', t => {
  const f = fixture(t), rng = random(5102), task = f.task();
  // A controlled validator outcome isolates the catch boundary, including otherwise unconstructible router errors.
  const validate = t.mock.method(f.internal, 'validateTarget', () => {});
  for (let i = 0; i < 180; i++) {
    const source = ['explicit', 'inherited', 'none'][i % 3], kind = rng(3), program = !!rng(2);
    const target = kind === 2 ? { kind: 'router_local', deviceId: f.deviceId } : document(f.deviceId, kind === 1);
    const code = [undefined, 'target_not_observed', 'device_revoked', 'target_stale', 'storage_missing'][Math.floor(i / 3) % 5];
    const error = code ? new CloudError(code === 'device_revoked' ? 403 : 409, code, 'conflict', 'Original validation') : undefined;
    validate.mock.mockImplementation(() => { if (error) throw error; });
    const conversation = { ...f.snapshot(task.conversation.conversationId).conversation, selectedTarget: source === 'inherited' ? target : undefined };
    const intent = { ...task.intent, ...(source === 'explicit' ? { selectedTarget: target } : {}), ...(program ? { programArtifactRef: { artifactId: 'program', version: 1 } } : {}) };
    const downgraded = source === 'inherited' && kind !== 2 && code === 'target_not_observed' && !program;
    if (source === 'none' || !error || downgraded) {
      const result = f.internal.resolveAcceptanceTarget(actor, task.project.projectId, conversation, intent);
      assert.equal(!!result.recovery, downgraded, `seed 5102 case ${i}`);
      assert.deepEqual(result.selectedTarget, source === 'none' || downgraded ? undefined : target);
    } else assert.throws(() => f.internal.resolveAcceptanceTarget(actor, task.project.projectId, conversation, intent), (actual: any) => {
      const expected = source === 'inherited' && kind !== 2 && code === 'target_not_observed' && program ? 'target_required' : code;
      assert.equal(actual.error.code, expected);
      if (expected === code && !(source === 'explicit' && kind !== 2 && code === 'target_not_observed')) assert.equal(actual, error);
      return true;
    });
  }
});

test('5.3 P2 seeded real callback gates have no side effects, including YOLO and replay', async t => {
  let callbacks!: PiCallbacks;
  const pi = new RecoveryPi(async (_m, cb) => { callbacks = cb; }), f = fixture(t, true, pi), rng = random(5103);
  // Enable the generation callback, but fail loudly if a paid provider is reached.
  f.internal.hybrid = { canvasGenerationAvailable: true, close: async () => {}, submit: () => assert.fail('Paid provider reached') };
  const runId = f.submit(undefined, { approvalMode: 'yolo' }); await f.wait(runId);
  const before = f.snapshot(f.record(runId).run.conversationId).set;
  const calls = [
    () => callbacks.execute(id(), operation, []), () => callbacks.execute(id(), operation, [], undefined, 'explicit'),
    () => callbacks.runCode!(id(), { targetRef: 'explicit' } as any), () => callbacks.runCode!(id(), {} as any),
    () => f.internal.workerHostPort().execute(runId, id(), operation, [], 'worker'),
    () => callbacks.requestInput([{ questionId: 'q', kind: 'text', prompt: 'Design?', required: true }]),
    () => callbacks.generateModel!(id(), { prompt: 'A model' }),
    () => callbacks.workingSet!({ expectedRevision: before.revision, entries: [], routingMode: 'auto', reason: 'Change scope' }),
    () => callbacks.complete('Done', []),
  ];
  for (let i = 0; i < 64; i++) await assert.rejects(Promise.resolve().then(calls[i < calls.length ? i : rng(calls.length)]!), denied('target_recovery_pending'));
  const r = f.record(runId); assert.equal(r.completion, undefined); assert.equal(r.run.inputRequest, undefined);
  for (const bucket of ['execution', 'input_request', 'working_set_proposal', 'agent_model_generation']) assert.deepEqual(f.service.store.all(bucket), [], bucket);
  assert.deepEqual(f.snapshot(r.run.conversationId).set, before); assert.equal(f.submits.mock.callCount(), 0);
  const found = await callbacks.discover() as any, ref = found.targetReferences.find((v: any) => canonicalJson(v.target) === canonicalJson(f.current));
  assert.ok(ref); const refusals = f.record(runId).recoveryRefusals;
  await callbacks.discover(ref.targetRef);
  assert.equal(f.record(runId).recoveryRefusals, refusals); assert.equal(f.record(runId).run.selectedTarget, undefined);
  assert.deepEqual(f.snapshot(r.run.conversationId).conversation.selectedTarget, f.old);
  const result = executionResult(id()), callId = id();
  f.service.store.put('tool_call', runId + ':' + callId, result.snapshot.executionId);
  f.service.store.put('execution', result.snapshot.executionId, { toolDigest: digest({ call: operation, bindings: [] }), result });
  assert.deepEqual(await callbacks.execute(callId, operation, []), result); assert.equal(f.record(runId).recoveryRefusals, refusals);
  const codeId = id(), request = { lane: 'CSharpCode' as const, name: 'replay.cs', content: '// persisted source', inputBindings: [] };
  const codeArtifactRef = f.service.artifacts.createCode(r.projectId, runId, request.name, request.content);
  const code = { kind: 'code', lane: request.lane, codeArtifactRef }, prepared = { requestHash: digest(request), call: code, codeArtifactRef };
  f.service.store.put('tool_call', runId + ':' + codeId, result.snapshot.executionId);
  f.service.store.put('composed_code', runId + ':' + codeId, prepared);
  f.service.store.put('execution', result.snapshot.executionId, { toolDigest: digest({ call: code, bindings: [] }), result });
  assert.deepEqual(await callbacks.runCode!(codeId, request), { ...result, prepared });
  assert.equal(f.record(runId).recoveryRefusals, refusals); assert.equal(f.submits.mock.callCount(), 0);
  f.service.store.delete('tool_call', runId + ':' + codeId); f.service.store.delete('composed_code', runId + ':' + codeId);
  let paid = 0;
  const tools = hybridWorkerTools({ enabled: true, generation: 'fixture', submit: () => paid++ } as any, { id: 'worker', scope: { runId } } as any, r,
    call => f.internal.assertTargetAuthorized(f.record(runId), call));
  const output = await tools[0]!.execute(id(), { capability: 'shape.generate' } as any);
  assert.match(JSON.stringify(output), /target_recovery_pending/); assert.equal(paid, 0);
  f.service.store.delete('execution', result.snapshot.executionId);
  f.service.store.delete('tool_call', runId + ':' + callId);
  const baseline = { ...r, run: { ...r.run, targetRecovery: undefined } };
  assert.equal(f.internal.recoveryBlocks(baseline), false); assert.doesNotThrow(() => f.internal.assertTargetAuthorized(baseline));
  await f.history(runId);
});

test('5.4 P3 seeded sequential and concurrent duplicate acceptance precedes discovery', async t => {
  const f = fixture(t), rng = random(5104);
  for (let i = 0; i < 50; i++) {
    f.state(f.deviceId, 'online'); const task = f.task(), runId = f.submit(task);
    const expected = f.record(runId).run.targetRecovery;
    const receipts = await Promise.all(Array.from({ length: 2 + rng(5) }, async () => { f.state(f.deviceId, rng(2) ? 'offline' : 'online'); return f.submit(task); }));
    assert.ok(receipts.every(value => value === runId)); assert.deepEqual(f.record(runId).run.targetRecovery, expected);
    assert.equal(f.service.store.all<RunRecord>('run').filter(r => r.run.conversationId === task.conversation.conversationId).length, 1);
    assert.throws(() => f.submit(task, { intent: task.intent.intent + ' changed' }), denied('request_conflict'));
  }
});

test('5.5 P4 seeded acceptance leaves scope intact and preserves continuation ancestry', t => {
  const f = fixture(t), rng = random(5105);
  for (let i = 0; i < 50; i++) {
    const task = f.task(), cid = task.conversation.conversationId, gh = !!rng(2);
    const set = f.service.getWorkingSet(actor, cid);
    set.entries = [{ entryId: id(), target: f.old, role: 'edit', provenance: 'explicit', label: 'Original', outputTarget: f.current }];
    f.service.store.put('working_set', cid, set);
    const priorId = f.submit(task); const prior = f.record(priorId); prior.run.phase = 'terminal'; prior.run.outcome = 'succeeded'; f.service.store.put('run', priorId, prior);
    const request = { ...task.intent, clientRequestId: id(), previousRunId: priorId, intent: gh ? '使用 Grasshopper 生成参数化模型' : 'Continue the previous task.' };
    const before = f.snapshot(cid), runId = f.submit(task, request), run = f.record(runId).run, after = f.snapshot(cid);
    assert.deepEqual(after.conversation.selectedTarget, before.conversation.selectedTarget); assert.deepEqual(after.set.entries, before.set.entries);
    assert.equal(after.set.revision, before.set.revision + Number(gh)); assert.equal(after.set.deliveryMode, gh ? 'gh_parametric' : before.set.deliveryMode);
    assert.equal(run.continuationOfRunId, priorId); assert.equal(run.chainId, prior.run.chainId ?? priorId);
    // Repeat exactly the acceptance input on a rolled-back store with the original document ready.
    const rollback = new Error('counterfactual complete');
    assert.throws(() => f.service.store.transaction(() => {
      const terminal = f.record(runId); terminal.run.phase = 'terminal'; terminal.run.outcome = 'succeeded'; f.service.store.put('run', runId, terminal);
      f.views.set(f.deviceId, observation(f.deviceId, [f.old, f.current]));
      const valid = f.record(f.submit(task, { ...request, clientRequestId: id() })).run;
      assert.equal(valid.continuationOfRunId, run.continuationOfRunId); assert.equal(valid.chainId, run.chainId); assert.deepEqual(valid.lineage, run.lineage);
      throw rollback;
    }), error => error === rollback);
    f.views.set(f.deviceId, observation(f.deviceId, [f.current]));
  }
});

test('5.6 P5 seeded recovery interleavings: refresh, competing choices, vanished and GH documents', async t => {
  const f = fixture(t), rng = random(5106);
  for (let i = 0; i < 50; i++) {
    const gh = document(f.deviceId, true), second = document(f.deviceId), view = observation(f.deviceId, [f.current, second, gh]);
    view.targets.relationships = [{ hostInstanceId: (gh as any).hostInstanceId, ghDocumentId: (gh as any).documentId, rhinoDocumentId: (f.current as any).documentId }];
    f.views.set(f.deviceId, view);
    const runId = f.submit(), revisions = [0];
    const invalid = { ...f.current, documentId: id() } as TargetAddress;
    await assert.rejects(f.choose(runId, invalid), denied('target_choice_invalid')); assert.equal(f.record(runId).run.selectedTarget, undefined);
    const gate = deferred(); let reads = 0;
    f.discover.mock.mockImplementation(async () => { reads++; await gate.promise; return structuredClone(view); });
    const refresh = () => f.service.resolveTargetRecovery(actor, runId, { action: 'refresh', expectedRevision: 0 });
    const pending = [refresh(), refresh()];
    const mode = i % 5;
    if (mode === 0) {
      gate.resolve(); await Promise.all(pending); assert.equal(reads, 1); revisions.push(f.record(runId).run.targetRecovery!.revision);
      await assert.rejects(f.choose(runId, f.current, 0), denied('target_recovery_revision_conflict'));
      f.views.set(f.deviceId, observation(f.deviceId, []));
      await assert.rejects(f.choose(runId), denied('target_choice_invalid')); revisions.push(f.record(runId).run.targetRecovery!.revision);
      assert.equal(f.record(runId).run.selectedTarget, undefined); await f.history(runId);
    } else {
      if (mode === 1) await f.history(runId);
      else if (mode === 2) {
        const results = await Promise.allSettled([f.choose(runId, rng(2) ? f.current : gh), f.choose(runId, second)]);
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
      } else if (mode === 3) await f.choose(runId, gh);
      else { const r = f.record(runId); r.run.cancelSummary.requested = true; f.service.store.put('run', runId, r); }
      const before = f.record(runId).run.targetRecovery; gate.resolve(); await Promise.all(pending);
      assert.deepEqual(f.record(runId).run.targetRecovery, before, 'late refresh must be discarded');
      if (mode === 3) {
        const set = f.service.getWorkingSet(actor, f.record(runId).run.conversationId);
        const entry = set.entries.find(e => canonicalJson(e.target) === canonicalJson(gh))!;
        assert.equal(entry.role, 'edit'); assert.equal(entry.provenance, 'implicit'); assert.deepEqual(entry.outputTarget, f.current);
        assert.ok(set.entries.some(e => canonicalJson(e.target) === canonicalJson(f.current) && e.role === 'output'));
      }
    }
    const run = f.record(runId).run; revisions.push(run.targetRecovery!.revision);
    assert.ok(revisions.every((revision, j) => j === 0 || revision >= revisions[j - 1]!));
    if (run.targetRecovery!.status === 'rebound') {
      assert.equal(f.internal.recoveryBlocks(f.record(runId)), false);
      const set = f.service.getWorkingSet(actor, run.conversationId);
      await f.choose(runId, run.selectedTarget!, 0); assert.deepEqual(f.service.getWorkingSet(actor, run.conversationId), set);
      assert.equal(run.targetRecovery!.revision, 1);
    } else assert.equal(f.internal.recoveryBlocks(f.record(runId)), true);
  }
});

test('5.7 P6 seeded candidate boundary uses full validation, stable ordering and fresh successful reads', t => {
  const f = fixture(t), rng = random(5107), task = f.task();
  const online = [f.deviceId, f.device()], offline = f.device(), foreign = f.device('other');
  f.state(offline, 'offline');
  for (let trial = 0; trial < 60; trial++) {
    const expected: any[] = [], observations = new Map<string, any>(); let complete = true; let latest: string | undefined;
    for (const deviceId of [...online, offline, foreign]) {
      const count = rng(16), view = observation(deviceId, []), failed = online.includes(deviceId) && rng(5) === 0;
      view.targets.completeness = rng(4) ? 'complete' : 'partial';
      view.targets.observedAt = rng(4) ? new Date(1_700_000_000_000 + rng(100000)).toISOString() : null;
      for (let j = 0; j < count; j++) {
        const gh = !!rng(2), badOutput = gh && rng(3) === 0;
        const target = { ...document(deviceId, gh), ...(badOutput ? { rhinoDocumentId: id() } : {}) } as TargetAddress;
        const entry = { ...observation(deviceId, [target]).targets.targets[0]!, displayName: ['同名', 'A', 'B', ''][rng(4)]!, availability: rng(5) ? 'Ready' : 'Unknown' } as any;
        view.targets.targets.push(entry, structuredClone(entry));
        if (online.includes(deviceId) && !failed && entry.availability === 'Ready' && !badOutput) expected.push({ target, hostKind: gh ? 'Grasshopper' : 'Rhino', documentName: entry.displayName || undefined });
      }
      view.targets.targets.push({ ...observation(deviceId, [{ kind: 'router_local', deviceId }]).targets.targets[0]! });
      f.views.set(deviceId, view);
      if (online.includes(deviceId)) {
        observations.set(deviceId, failed ? undefined : view.targets);
        if (failed || view.targets.completeness !== 'complete') complete = false;
        if (!failed && view.targets.observedAt && (!latest || view.targets.observedAt > latest)) latest = view.targets.observedAt;
      }
    }
    expected.sort((a, b) => Number(a.target.deviceId !== f.deviceId) - Number(b.target.deviceId !== f.deviceId)
      || Number(a.hostKind !== 'Rhino') - Number(b.hostKind !== 'Rhino') || (a.documentName ?? '').localeCompare(b.documentName ?? '', 'zh-Hans')
      || (canonicalJson(a.target) < canonicalJson(b.target) ? -1 : 1));
    const result = f.internal.targetCandidates(actor, task.project.projectId, f.old, observations);
    assert.deepEqual(result.candidates.map((c: any) => c.target), expected.slice(0, 8).map(c => c.target), `seed 5107 case ${trial}`);
    assert.equal(result.candidatesTruncated, expected.length > 8); assert.equal(result.discoveryComplete, complete); assert.equal(result.observedAt, latest);
    assert.equal(new Set(result.candidates.map((c: any) => canonicalJson(c.target))).size, result.candidates.length);
    for (const c of result.candidates) assert.doesNotThrow(() => f.internal.validateTarget(actor, task.project.projectId, c.target));
    // Reverse observations: names tie frequently, so only the final address key preserves ordering.
    for (const view of f.views.values()) view.targets.targets.reverse();
    for (const value of observations.values()) value?.targets.reverse();
    assert.deepEqual(f.internal.targetCandidates(actor, task.project.projectId, f.old, observations), result);
  }
});

test('5.8 P7 seeded first-turn normal/error/refusal/stall paths always yield to target waiting', async t => {
  const rng = random(5108);
  for (let trial = 0; trial < 50; trial++) {
    await t.test(`seed 5108 case ${trial}`, async t => {
      const mode = trial % 10;
      const pi = new RecoveryPi(async (_m, cb, context, signal) => {
        assert.ok(context.targetRecovery);
        if (mode === 1) throw new Error('Provider failed');
        if (mode >= 2 && mode <= 6) {
          const blocked = [() => cb.execute(id(), operation, []), () => cb.requestInput([]), () => cb.generateModel!(id(), { prompt: 'Reference model' }),
            () => cb.workingSet!({ expectedRevision: 0, entries: [], routingMode: 'auto', reason: 'Scope' }), () => cb.complete('Done', [])][mode - 2]!;
          for (let j = 0; j < 3; j++) await assert.rejects(Promise.resolve().then(blocked), denied('target_recovery_pending'));
          assert.ok(signal.aborted); return;
        }
        if (mode === 7) cb.delta(id(), 'Still explaining history...', 0);
        if (mode === 8) for (let j = 0; j < 4; j++) await cb.discover();
        if (mode >= 7) await waitForAbort(signal);
      });
      const f = fixture(t, true, pi);
      f.internal.hybrid = { canvasGenerationAvailable: true, close: async () => {} };
      if (rng(2)) f.views.set(f.deviceId, observation(f.deviceId, []));
      const runId = f.submit();
      if (mode >= 7) {
        await eventually(() => pi.prompts.length === 1, 'Prompt did not start');
        // Tick the real 180-second timer, without waiting three minutes or changing production constants.
        // Invoke the installed timer callback; its actual delay is asserted before firing.
        const turn = f.internal.targetRecoveryTurns.get(runId); assert.ok(turn?.timer);
        assert.equal(turn.timer._idleTimeout, 180_000); turn.timer._onTimeout();
      }
      await f.wait(runId); const r = f.record(runId);
      assert.ok(r.run.targetRecovery!.explainedAt); assert.equal(r.run.outcome, null); assert.equal(r.lastModelFailure, undefined);
      assert.equal(pi.aborts, mode >= 2 ? 1 : 0); assert.equal(proofCount(f, runId, 'aimo.target-recovery'), 1);
      await f.service.cancel(actor, runId, id());
      await eventually(() => !f.internal.loops.has(runId), 'Cancellation did not finish');
    });
  }
});

test('5.8 P7 actual EmbeddedPi recovery injection survives a preflight over 4000 characters', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-stale-pi-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const pi = await textOnlyPi(directory), f = fixture(t, true, pi as any), task = f.task();
  const set = f.service.getWorkingSet(actor, task.conversation.conversationId);
  set.entries = Array.from({ length: 32 }, (_, i) => ({ entryId: 'long-' + i, target: document(f.deviceId), label: '历史文档'.repeat(40), role: 'read', provenance: 'explicit' }));
  assert.ok(canonicalJson(set).length > 4000); f.service.store.put('working_set', task.conversation.conversationId, set);
  let context: any;
  const open = pi.open.bind(pi);
  t.mock.method(pi, 'open', async options => {
    const session = await open(options), prompt = session.prompt.bind(session);
    session.prompt = async (text, value) => { context = value; return prompt(text, value); }; return session;
  });
  const runId = f.submit(task, { intent: 'Which definition did we change previously?' });
  await f.wait(runId);
  const entries = transcript(f, runId), notice = entries.find(e => e.type === 'custom_message' && e.customType === 'aimo.target-recovery');
  assert.ok(notice); assert.match(notice.content, /不得调用宿主执行/); assert.ok(notice.content.includes(canonicalJson(f.old)));
  assert.equal(proofCount(f, runId, 'aimo.target-recovery'), 1); assert.ok(f.record(runId).run.targetRecovery!.explainedAt);
  const preflight = entries.find(e => e.type === 'custom_message' && e.customType === 'aimo.preflight');
  assert.ok(preflight); assert.ok(preflight.content.length <= 4000); assert.ok(entries.indexOf(preflight) < entries.indexOf(notice));
  await f.internal.loops.get(runId).session.prompt('Explain the same recovery facts again.', context);
  assert.equal(proofCount(f, runId, 'aimo.target-recovery'), 1);
  await f.history(runId);
});

test('5.9 P8 seeded Cloud/store/projection/Web round trips and validator bounds', t => {
  const f = fixture(t), rng = random(5109);
  for (let i = 0; i < 60; i++) {
    const runId = f.submit(), record = f.record(runId), recovery = record.run.targetRecovery!;
    recovery.revision = rng(100); recovery.reason = ['device_offline', 'target_not_ready', 'rhino_output_not_ready'][rng(3)] as TargetRecovery['reason'];
    recovery.status = ['awaiting_confirmation', 'rebound', 'history_only'][i % 3] as TargetRecovery['status'];
    recovery.candidates = Array.from({ length: rng(9) }, () => ({ target: document(f.deviceId, !!rng(2)), hostKind: 'Rhino', documentName: '<名字> & "name"', filePath: 'D:\\设计\\模型.3dm' }));
    recovery.candidatesTruncated = !!rng(2); recovery.discoveryComplete = !!rng(2);
    if (rng(2)) recovery.explainedAt = now();
    if (recovery.status === 'rebound') { recovery.resolvedTarget = f.current; recovery.resolvedAt = now(); }
    assertContract('TargetRecovery', recovery);
    f.service.store.put('run', runId, JSON.parse(JSON.stringify(record)));
    const projected = JSON.parse(JSON.stringify(f.service.runView(actor, runId)));
    assert.deepEqual(webContract<any>('Run', projected).targetRecovery, recovery);
    const details = { sourceLayer: 'cloud', field: 'selectedTarget', dispatched: false, targetSource: 'explicit', targetReason: recovery.reason, currentTargets: recovery.candidates, currentTargetsTruncated: recovery.candidatesTruncated, discoveryComplete: recovery.discoveryComplete, observedAt: recovery.observedAt, actions: ['refresh_devices', 'select_target', 'send_without_target'] };
    const wire = JSON.parse(JSON.stringify(assertContract('ErrorDetails', details)));
    f.service.store.put('test_error_details', String(i), wire);
    assert.deepEqual(webContract('ErrorDetails', f.service.store.get('test_error_details', String(i))), wire);
    for (const invalid of [{ ...recovery, revision: -1 }, { ...recovery, candidates: Array(9).fill({ target: f.current, hostKind: 'Rhino' }) }]) assert.throws(() => assertContract('TargetRecovery', invalid));
    assert.throws(() => assertContract('TargetRecoveryRequest', { action: 'select', expectedRevision: 0 }));
    assert.throws(() => assertContract('TargetRecoveryRequest', { action: 'refresh', expectedRevision: -1 }));
    assert.throws(() => assertContract('ErrorDetails', { ...wire, actions: ['refresh_devices', 'select_target', 'send_without_target', 'refresh_devices'] }));
    assert.throws(() => assertContract('ErrorDetails', { ...wire, actions: ['execute'] }));
    delete projected.targetRecovery; assert.doesNotThrow(() => webContract('Run', projected));
  }
});

test('5.9a P9 seeded restart boundaries resume once or terminate history-only', async t => {
  const rng = random(5110);
  // Real durable stores are reopened at each boundary; fake Pi persists its consumption receipt.
  for (let trial = 0; trial < 12; trial++) await t.test(`seed 5110 boundary ${trial}`, async t => {
    const first = new RecoveryPi(async () => {}), f = fixture(t, true, first), runId = f.submit(); await f.wait(runId);
    const historyOnly = trial % 4 === 0, beforeSend = trial % 4 === 1, consumed = trial % 4 === 2;
    let sendsBefore = 0;
    if (historyOnly || beforeSend) {
      // Commit succeeds but the process loses its waiter before wake/response delivery.
      const waiter = f.internal.targetRecoveryWaiters.get(runId);
      t.mock.method(waiter, 'resolve', () => { throw new Error('Crash after commit, before wake'); });
      await assert.rejects(historyOnly ? f.history(runId) : f.choose(runId), /Crash after commit/);
      assert.equal(f.record(runId).run.targetRecovery!.status, historyOnly ? 'history_only' : 'rebound');
    } else if (consumed) {
      // Model send persisted its receipt but completion has not happened when the process stops.
      const session = f.internal.loops.get(runId).session;
      t.mock.method(session, 'resolveTargetRecovery', async (id: string, text: string) => {
        const c = f.service.store.require<ConversationRecord>('conversation', f.record(id).run.conversationId);
        const manager = openManager({ transcriptPath: c.transcriptPath, workingDirectory: f.directory } as PiOpenOptions);
        manager.appendCustomMessageEntry('aimo.target-recovery-resolved', text, false, { runId: id });
        sendsBefore++; throw new Error('Crash after durable send');
      });
      await f.choose(runId);
      await eventually(() => !f.internal.loops.has(runId), 'Crashed loop did not settle');
      assert.equal(proofCount(f, runId), 1);
      // A process crash leaves the last durable phase running, not a caught-error terminal state.
      const r = f.record(runId); r.run.phase = 'running'; r.run.outcome = null; delete r.run.error; f.service.store.put('run', runId, r);
    }
    await f.service.close(); assert.equal(f.internal.targetRecoveryWaiters.size, 0);
    const second = new RecoveryPi(async (_m, cb, context) => { if (context.targetRecovery?.status === 'rebound') await cb.complete('History answered.', []); });
    const reopened = serviceAt(f.directory, second);
    t.after(async () => { await reopened.close(); });
    const internal = reopened as any;
    t.mock.method(reopened.devices, 'observed', (deviceId: string) => structuredClone(f.views.get(deviceId)!));
    t.mock.method(reopened.devices, 'discover', async (deviceId: string) => structuredClone(f.views.get(deviceId)!));
    const device = reopened.store.require<DeviceRecord>('device', f.deviceId); device.device.connectionState = 'online'; reopened.store.put('device', f.deviceId, device);
    const read = () => reopened.store.require<RunRecord>('run', runId);
    if (historyOnly) {
      // A graceful stop already settles the committed choice; rewind to a crash before finally to test restart.
      assert.equal(read().run.phase, 'terminal'); assert.equal(read().run.outcome, 'blocked');
      const r = read(); r.run.phase = 'interrupted'; r.run.outcome = null; delete r.run.blockers; reopened.store.put('run', runId, r);
    }
    assert.equal(read().run.phase, 'interrupted');
    const action = historyOnly ? { action: 'history_only' as const, expectedRevision: 0 } : { action: 'select' as const, expectedRevision: read().run.targetRecovery!.revision, target: f.current };
    if (rng(2)) {
      reopened.resume(actor, runId, { resumeRequestId: id(), expectedRunRevision: read().run.revision });
      await eventually(() => internal.loops.has(runId) || read().run.phase === 'terminal', 'Resume did not start');
    }
    await Promise.all([reopened.resolveTargetRecovery(actor, runId, action), reopened.resolveTargetRecovery(actor, runId, action)]);
    await eventually(() => read().run.phase === 'terminal', 'Restart did not settle');
    if (historyOnly) { assert.equal(read().run.outcome, 'blocked'); assert.equal(read().run.error, undefined); }
    // Recovery proves delivery of the continuation, not completion of subsequent host work.
    const c = reopened.store.require<ConversationRecord>('conversation', read().run.conversationId);
    const entries = readFileSync(c.transcriptPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(entries.filter(e => e.type === 'custom_message' && e.customType === 'aimo.target-recovery-resolved' && e.details?.runId === runId).length, historyOnly ? 0 : 1);
    assert.equal(first.sends + sendsBefore + second.sends, historyOnly ? 0 : 1); assert.ok(second.maxActive <= 1);
    if (!consumed) assert.equal(second.prompts.length, 0, 'explainedAt suppresses another explanation');
    await reopened.close();
  });
});

test('5.9b P10 seeded rollback leaves no partial binding and never wakes a waiter', async t => {
  const f = fixture(t), rng = random(5111);
  for (let i = 0; i < 50; i++) {
    const runId = f.submit(), cid = f.record(runId).run.conversationId, before = f.snapshot(cid); let wakes = 0;
    f.internal.targetRecoveryWaiters.set(runId, { resolve: () => wakes++, reject: () => {} });
    const bucket = ['conversation', 'working_set', 'run'][rng(3)]!, put = f.service.store.put.bind(f.service.store);
    const failure = t.mock.method(f.service.store, 'put', (b: string, key: string, value: unknown) => {
      put(b, key, value); if (b === bucket) throw new Error('Injected transaction failure after ' + bucket);
    });
    await assert.rejects(f.choose(runId), /Injected transaction failure/); failure.mock.restore();
    assert.deepEqual(f.snapshot(cid), before); assert.equal(wakes, 0);
    const alternative = document(f.deviceId); f.views.set(f.deviceId, observation(f.deviceId, [f.current, alternative]));
    await f.service.resolveTargetRecovery(actor, runId, { action: 'refresh', expectedRevision: 0 });
    const results = await Promise.allSettled([f.choose(runId), f.choose(runId, alternative)]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1); assert.equal(wakes, 1);
    const selected = f.record(runId).run.selectedTarget;
    assert.deepEqual(f.snapshot(cid).conversation.selectedTarget, selected);
    assert.ok(f.snapshot(cid).set.entries.some(e => canonicalJson(e.target) === canonicalJson(selected) && e.provenance === 'implicit'));
    f.internal.targetRecoveryWaiters.delete(runId);
  }
});

test('5.9b P10 seeded refresh reauthorizes after discovery without leaking paths or candidates', async t => {
  const f = fixture(t), rng = random(5112);
  for (let i = 0; i < 50; i++) {
    const task = f.task(), runId = f.submit(task), gate = deferred();
    f.discover.mock.mockImplementation(async () => { await gate.promise; return observation(f.deviceId, [f.current]); });
    const pending = f.service.resolveTargetRecovery(actor, runId, { action: 'refresh', expectedRevision: 0 });
    const principal = f.service.auth.principal.bind(f.service.auth);
    const revoked = t.mock.method(f.service.auth, 'principal', (principalId: string) => {
      const p = principal(principalId); return principalId === actor.principalId ? { ...p, projectIds: p.projectIds.filter(id => id !== task.project.projectId) } : p;
    });
    if (rng(2)) f.views.get(f.deviceId)!.targets.targets[0]!.filePath = 'D:\\private\\secret.3dm';
    gate.resolve();
    await assert.rejects(pending, (e: any) => { assert.ok(e instanceof CloudError); assert.equal(e.status, 403); assert.equal(e.error.details, undefined); assert.doesNotMatch(JSON.stringify(e.error), /secret|previousTarget|candidates|runId/); return true; });
    revoked.mock.restore(); assert.equal(f.record(runId).run.targetRecovery!.revision, 0); assert.equal(f.record(runId).run.selectedTarget, undefined);
  }
});

test('5.2 P1 seeded actual validator outcomes agree with the source oracle', t => {
  const f = fixture(t), task = f.task(), rng = random(5212);
  for (let i = 0; i < 90; i++) {
    const gh = !!rng(2), selector = document(f.deviceId, gh), mode = i % 5;
    f.state(f.deviceId, mode === 2 ? 'revoked' : 'online');
    let target: TargetAddress = selector;
    f.views.set(f.deviceId, observation(f.deviceId, mode === 1 ? [] : [selector]));
    if (mode >= 3) {
      const { kind: _kind, deviceId: _deviceId, ...metadata } = selector as any;
      target = { kind: 'host_handle', deviceId: f.deviceId, opaqueHandle: 'recorded-' + i, metadata: { ...metadata, targetGeneration: 1 } };
      if (mode === 3) {
        const executionId = id(), result = executionResult(executionId); result.report!.target = target;
        f.service.store.put('execution', executionId, { submit: { projectId: task.project.projectId, target: selector }, snapshot: result.snapshot, result });
        f.views.set(f.deviceId, observation(f.deviceId, [{ ...selector, targetGeneration: 2 } as TargetAddress]));
      }
    }
    let original: CloudError | undefined;
    try { f.internal.validateTarget(actor, task.project.projectId, target); } catch (e) { assert.ok(e instanceof CloudError); original = e; }
    assert.equal(original?.error.code, [undefined, 'target_not_observed', 'device_revoked', 'target_stale', 'target_handle_untrusted'][mode]);
    const source = ['explicit', 'inherited', 'none'][rng(3)], program = !!rng(2);
    const conversation = { ...f.snapshot(task.conversation.conversationId).conversation, selectedTarget: source === 'inherited' ? target : undefined };
    const intent = { ...task.intent, ...(source === 'explicit' ? { selectedTarget: target } : {}), ...(program ? { programArtifactRef: { artifactId: 'program', version: 1 } } : {}) };
    const recover = source === 'inherited' && original?.error.code === 'target_not_observed' && !program;
    if (!original || source === 'none' || recover) {
      const result = f.internal.resolveAcceptanceTarget(actor, task.project.projectId, conversation, intent);
      assert.equal(!!result.recovery, recover); assert.deepEqual(result.selectedTarget, source === 'none' || recover ? undefined : target);
    } else assert.throws(() => f.internal.resolveAcceptanceTarget(actor, task.project.projectId, conversation, intent), denied(source === 'inherited' && mode === 1 && program ? 'target_required' : original.error.code));
  }
});

test('5.6 P5 selection before prompt end is honored; cancellation rejects waiters without revival', async t => {
  const rng = random(5216);
  for (let i = 0; i < 10; i++) await t.test(`seed 5216 case ${i}`, async t => {
    const gate = deferred(), pi = new RecoveryPi(async () => gate.promise), f = fixture(t, true, pi), runId = f.submit();
    await eventually(() => pi.prompts.length === 1, 'Prompt not started');
    if (rng(2)) {
      await f.choose(runId); assert.equal(pi.sends, 0); gate.resolve();
      await eventually(() => f.record(runId).run.phase === 'terminal', 'Early selection lost');
      assert.equal(pi.sends, 1); assert.equal(proofCount(f, runId), 1);
    } else {
      gate.resolve(); await f.wait(runId);
      const waiter = f.internal.targetRecoveryWaiters.get(runId), reject = t.mock.method(waiter, 'reject');
      await f.service.cancel(actor, runId, id());
      await eventually(() => !f.internal.loops.has(runId), 'Cancelled loop still alive');
      assert.equal(reject.mock.callCount(), 1); assert.ok(denied('input_cancelled')(reject.mock.calls[0]!.arguments[0]));
      await assert.rejects(f.choose(runId), denied('target_recovery_not_pending'));
      assert.equal(f.internal.targetRecoveryWaiters.size, 0); assert.equal(pi.sends, 0);
    }
  });
});

test('5.6 P5 seeded failed refresh excludes cached targets and advances only the recovery revision', async t => {
  const f = fixture(t), rng = random(5316);
  for (let i = 0; i < 50; i++) {
    const runId = f.submit(), before = f.snapshot(f.record(runId).run.conversationId);
    const fail = !!rng(2);
    f.discover.mock.mockImplementation(async () => { if (fail) throw new Error('Device discovery timeout'); return observation(f.deviceId, [f.current]); });
    const result = await f.service.resolveTargetRecovery(actor, runId, { action: 'refresh', expectedRevision: 0 });
    assert.equal(result.targetRecovery!.revision, 1); assert.equal(result.targetRecovery!.discoveryComplete, !fail);
    assert.equal(result.targetRecovery!.candidates.length, fail ? 0 : 1);
    if (fail) assert.equal(result.targetRecovery!.observedAt, undefined);
    assert.equal(result.selectedTarget, undefined); assert.equal(f.internal.recoveryBlocks(f.record(runId)), true);
    const after = f.snapshot(result.conversationId); assert.deepEqual(after.conversation, before.conversation); assert.deepEqual(after.set, before.set);
  }
});

test('5.8 P7 unpersisted explanation is rerun after restart, persisted explanation is skipped', async t => {
  const rng = random(5318);
  for (let i = 0; i < 8; i++) await t.test(`seed 5318 case ${i}`, async t => {
    const f = fixture(t, true, new RecoveryPi(async () => {})), runId = f.submit(); await f.wait(runId);
    const explained = !!rng(2); await f.service.close();
    const pi = new RecoveryPi(async () => {}), service = serviceAt(f.directory, pi);
    t.after(async () => service.close());
    if (!explained) { const r = service.store.require<RunRecord>('run', runId); delete r.run.targetRecovery!.explainedAt; service.store.put('run', runId, r); }
    const record = () => service.store.require<RunRecord>('run', runId);
    service.resume(actor, runId, { resumeRequestId: id(), expectedRunRevision: record().run.revision });
    await eventually(() => (service as any).targetRecoveryWaiters.has(runId), 'Restart did not wait');
    assert.equal(pi.prompts.length, explained ? 0 : 1); assert.ok(record().run.targetRecovery!.explainedAt);
    await service.cancel(actor, runId, id()); await service.close();
  });
});

test('5.6 P5 history-only ends blocked without completion_unverified or a preexisting blocker', async t => {
  const f = fixture(t, true, new RecoveryPi(async () => {})), runId = f.submit(); await f.wait(runId);
  assert.equal(f.record(runId).run.blockers, undefined);
  const loop = f.internal.loops.get(runId).promise;
  await f.history(runId); await loop;
  assert.equal(f.record(runId).run.outcome, 'blocked'); assert.equal(f.record(runId).run.error, undefined);
  assert.equal(f.submits.mock.callCount(), 0);
  assertContract('Run', f.service.runView(actor, runId));
});

// aimo-document-lineage 5.1/5.2: the reopened original path is offered first with facts, and never bound automatically.
test('document-lineage 5.1 the same path ranks first with its facts; other documents stay plain', async t => {
  const f = fixture(t), path = 'D:\\proj\\tower.3dm', other = document(f.deviceId);
  const task = newTask(f.service), projectId = task.project.projectId;
  const lineage = await import('../src/design-workflows/document-lineage.js');
  const discovered = (target: TargetAddress, filePath: string, extra: Record<string, unknown>) => ({ target, availability: 'Ready', displayName: filePath.split('\\').pop()!, observation: { state: 'available', observedAt: now() }, filePath, ...extra });
  const { digestId } = await import('../src/design-workflows/intent-links.js');
  const resourceId = digestId('file:', projectId, 'device', f.deviceId, path);
  const identity = lineage.documentIdentity(f.old)!;
  f.service.store.put('design_resource', resourceId, { resourceId, projectId, kind: 'file', title: 'tower.3dm', revision: 0, location: { deviceId: f.deviceId, path }, liveDocument: identity, createdAt: now(), updatedAt: now() });
  const store = (targets: unknown[]) => lineage.observeDocumentDiscovery(f.service.store, f.deviceId, { ...observation(f.deviceId, []), targets: { deviceId: f.deviceId, observedAt: now(), completeness: 'complete', targets } } as DiscoveryResult);
  store([discovered(f.old, path, { modified: true, fileInfo: { size: 10, mtime: '2026-09-30T11:20:00.000Z' } })]);
  store([discovered(f.current, path, { modified: false, fileInfo: { size: 12, mtime: '2026-10-05T03:12:00.000Z' } }), discovered(other, 'D:\\proj\\other.3dm', {})]);
  f.views.set(f.deviceId, f.service.store.require<DiscoveryResult>('discovery', f.deviceId));
  const c = f.service.store.require<ConversationRecord>('conversation', task.conversation.conversationId);
  c.selectedTarget = f.old; f.service.store.put('conversation', c.summary.conversationId, c);
  const runId = f.submit(task), recovery = f.record(runId).run.targetRecovery!;
  assert.deepEqual(recovery.candidates.map(value => [value.target, value.match]), [[f.current, 'same_path'], [other, 'other']]);
  assert.deepEqual((({ resourceId, fileInfo, lastRecorded, lastSessionModified }) => ({ resourceId, fileInfo, lastRecorded, lastSessionModified }))(recovery.candidates[0]!),
    { resourceId, fileInfo: { size: 12, mtime: '2026-10-05T03:12:00.000Z' }, lastRecorded: { mtime: '2026-10-05T03:12:00.000Z', size: 12, source: 'external' }, lastSessionModified: true });
  for (const key of ['resourceId', 'fileInfo', 'lastRecorded', 'lastSessionModified']) assert.equal(key in recovery.candidates[1]!, false, key);
  // A closed tracked document is still named from its lineage, not as an address.
  assert.deepEqual((({ resourceId, documentName, filePath, labelSource }) => ({ resourceId, documentName, filePath, labelSource }))(recovery.previous), { resourceId, documentName: 'tower.3dm', filePath: path, labelSource: 'design_resource' });
  // 5.2: offering the same path binds nothing; the run waits for the user's choice.
  assert.equal(f.record(runId).run.selectedTarget, undefined); assert.equal(recovery.status, 'awaiting_confirmation');
  assert.equal(f.submits.mock.callCount(), 0);
  assert.equal(f.service.store.all('execution').length, 0);
});
