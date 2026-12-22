// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiMoSessionService, type ServiceOptions } from '../src/sessions.js';
import type { PiCallbacks, PiFactory, PiSession } from '../src/pi.js';
import type { RunRecord } from '../src/records.js';
import type { HostDeliveryDecision, HostDeliveryInput } from '../src/decisions/host-delivery.js';
import { credentialHash } from '../src/auth.js';
import { id, now } from '../src/store.js';

const response = (option = 'requires_host_write', confidence = .7) => ({ text: JSON.stringify({ option, confidence }) });
async function setup(t: TestContext, options: Partial<ServiceOptions> = {}, intent = 'Move the roof upward') {
  const directory = mkdtempSync(join(tmpdir(), 'host-delivery-'));
  let entered!: (cb: PiCallbacks) => void;
  const opened = new Promise<PiCallbacks>(resolve => { entered = resolve; });
  let finish!: () => void; const hold = new Promise<void>(resolve => { finish = resolve; });
  const pi: PiFactory = { history: () => [], open: async opts => {
    writeFileSync(opts.transcriptPath, JSON.stringify({ type: 'session', version: 3, id: id() }) + '\n');
    return { prompt: async () => { entered(opts.callbacks); await hold; }, continue: async () => {}, abort: async () => { finish(); }, dispose() {} } as PiSession;
  } };
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost', taskProgress: true, piFactory: pi, experience: false,
    accounts: [{ principalId: 'u', accountName: 'u', displayName: 'u', credentialHash: credentialHash('test') }], ...options });
  t.after(async () => { finish(); await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const actor = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
  const project = service.createProject(actor, 'gate'), conversation = service.createConversation(actor, project.projectId, { title: 'gate' });
  const request = { clientRequestId: id(), intent, boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] };
  // Persist the same implicit scope selecting a target supplies, without any host file content.
  const target = { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id() };
  service.store.put('working_set', conversation.conversationId, { conversationId: conversation.conversationId, revision: 1, routingMode: 'auto', entries: [{ entryId: id(), role: 'edit', provenance: 'implicit', label: 'Roof', target }], updatedAt: now() });
  const receipt = service.submit(actor, conversation.conversationId, request);
  const trace = () => service.store.get<HostDeliveryDecision & { applied: boolean }>('decision_gate_call', receipt.runId + ':host_delivery:acceptance');
  return { service, actor, receipt, opened, trace, conversation, request, finish };
}
async function refused(cb: PiCallbacks) {
  await assert.rejects(cb.complete('Done', []), (error: any) => error.completionReport?.unmet.some((item: any) => item.code === 'host_delivery_required'));
}

test('implicit edit binding plus confident gate refuses zero writes; recorded once across reopens', { timeout: 10000 }, async t => {
  let calls = 0; let input!: HostDeliveryInput;
  const f = await setup(t, { hostDeliveryGate: async value => { calls++; input = value; return response(); } });
  const cb = await f.opened;
  await refused(cb);
  assert.equal(input.workingSet.entries[0]?.provenance, 'implicit'); assert.equal(input.intent, 'Move the roof upward');
  assert.equal(f.trace()?.option, 'requires_host_write'); assert.equal(f.trace()?.applied, true);
  await (f.service as any).acceptHostDelivery(f.service.store.require('run', f.receipt.runId));
  assert.equal(calls, 1);
});

test('fallback and disabled gates preserve zero-write text completion and trace', { timeout: 10000 }, async t => {
  for (const mode of ['uncertain', 'error', 'low', 'disabled'] as const) {
    let calls = 0;
    const f = await setup(t, { hostDeliveryEnabled: mode !== 'disabled', hostDeliveryGate: async () => { calls++; if (mode === 'error') throw Error('down'); return response(mode === 'uncertain' ? mode : 'requires_host_write', mode === 'low' ? .69 : 1); } });
    await (await f.opened).complete('Text response', []);
    assert.ok(f.trace()); assert.equal(f.trace()?.option, 'uncertain');
    assert.equal(calls, mode === 'disabled' ? 0 : 1);
    assert.ok(f.service.store.require<RunRecord>('run', f.receipt.runId).completion);
  }
});

