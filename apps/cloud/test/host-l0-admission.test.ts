// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { context, fixture, operation, write } from './host-l0-fixture.js';
import { identityKey } from '../src/host/execution-identity.js';
import type { AdmissionDependencies } from '../src/host/admission-service.js';
import type { TargetAddress } from '@aimo/contracts';

const value = <T>(result: import('@aimo/host-api').HostResult<T>): T => { assert.equal(result.ok, true); if (!result.ok) throw new Error(result.error.message); return result.value; };

test('an allocation exception rolls back only that call and unrelated later calls are still admitted', async () => {
  const f = await fixture();
  try {
    const dependencies = (f.admission as unknown as { dependencies: AdmissionDependencies }).dependencies;
    const create = dependencies.createExecution;
    dependencies.createExecution = (...args) => { create(...args); throw new Error('This allocation failed'); };
    const intent = value(await f.admission.prepare(context, { taskId: 'task', callId: 'failed-allocation' }, write));
    await assert.rejects(f.admission.admit(context, intent), /This allocation failed/);
    assert.equal(f.ledger.reconciliationRequired, false);
    for (const bucket of ['execution', 'host_execution_target', 'execution_identity', 'dispatch_outbox']) assert.equal(f.store.all(bucket).length, 0, bucket);
    dependencies.createExecution = create;
    const next = value(await f.admit('unrelated-after-failure', write));
    assert.equal(next.status, 'admitted'); assert.equal(f.store.all('execution').length, 1);
  } finally { await f.close(); }
});

test('lane compatibility is checked again during admission and does not poison the shared ledger', async () => {
  const f = await fixture();
  try {
    const input = { targetRef: 'target', call: { kind: 'code' as const, lane: 'CSharpCode', source: 'return;', description: 'Code', expectedGeneration: 1 } };
    const intent = value(await f.admission.prepare(context, { taskId: 'task', callId: 'lane-race' }, input));
    const dependencies = (f.admission as unknown as { dependencies: AdmissionDependencies }).dependencies;
    const target = dependencies.target;
    dependencies.target = async (...args) => {
      const result = await target(...args);
      return result.ok ? { ...result, value: { ...result.value, target: { kind: 'router_local', deviceId: 'device' } } } : result;
    };
    const refused = await f.admission.admit(context, intent);
    assert.ok(!refused.ok); assert.equal(refused.error.code, 'schema_invalid');
    assert.equal(f.creates, 0); assert.equal(f.ledger.reconciliationRequired, false);
    dependencies.target = target;
    value(await f.admit('unrelated-after-lane-race', write));
  } finally { await f.close(); }
});

test('both code lanes reject every target kind unsupported by allocation before committing an intent', async () => {
  const f = await fixture();
  try {
    const dependencies = (f.admission as unknown as { dependencies: AdmissionDependencies }).dependencies;
    const target = dependencies.target;
    const host = '00000000-0000-4000-8000-000000000001';
    for (const lane of ['CSharpCode', 'GhCode']) for (const address of [
      { kind: 'router_local', deviceId: 'device' },
      { kind: 'host_selector', deviceId: 'device', hostInstanceId: host, targetKind: 'Rhino', scope: 'Host' },
      { kind: 'host_selector', deviceId: 'device', hostInstanceId: host, targetKind: 'Grasshopper', scope: 'GhDocument', documentId: host },
      ...(lane === 'CSharpCode' ? [{ kind: 'host_selector', deviceId: 'device', hostInstanceId: host, targetKind: 'Grasshopper', scope: 'GhComponent', documentId: host, componentId: host }]
        : [{ kind: 'host_selector', deviceId: 'device', hostInstanceId: host, targetKind: 'Rhino', scope: 'RhinoDocument', documentId: host }]),
    ] as TargetAddress[]) {
      dependencies.target = async (...args) => {
        const result = await target(...args);
        return result.ok ? { ...result, value: { ...result.value, target: address, catalog: { ...result.value.catalog, codeLanes: ['CSharpCode', 'GhCode'] } } } : result;
      };
      const prepared = await f.admission.prepare(context, { taskId: 'task', callId: lane }, {
        targetRef: 'target', call: { kind: 'code', lane, source: 'return;', description: 'Code', expectedGeneration: 1 },
      });
      assert.ok(!prepared.ok); assert.equal(prepared.error.code, 'schema_invalid');
      assert.equal(f.creates, 0); assert.equal(f.ledger.reconciliationRequired, false);
      assert.equal(f.ledger.links().length, 0);
    }
  } finally { await f.close(); }
});

test('a target becoming incompatible in the write lookup is rejected before allocation', async () => {
  const f = await fixture();
  try {
    const dependencies = (f.admission as unknown as { dependencies: AdmissionDependencies }).dependencies;
    const target = dependencies.target;
    dependencies.target = async (...args) => {
      const result = await target(...args);
      if (!args[2] || !result.ok) return result;
      return { ...result, value: { ...result.value, target: { kind: 'router_local', deviceId: 'device' } } };
    };
    const result = await f.admission.prepare(context, { taskId: 'task', callId: 'write-lookup-race' }, {
      targetRef: 'target', call: { kind: 'code', lane: 'CSharpCode', source: 'return;', description: 'Code', expectedGeneration: 1 },
    });
    assert.ok(!result.ok); assert.equal(result.error.code, 'schema_invalid');
    assert.equal(f.creates, 0); assert.equal(f.ledger.reconciliationRequired, false);
  } finally { await f.close(); }
});

