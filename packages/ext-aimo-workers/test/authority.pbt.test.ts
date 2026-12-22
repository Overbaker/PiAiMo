// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { guardWorkerHost, HostExecutionIntentsDoc, HostExecutionLinksDoc } from '@aimo/durable-host';
import { IdentityDoc, narrowedScope, workerTools, type WorkerInput } from '../src/index.js';
import { fixture, context, packageOf } from './support.js';
import type { HostApi, HostContext, OperationCatalogBinding } from '@aimo/host-api';

test('W2: generated delegations never widen target or role', () => {
  fc.assert(fc.property(fc.array(fc.record({ targetRef: fc.constantFrom('A', 'B', 'C'), role: fc.constantFrom('reference', 'editable', 'output') }), { maxLength: 8 }), values => {
    const parent = [{ targetRef: 'A', role: 'editable' as const }, { targetRef: 'B', role: 'reference' as const }];
    try { const child = narrowedScope(values, parent); assert.ok(child.every(entry => parent.some(value => value.targetRef === entry.targetRef && (entry.role === 'reference' || entry.role === value.role)))); }
    catch (error) { assert.match(String(error), /worker_scope_unauthorized/); }
  }), { numRuns: 100 });
  for (const tool of ['aimo_delegate', 'aimo_ask', 'aimo_complete', 'aimo_reload_host', 'todo']) assert.equal(workerTools.has(tool), false);
});

test('W2: L0 denies forged child docs, multi-target writes, codemode bypass, scope changes and revocation', async () => {
  const f = await fixture(); let authorized = true, effects = 0;
  try {
    const identity = { tenant: 'tenant', principalId: 'user', projectId: 'project', conversationId: 'parent' };
    const pack = { ...packageOf('p'), scope: [{ targetRef: 'A', role: 'editable' as const }] };
    const worker = f.extension.tasks!.find(task => task.definition.name === 'aimo.worker')!;
    const input: WorkerInput = { supervisorId: 42, parentId: f.conversation.id, identity, run: 'run-1', package: pack,
      model: f.services.resolve('workerFast')!, dependencies: [], stopRevision: 0 };
    const taskId = await f.conversation.commit(tx => tx.createTask(worker as never, input, { ownership: { kind: 'conversation' } }), context);
    const child = await f.harness.commit(async tx => {
      const child = await tx.createConversation({ ownership: { kind: 'task', taskId } });
      Object.assign(await tx.doc(IdentityDoc, child.id), identity); return child;
    }, context);
    const bound = { ...identity, durableConversationId: String(child.id) } as HostContext;
    const host = { ...f.host, scope: { ...f.host.scope, propose: async () => { effects++; return { ok: true, value: {} }; } }, questions: { ask: async () => { effects++; return { ok: true, value: {} }; } }, delivery: { complete: async () => { effects++; return { ok: true, value: {} }; } },
      admission: { prepare: async (_ctx: unknown, call: unknown, args: { targetRef: string }, binding?: OperationCatalogBinding) => {
          if (binding && binding.catalogHash !== 'current') return { ok: false, error: { code: 'catalog_reload_required', message: 'Catalog changed.' } };
          return { ok: true, value: { identity: call, input: args, ...(binding ? { catalogBinding: binding } : {}), normalizedCommand: { affectedTargets: [{ targetRef: args.targetRef, write: true }] } } };
        },
        admit: async () => { effects++; return { ok: true, value: {} }; } } } as unknown as HostApi;
    const guard = guardWorkerHost(host, { harness: f.harness, models: { roles: {}, health: {} } as never, authorize: () => authorized, runKey: () => 'run-1' });
    const call = { taskId: 'child-tool', callId: 'direct-or-codemode' }, args = { targetRef: 'A', call: { kind: 'code', lane: 'CSharpCode', description: 'test', source: 'x' } } as const;
    const prepared = await guard.admission.prepare(bound, call, args); assert.equal(prepared.ok, true);
    const operation = { targetRef: 'A', call: { kind: 'operation', name: 'read', version: '1' } } as const;
    const binding = { operationId: 'host/Rhino/RhinoDocument/read@1', catalogHash: 'current' };
    const boundOperation = await guard.admission.prepare(bound, call, operation, binding);
    assert.ok(boundOperation.ok); assert.deepEqual(boundOperation.value.catalogBinding, binding);
    const stale = await guard.admission.prepare(bound, call, operation, { ...binding, catalogHash: 'stale' });
    assert.ok(!stale.ok); assert.equal(stale.error.code, 'catalog_reload_required');
    assert.equal((await guard.admission.prepare(bound, call, { ...args, targetRef: 'B' })).ok, false);
    assert.equal((await guard.questions.ask(bound, {} as never)).ok, false);
    assert.equal((await guard.scope.propose(bound, {} as never)).ok, false);
    assert.equal((await guard.delivery.complete(bound, {} as never, async () => {})).ok, false);
    assert.equal((await guard.admission.admit(bound, { ...(prepared as { value: object }).value, normalizedCommand: { affectedTargets: [{ targetRef: 'A', write: true }, { targetRef: 'B', write: true }] } } as never)).ok, false);
    assert.equal((await guard.admission.admit({ ...bound, principalId: 'forged' }, (prepared as { value: never }).value)).ok, false);
    authorized = false;
    assert.equal((await guard.admission.admit(bound, (prepared as { value: never }).value)).ok, false);
    assert.equal(effects, 0);
  } finally { await f.harness.close(context); }
});


