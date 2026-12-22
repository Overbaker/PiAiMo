// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { context, fixture, actor } from './host-l0-fixture.js';
import { HostExecutionService } from '../src/host/execution-service.js';
import { HostArtifactService } from '../src/host/artifact-service.js';
import { SessionScopeService } from '../src/host/scope-service.js';
import { createHostServices } from '../src/host/host-services.js';
import { createLedgerExecution } from '../src/host/ledger-execution.js';
import { Artifacts } from '../src/artifacts.js';
import { success } from '../src/host/conversation-gate.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';
import { resolved, write } from './host-l0-fixture.js';
import type { HostApi } from '@aimo/host-api';
import type { ConversationWorkingSet } from '@aimo/contracts';
import type { ExecutionRecord } from '../src/records.js';

const value = <T>(result: import('@aimo/host-api').HostResult<T>): T => { assert.equal(result.ok, true); if (!result.ok) throw new Error(result.error.message); return result.value; };

test('execution service delegates status, wait any/all, reconcile, cancel and authorized progress to existing exports', async () => {
  const f = await fixture();
  try {
    await f.admit('first'); await f.admit('second');
    const [first, second] = f.ledger.links().map(link => link.executionId);
    const controls: string[] = [];
    const reads: string[] = [];
    const waits: string[] = [];
    const settle = (id: string) => {
      const record = f.store.get<ExecutionRecord>('execution', id)!;
      record.snapshot.dispatchState = 'terminal'; record.snapshot.outcome = 'succeeded'; record.snapshot.revision = 1;
      record.result = { snapshot: record.snapshot, report: null, sourceEvidence: 'host_return' } as never;
      f.store.put('execution', id, record); return record.result!;
    };
    const service = new HostExecutionService(f.store, f.ledger, f.authority, {
      getExecutionResult(_actor, id) { reads.push(id); const record = f.store.get<ExecutionRecord>('execution', id)!; return record.result ?? { snapshot: record.snapshot, report: null, sourceEvidence: 'unresolved' }; },
    }, {
      async wait(id, signal) { waits.push(id); if (id === first) return settle(id);
        return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('cancelled wait')), { once: true })); },
      async reconcile(id) { return settle(id); }, control(record) { controls.push(record.submit.executionId); },
    }, () => actor, Date.now, async () => true);
    assert.equal(value(await service.status(context, [first!, second!]))[first!]!.stage, 'admitted');
    const any = value(await service.wait(context, [first!, second!], 'any'));
    assert.deepEqual(Object.keys(any.receipts), [first]); assert.deepEqual(any.pendingExecutionIds, [second]);
    assert.equal(waits.length, 2);
    const cancelled = value(await service.cancel(context, [first!, second!]));
    assert.equal(cancelled[first!]!.cancelState, 'already_settled'); assert.equal(cancelled[second!]!.cancelState, 'requested');
    assert.deepEqual(controls, [second]);
    assert.equal(Object.keys(value(await service.reconcile(context, [second!]))).length, 1);
    assert.equal(value(await service.wait(context, [first!, second!], 'all')).pendingExecutionIds.length, 0);
    const observed: string[] = [];
    const close = value(await service.subscribe(context, [first!], id => observed.push(id))); close();
    assert.deepEqual(observed, [first]);
    assert.equal(value(await service.byIdentity(context, f.ledger.links()[0]!.identityKey))!.executionId, first);
    assert.deepEqual(value(await service.pendingLinks(context)), []);
    assert.equal(value(await service.markLinked(context, first!)).pairId, 'pair');
    f.ledger.enqueueNotification(first!, 1, { receiptId: `receipt:${first}:1` });
    value(await service.acknowledgeReceipt(context, first!, 1));
    const calls = reads.length;
    assert.equal((await service.status({ ...context, tenant: 'foreign' }, [first!])).ok, false);
    assert.equal(reads.length, calls);
    assert.equal((await service.cancel(context, [second!, 'foreign-id'])).ok, false);
    assert.deepEqual(controls, [second]);
  } finally { await f.close(); }
});