test('parent and delivery gates start concurrently, cancellation is not overwritten or applied', { timeout: 10000 }, async t => {
  let parentEntered!: () => void, hostEntered!: () => void, release!: () => void;
  const parent = new Promise<void>(resolve => { parentEntered = resolve; });
  const host = new Promise<void>(resolve => { hostEntered = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  const f = await setup(t, { parentTierGate: async () => { parentEntered(); await pending; return { text: '{"tier":"strong","confidence":1}' }; }, hostDeliveryGate: async () => { hostEntered(); await pending; return response(); } });
  try { await Promise.race([Promise.all([parent, host]), new Promise((_, reject) => setTimeout(() => reject(Error('gates did not start in parallel')), 1000))]); }
  finally { f.service.cancel(f.actor, f.receipt.runId, id()); release(); }
  for (let i = 0; !f.trace() && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(f.trace());
  assert.equal(f.service.store.require<RunRecord>('run', f.receipt.runId).run.cancelSummary.requested, true);
  assert.equal(f.trace()?.applied, false);
});

test('seeded E7 collector PBT: no gate outcome can remove inferred, explicit or plan obligations', { timeout: 10000 }, async t => {
  const f = await setup(t, { hostDeliveryGate: async () => response('uncertain') });
  await f.opened;
  const record = f.service.store.require<RunRecord>('run', f.receipt.runId);
  const originalSet = f.service.store.require<any>('working_set', f.conversation.conversationId);
  let seed = 9127;
  for (let i = 0; i < 64; i++) {
    seed = seed * 16807 % 2147483647;
    for (let mask = 0; mask < 8; mask++) {
      const a = !!(mask & 1), b = !!(mask & 2), c = !!(mask & 4);
      record.run.frozenInput.intent = a ? '新建Rhino文件' : 'Inspect';
      f.service.store.put('run', record.run.runId, record);
      f.service.store.put('working_set', f.conversation.conversationId, { ...originalSet, entries: originalSet.entries.map((entry: any) => ({ ...entry, provenance: b ? 'explicit' : 'implicit' })) });
      const original = f.service.progress.declaresHostDelivery;
      f.service.progress.declaresHostDelivery = () => c;
      const option = ['requires_host_write', 'no_host_write', 'uncertain'][seed % 3];
      const confidence = (seed % 101) / 100;
      f.service.store.put('decision_gate_call', record.run.runId + ':host_delivery:acceptance', { ...f.trace(), option, confidence, fallback: false, applied: true });
      try { assert.equal((f.service as any).requiresHostDelivery(record), a || b || c || (option === 'requires_host_write' && confidence >= .7)); }
      finally { f.service.progress.declaresHostDelivery = original; }
    }
  }
});

test('production 8000 ms gate timeout adds no obligation and records trace', { timeout: 12000 }, async t => {
  let signal!: AbortSignal;
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  const f = await setup(t, { hostDeliveryGate: async (_input, value) => { signal = value; return new Promise(() => {}); } });
  const cb = await f.opened;
  assert.equal(f.trace()?.reason, 'fallback:timeout'); assert.equal(signal.aborted, true);
  assert.ok(f.trace()!.latencyMs >= 7900 && f.trace()!.latencyMs < 10000);
  await cb.complete('Text delivered', []);
  assert.ok(f.service.store.require<RunRecord>('run', f.receipt.runId).completion);
});

test('confident delivery decision rejects query-only and unrelated writes', async t => {
  const f = await setup(t, { hostDeliveryGate: async () => response() });
  const cb = await f.opened;
  for (const mode of ['query', 'foreign']) {
    const executionId = id();
    f.service.store.put('execution', executionId, { submit: { executionId, runId: mode === 'query' ? f.receipt.runId : id(), target: { kind: 'host_selector', deviceId: id(), hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument' }, operationOrCode: { kind: 'operation', name: 'query_objects' } }, snapshot: { outcome: 'succeeded', resultCompleteness: 'complete', artifactRefs: [] }, result: { report: { success: true } }, readOnlySteps: mode === 'query' ? [0] : [], mutatesRhino: mode === 'foreign' });
    await refused(cb);
  }
});

test('acceptance classifies the authorized request chain and preserves an ancestor obligation', async t => {
  const inputs: HostDeliveryInput[] = [];
  const f = await setup(t, { hostDeliveryGate: async value => { inputs.push(value); return response(inputs.length === 1 ? 'requires_host_write' : 'no_host_write'); } });
  await f.opened;
  const first = f.service.store.require<RunRecord>('run', f.receipt.runId);
  const second: RunRecord = structuredClone(first);
  second.run.runId = id(); second.run.continuationOfRunId = first.run.runId;
  second.run.chainId = first.run.chainId; second.run.frozenInput.intent = 'Continue the previous edit';
  f.service.store.put('run', second.run.runId, second);
  await (f.service as any).acceptHostDelivery(second);
  assert.equal(inputs.length, 2);
  assert.equal(inputs[1]?.intent, 'Move the roof upward\nContinue the previous edit');
  assert.equal((f.service as any).requiresHostDelivery(second), true);
  // Even an explicit pointer cannot import a decision from another principal's chain.
  first.principalId = 'other'; f.service.store.put('run', first.run.runId, first);
  assert.equal((f.service as any).requiresHostDelivery(second), false);
});