test('P01 direct and codemode inner calls reject unauthorized, foreign tenants, scope reductions and admission locks before effects', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom('unauthorized', 'foreign_tenant', 'foreign_project', 'foreign_conversation', 'reference', 'outside_scope', 'locked'),
    fc.integer({ min: 0, max: 64 }), async (denial, ordinal) => {
      const f = await fixture();
      try {
        const current = { ...context,
          ...(denial === 'unauthorized' ? { principalId: 'revoked' } : {}),
          ...(denial === 'foreign_tenant' ? { tenant: 'foreign' } : {}),
          ...(denial === 'foreign_project' ? { projectId: 'foreign' } : {}),
          ...(denial === 'foreign_conversation' ? { conversationId: 'foreign' } : {}),
        };
        if (denial === 'reference') f.setScope('reference');
        if (denial === 'outside_scope') f.setScope(undefined);
        const check = async () => {
          const prepared = await f.admission.prepare(current, { taskId: 'task', callId: ordinal === 0 ? 'outer' : `outer#${ordinal}` }, write);
          assert.equal(prepared.ok, false, denial);
          assert.equal(f.creates, 0); assert.equal(f.ledger.links().length, 0);
          assert.equal(f.store.all('dispatch_outbox').length, 0);
        };
        if (denial === 'locked') await f.gate.withAdmissionLock(current, check); else await check();
      } finally { await f.close(); }
    }), { seed: 130401, numRuns: 35 });
});

test('authorization and scope are checked again at admission, including prepared intent tampering', async () => {
  const f = await fixture();
  try {
    const intent = value(await f.admission.prepare(context, { taskId: 'task', callId: 'outer#1' }, write));
    f.setScope('reference');
    assert.equal((await f.admission.admit(context, intent)).ok, false);
    f.setScope('editable');
    assert.equal((await f.admission.admit({ ...context, tenant: 'other' }, intent)).ok, false);
    assert.equal((await f.admission.admit(context, { ...intent, identityKey: 'forged' })).ok, false);
    assert.equal(f.creates, 0);
    const result = value(await f.admission.admit(context, intent));
    assert.equal(result.identityKey, identityKey({ tenant: context.tenant, projectId: context.projectId, conversationId: context.conversationId, taskId: 'task', callId: 'outer#1' }));
    assert.equal(f.ledger.get(result.identityKey)?.identity.callId, 'outer#1');
    assert.equal('inner' in f.ledger.get(result.identityKey)!.identity, false);
    assert.equal((await f.admission.prepare(context, { taskId: 'task', callId: 'outer#1', inner: { ordinal: 1 } } as never, write)).ok, false);
    assert.equal(value(await f.admission.admit(context, intent)).status, 'existing');
    const changed = value(await f.admission.prepare(context, { taskId: 'task', callId: 'outer#1' }, operation));
    assert.equal((await f.admission.admit(context, changed)).ok, false);
    assert.equal(f.creates, 1);
  } finally { await f.close(); }
});

test('writes need no generation basis; canonical parameters and immutable code digests are enforced', async () => {
  const f = await fixture();
  try {
    // A write without a basis is admitted; its command identity carries none (the ledger fills the known generation).
    const bare = value(await f.admission.prepare(context, { taskId: 'task', callId: 'bare' }, { targetRef: 'target', call: { kind: 'operation', name: 'write', version: '1' } } as never));
    assert.equal((bare.normalizedCommand as { call: { expectedGeneration: number | null } }).call.expectedGeneration, null);
    const explicit = value(await f.admission.prepare(context, { taskId: 'task', callId: 'both' }, { targetRef: 'target', call: { ...write.call, afterReceipt: 'predecessor' } } as never));
    assert.equal((explicit.normalizedCommand as { call: { expectedGeneration: number } }).call.expectedGeneration, write.call.expectedGeneration);
    const predecessor = value(await f.admission.prepare(context, { taskId: 'task', callId: 'after' }, {
      targetRef: 'target', call: { kind: 'operation', name: 'write', version: '1', afterReceipt: 'predecessor' },
    }));
    assert.equal((predecessor.normalizedCommand as { call: { expectedGeneration: number } }).call.expectedGeneration, 7);
    const input = { targetRef: 'target', call: { kind: 'code' as const, lane: 'CSharpCode', path: '/project/code.cs', description: 'Code', expectedGeneration: 1 } };
    const code = value(await f.admission.prepare(context, { taskId: 'task', callId: 'code' }, input));
    f.setCode('return 2;');
    assert.equal((await f.admission.admit(context, code)).ok, false);
    assert.equal(f.creates, 0);
    assert.equal((await f.admission.prepare(context, { taskId: 'task', callId: 'outer', inner: { ordinal: 1 } } as never, operation)).ok, false);
  } finally { await f.close(); }
});