test('artifact service delegates immutable binary/text storage and authorized reads without crossing projects', async () => {
  const f = await fixture();
  try {
    const artifacts = new Artifacts(f.store, f.auth, 'http://fixture.invalid', () => {});
    const service = new HostArtifactService(artifacts, f.authority, () => actor, f.store, () => undefined);
    const ref = value(await service.store(context, { name: 'text.txt', mimeType: 'text/plain', bytes: Buffer.from('one\ntwo\nthree') }));
    const read = value(await service.read(context, { path: `/aimo/artifacts/${ref.artifactId}/1/text.txt`, reader: 'parent', callId: 'read', offset: 2, limit: 1 }));
    assert.deepEqual(read.content, [{ type: 'text', text: 'two' }]);
    const image = value(await service.store(context, { name: 'image.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }));
    assert.equal(value(await service.read(context, { path: `/aimo/artifacts/${image.artifactId}/1/image.png`, reader: 'parent', callId: 'parent-read' })).content[0]!.type, 'image');
    assert.equal(f.store.all('host_artifact_parent_read').length, 1);
    value(await service.read(context, { path: `/aimo/artifacts/${image.artifactId}/1/image.png`, reader: 'codemode', callId: 'inner' }));
    assert.equal(f.store.all('host_artifact_parent_read').length, 1);
    assert.equal((await service.read(context, { path: `/aimo/artifacts/${ref.artifactId}/1/../text.txt`, reader: 'parent', callId: 'bad' })).ok, false);
    assert.equal((await service.authorize({ ...context, tenant: 'foreign' }, ref)).ok, false);
    const count = artifacts.list('project').length;
    assert.equal((await service.store({ ...context, principalId: 'revoked' }, { name: 'bad', mimeType: 'text/plain', bytes: Buffer.from('x') })).ok, false);
    assert.equal(artifacts.list('project').length, count);
  } finally { await f.close(); }
});

test('scope service delegates working set reads, reductions, proposals and revision-bound acceptance', async () => {
  const f = await fixture();
  try {
    const target = resolved.target;
    const ref = targetReference(target.deviceId, targetIncarnation(target));
    let set: ConversationWorkingSet = { conversationId: 'conversation', revision: 0, routingMode: 'auto', entries: [], updatedAt: new Date().toISOString() };
    let proposal: unknown;
    const calls: string[] = [];
    const sessions = {
      getWorkingSet() { calls.push('read'); return structuredClone(set); },
      updateWorkingSet(_actor: unknown, _id: string, change: { entries: ConversationWorkingSet['entries'] }) { calls.push('update'); set = { ...set, entries: change.entries, revision: set.revision + 1 }; return set; },
      proposeWorkingSet(_actor: unknown, _id: string, change: unknown) { calls.push('propose'); proposal = change; return { proposalId: 'proposal' }; },
      decideWorkingSet() { calls.push('decide'); set = { ...set, entries: (proposal as ConversationWorkingSet).entries, revision: set.revision + 1 }; return set; },
    };
    const service = new SessionScopeService(sessions as never, f.store, f.authority, f.gate, () => actor,
      async () => success(target), () => 'ask', () => false, () => true);
    assert.equal(value(await service.read(context)).revision, 0);
    const proposed = value(await service.propose(context, { expectedRevision: 0, changes: [{ targetRef: ref, role: 'editable', op: 'add' }] }));
    assert.equal(proposed.result.decision, 'pending_user');
    assert.equal(set.entries.length, 0);
    assert.equal(value(await service.apply(context, { proposalId: 'proposal', expectedRevision: 0, decision: 'accepted' })).decision, 'accepted');
    const reduced = value(await service.propose(context, { expectedRevision: 1, changes: [{ targetRef: ref, role: 'reference', op: 'add' }] }));
    assert.equal(reduced.result.decision, 'accepted'); assert.equal(set.entries[0]!.role, 'reference');
    const stale = await service.propose(context, { expectedRevision: 0, changes: [] }); assert.equal(stale.ok, false);
    const count = calls.length;
    assert.equal((await service.propose({ ...context, tenant: 'foreign' }, { expectedRevision: 2, changes: [] })).ok, false);
    assert.equal(calls.length, count);
  } finally { await f.close(); }
});

test('every HostApi delegate authorizes before effects; delivery holds admission lock through the commit', async () => {
  const f = await fixture();
  try {
    const observed: string[] = [];
    const service = (name: string) => new Proxy({}, { get: (_target, method: string) => async () => { observed.push(`${name}.${method}`); return success(undefined); } });
    const delegates = Object.fromEntries(['admission', 'executions', 'artifacts', 'snapshot', 'scope', 'questions', 'delivery', 'progress'].map(name => [name, service(name)])) as unknown as HostApi;
    delegates.environment = async () => { observed.push('environment'); return success({ id: 'conversation', cwd: '/project' }); };
    const host = createHostServices(delegates, f.authority, f.gate);
    for (const [name, methods] of Object.entries({ admission: ['prepare', 'admit'], executions: ['status', 'wait', 'reconcile', 'cancel', 'get', 'byIdentity', 'unresolved', 'pendingLinks', 'markLinked', 'acknowledgeReceipt'],
      artifacts: ['read', 'authorize', 'store'], snapshot: ['build', 'read', 'refresh', 'pages'], scope: ['read', 'propose', 'apply'], questions: ['ask', 'answer'], delivery: ['complete'], progress: ['subscribe'] })) {
      for (const method of methods) {
        const invoke = (host as unknown as Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>)[name]![method]!;
        await invoke(context, {}, {});
        const count = observed.length;
        const rejected = await invoke({ ...context, tenant: 'foreign' }, {}, {}) as { ok: boolean };
        assert.equal(rejected.ok, false); assert.equal(observed.length, count);
      }
    }
    value(await host.environment(context));
    assert.equal((await host.environment({ ...context, principalId: 'revoked' })).ok, false);
    delegates.delivery.complete = async (_context, _input, commit) => {
      assert.equal(f.gate.isAdmissionLocked(context), true);
      await commit({ deliveryId: 'delivery', status: 'delivered' });
      assert.equal(f.gate.isAdmissionLocked(context), true);
      return success({ deliveryId: 'delivery', status: 'delivered' });
    };
    value(await host.delivery.complete(context, { summary: '', deliverables: [] }, async () => {
      const refusal = await f.admission.prepare(context, { taskId: 'task', callId: 'locked-inner#1' }, write);
      assert.equal(refusal.ok, false);
    }));
    assert.equal(f.gate.isAdmissionLocked(context), false);
  } finally { await f.close(); }
});

test('ledger execution adapter uses an existing authorized run and persists transport records without dispatch', async () => {
  const f = await fixture();
  try {
    f.store.put('run', 'run', { projectId: 'project', principalId: 'principal', run: { conversationId: 'conversation' } });
    const intent = value(await f.admission.prepare(context, { taskId: 'task', callId: 'write' }, write));
    const id = createLedgerExecution(f.store, { createCode: () => { throw new Error('No code artifact expected'); } }, 'run', context, intent, resolved);
    const record = f.store.get<ExecutionRecord>('execution', id)!;
    assert.equal(record.sent, false); assert.equal(record.submit.operationOrCode.kind, 'operation');
    if (record.submit.operationOrCode.kind === 'operation') assert.equal(record.submit.operationOrCode.expectedGeneration, 1);
    assert.equal(f.store.get<{ targetRef: string }>('host_execution_target', id)?.targetRef, 'target');
    assert.throws(() => createLedgerExecution(f.store, {} as never, 'run', { ...context, projectId: 'foreign' }, intent, resolved), /not bound/);
  } finally { await f.close(); }
});

test('conversation delivery and admission race rejects the inner call while commit owns the lock', async () => {
  const f = await fixture();
  try {
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const released = new Promise<void>(resolve => { release = resolve; });
    const delivery = f.gate.withAdmissionLock(context, async () => { entered(); await released; });
    await started;
    const call = await f.admission.prepare(context, { taskId: 'task', callId: 'outer#8' }, write);
    assert.equal(call.ok, false); assert.equal(f.creates, 0);
    release(); await delivery;
    assert.equal((await f.admit('after-delivery')).ok, true);
  } finally { await f.close(); }
});

test('scope acceptance fails closed without an authoritative recorded user decision', async () => {
  const f = await fixture();
  try {
    let calls = 0;
    const service = new SessionScopeService({ getWorkingSet: () => { calls++; throw new Error('Must not access scope'); } } as never,
      f.store, f.authority, f.gate, () => actor, async () => success(resolved.target), () => 'ask', () => false);
    const result = await service.apply(context, { proposalId: 'forged', expectedRevision: 0, decision: 'accepted' });
    assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.code, 'unauthorized'); assert.equal(calls, 0);
  } finally { await f.close(); }
});

test('cached target resolver uses exact incarnation checks and observations without discovery', async () => {
  const { CachedHostTargets } = await import('../src/host/cached-targets.js');
  const incarnation = targetIncarnation(resolved.target);
  const target = { targetRef: 'target', incarnation, generation: 123, deviceId: 'device', host: 'router', documentId: 'router', displayName: 'Router', profileKey: 'profile' };
  const checks: boolean[] = [];
  let entries = [{ target: resolved.target, availability: 'Ready' as const }];
  const targets = new CachedHostTargets({ checkTarget: async (_context, _ref, write) => { checks.push(write); return success(target); } }, {
    observed: () => ({ targets: { deviceId: 'device', observedAt: null, completeness: 'complete', targets: entries }, capabilities: resolved.catalog }),
  });
  assert.equal(value(await targets.resolve(context, 'target', true)).incarnation, incarnation);
  assert.deepEqual(checks, [true]);
  entries = [];
  const stale = await targets.resolve(context, 'target', true);
  assert.equal(stale.ok, false); if (!stale.ok) assert.equal(stale.error.code, 'target_stale');
});

test('session service factory binds existing services, startup repair and outbox authorization as one L0 API', async () => {
  const { createSessionHostServices } = await import('../src/host/session-services.js');
  const f = await fixture();
  let runtime: ReturnType<typeof createSessionHostServices> | undefined;
  try {
    const incarnation = targetIncarnation(resolved.target);
    const ref = targetReference('device', incarnation);
    const target = { targetRef: ref, incarnation, generation: 1, deviceId: 'device', host: 'router', documentId: 'router', displayName: 'Router', profileKey: 'profile' };
    let role: 'edit' | 'reference' = 'edit';
    let sent = 0;
    const artifacts = new Artifacts(f.store, f.auth, 'http://fixture.invalid', () => {});
    f.store.put('run', 'run', { projectId: 'project', principalId: 'principal', run: { conversationId: 'conversation' } });
    const sessions = {
      store: f.store, auth: f.auth, artifacts,
      conversationRecord: () => ({ summary: { projectId: 'project' } }),
      getWorkingSet: () => ({ conversationId: 'conversation', revision: 0, routingMode: 'auto', updatedAt: new Date().toISOString(),
        entries: [{ entryId: 'entry', target: resolved.target, role, label: 'Router' }] }),
      getExecutionResult(_actor: unknown, id: string) { return { snapshot: f.store.get<ExecutionRecord>('execution', id)!.snapshot, report: null, sourceEvidence: 'unresolved' }; },
      devices: {
        observed: () => ({ targets: { deviceId: 'device', completeness: 'complete', observedAt: null,
          targets: [{ target: resolved.target, availability: 'Ready' }] }, capabilities: resolved.catalog }),
        submit(record: ExecutionRecord) { sent++; record.sent = true; f.store.put('execution', record.submit.executionId, record); }, control() {},
      },
    };
    runtime = createSessionHostServices({ sessions: sessions as never, snapshot: {
      observedTargets: async () => success([target]), checkTarget: async () => success(target),
    } as never, durable: f.bridge, pairId: 'pair', actor: () => actor, tenantOfProject: () => 'tenant',
      runForTask: () => 'run', code: async () => 'return 1;', approvalMode: () => 'ask', createdTarget: () => false,
      scopeDecisionAuthorized: () => false, interactions: { delivery: { complete: async () => { throw new Error('Unexpected delivery in host fixture'); } } } as never, deliverReceipt: async () => { throw new Error('No settled receipt expected'); }, onError: error => { throw error; },
    });
    await runtime.start();
    const prepared = value(await runtime.host.admission.prepare(context, { taskId: 'task', callId: 'factory#1' }, { ...write, targetRef: ref }));
    const result = value(await runtime.host.admission.admit(context, prepared));
    assert.equal(result.status, 'admitted');
    role = 'reference';
    await runtime.outboxes.drain(); assert.equal(sent, 0);
    assert.equal(value(await runtime.host.executions.get(context, result.executionId)).progress.stage, 'admitted');
    assert.equal((await runtime.host.admission.prepare({ ...context, principalId: 'revoked' }, { taskId: 'task', callId: 'factory#2' }, { ...write, targetRef: ref })).ok, false);
  } finally { await runtime?.close(); await f.close(); }
});

test('predecessor receipt generation comes from the exact returned incarnation, never a replacement target', async () => {
  const { executionReceipt } = await import('../src/host/execution-receipt.js');
  const target = { kind: 'host_selector' as const, deviceId: 'device', hostInstanceId: 'host', targetKind: 'Rhino' as const,
    scope: 'RhinoDocument' as const, documentId: 'document', targetGeneration: 9 };
  const result = { snapshot: { executionId: 'execution', revision: 1, dispatchState: 'terminal', outcome: 'succeeded', artifactRefs: [] },
    report: { target }, sourceEvidence: 'router_response' };
  const receipt = executionReceipt('execution', targetIncarnation(target), result as never)!;
  assert.equal(receipt.generation, 9);
  assert.equal(executionReceipt('execution', targetIncarnation({ ...target, documentId: 'replacement' }), result as never)!.generation, undefined);
});

test('Durable read accepts AiMo structured JSON media types and retains project and version authorization', async () => {
  const f = await fixture();
  try {
    const artifacts = new Artifacts(f.store, f.auth, 'http://fixture.invalid', () => {});
    const service = new HostArtifactService(artifacts, f.authority, () => actor, f.store, () => undefined);
    const text = '{"schemaVersion":"aimo/parameter-program/v1","values":{"height":18.5}}';
    const ref = value(await service.store(context, { name: 'program.json', mimeType: 'application/vnd.aimo.parameter-program+json', bytes: Buffer.from(text) }));
    assert.deepEqual(value(await service.read(context, { path: `/aimo/artifacts/${ref.artifactId}/1/program.json`, reader: 'parent', callId: 'program-read' })).content, [{ type: 'text', text }]);
    assert.equal((await service.read({ ...context, projectId: 'foreign' }, { path: `/aimo/artifacts/${ref.artifactId}/1/program.json`, reader: 'parent', callId: 'foreign-read' })).ok, false);
    assert.equal((await service.read(context, { path: `/aimo/artifacts/${ref.artifactId}/2/program.json`, reader: 'parent', callId: 'wrong-version' })).ok, false);
    const binary = value(await service.store(context, { name: 'model.glb', mimeType: 'model/gltf-binary', bytes: Buffer.from([0, 1]) }));
    assert.equal((await service.read(context, { path: `/aimo/artifacts/${binary.artifactId}/1/model.glb`, reader: 'parent', callId: 'binary-read' })).ok, false);
  } finally { await f.close(); }
});