test('worker cancellation and produced artifacts require durable ownership, delegated targets and current authorization', async () => {
  const f = await fixture();
  try {
    const identity = { tenant: 'tenant', principalId: 'user', projectId: 'project', conversationId: 'parent' };
    const worker = f.extension.tasks!.find(task => task.definition.name === 'aimo.worker')!;
    const input: WorkerInput = { supervisorId: 42, parentId: f.conversation.id, identity, run: 'run-1', package: packageOf('p'),
      model: f.services.resolve('workerFast')!, dependencies: [], stopRevision: 0 };
    const owner = await f.conversation.commit(tx => tx.createTask(worker as never, input, { ownership: { kind: 'conversation' } }), context);
    const editableOwner = await f.conversation.commit(tx => tx.createTask(worker as never, { ...input, package: { ...input.package, scope: [{ targetRef: 'A', role: 'editable' }] } }, { ownership: { kind: 'conversation' } }), context);
    const editableChild = await f.harness.commit(tx => tx.createConversation({ ownership: { kind: 'task', taskId: editableOwner } }), context);
    const sibling = await f.conversation.commit(tx => tx.createTask(worker as never, input, { ownership: { kind: 'conversation' } }), context);
    const child = await f.harness.commit(tx => tx.createConversation({ ownership: { kind: 'task', taskId: owner } }), context);
    const other = await f.harness.commit(tx => tx.createConversation({ ownership: { kind: 'task', taskId: sibling } }), context);
    const ids = await f.harness.commit(async tx => {
      const edit = await tx.createTask(worker as never, input, { conversationId: editableChild.id, ownership: { kind: 'conversation' } });
      const own = await tx.createTask(worker as never, input, { conversationId: child.id, ownership: { kind: 'conversation' } });
      const foreign = await tx.createTask(worker as never, input, { conversationId: other.id, ownership: { kind: 'conversation' } });
      const parent = await tx.createTask(worker as never, input, { conversationId: f.conversation.id, ownership: { kind: 'conversation' } });
      const intents = await tx.doc(HostExecutionIntentsDoc, f.conversation.id);
      const links = await tx.doc(HostExecutionLinksDoc, f.conversation.id);
      for (const [id, task] of [['own', own], ['edit', edit], ['sibling', foreign], ['parent', parent]] as const) {
        intents.intents[id] = { taskId: String(task), callId: 'call', commandDigest: id, normalizedCommand: {} };
        links.links[id] = { executionId: id } as never;
      }
      return { own, foreign, parent };
    }, context);
    assert.ok(ids.own);
    let cancels = 0, reads = 0, allowed = true, delegated = true;
    const records = Object.fromEntries(['own', 'edit', 'sibling', 'parent'].map(id => [id, { executionId: id, targetRef: 'A', identityKey: id, commandDigest: id,
      receipt: { artifacts: [{ artifactId: id + '-artifact', version: 1 }] } }]));
    const host = { ...f.host, scope: { read: async () => ({ ok: true, value: { revision: 1, entries: delegated ? [{ targetRef: 'A', role: 'editable' }] : [] } }) },
      executions: { get: async (_ctx, id) => ({ ok: true, value: records[id] }), cancel: async () => { cancels++; return { ok: true, value: {} }; } },
      artifacts: { authorize: async () => allowed ? { ok: true, value: undefined } : { ok: false, error: { code: 'unauthorized', message: 'revoked' } },
        read: async () => { reads++; return { ok: true, value: {} }; } } } as unknown as HostApi;
    const guard = guardWorkerHost(host, { harness: f.harness, models: { roles: {}, health: {} } as never, authorize: () => true, runKey: () => 'run-1' });
    const bound = { ...identity, durableConversationId: String(child.id) } as HostContext;
    assert.equal((await guard.executions.cancel(bound, ['own'])).ok, false, 'reference-only workers cannot cancel even their own execution');
    assert.equal((await guard.artifacts.authorize(bound, { artifactId: 'own-artifact', version: 1 })).ok, true);
    const read = (id: string, version = 1) => guard.artifacts.read(bound, { path: `/aimo/artifacts/${id}-artifact/${version}`, reader: 'worker', callId: 'read' });
    assert.equal((await read('own')).ok, true);
    assert.equal((await read('own', 2)).ok, false);
    for (const id of ['sibling', 'parent']) {
      assert.equal((await read(id)).ok, false);
      assert.equal((await guard.artifacts.authorize(bound, { artifactId: id + '-artifact', version: 1 })).ok, false);
    }
    allowed = false; assert.equal((await read('own')).ok, false); allowed = true;
    delegated = false; assert.equal((await read('own')).ok, false); delegated = true;
    const editBound = { ...identity, durableConversationId: String(editableChild.id) } as HostContext;
    assert.equal((await guard.executions.cancel(editBound, ['edit'])).ok, true);
    for (const id of ['parent', 'sibling']) assert.equal((await guard.executions.cancel(editBound, [id])).ok, false);
    assert.equal((await guard.executions.cancel(editBound, ['edit', 'sibling'])).ok, false, 'a mixed request has no partial effects');
    delegated = false; assert.equal((await guard.executions.cancel(editBound, ['edit'])).ok, false);
    assert.equal(cancels, 1); assert.equal(reads, 1);
  } finally { await f.harness.close(context); }
});
