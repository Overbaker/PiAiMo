// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { guardWorkerHost, HostExecutionIntentsDoc, HostExecutionLinksDoc } from '@aimo/durable-host';
import type { HostApi, HostContext, LedgerExecution, ExecuteInput, ExecutionIntent } from '@aimo/host-api';
import type { WorkerInput } from '../src/index.js';
import { fixture, context, packageOf } from './support.js';

test('Integration adaptive worker leaves generation to the ledger across sequential writes', async () => {
  const f = await fixture();
  try {
    const identity = { tenant: 'tenant', principalId: 'user', projectId: 'project', conversationId: 'parent' };
    const worker = f.extension.tasks!.find(task => task.definition.name === 'aimo.worker')!;
    const input: WorkerInput = { supervisorId: 42, parentId: f.conversation.id, identity, run: 'run-1',
      package: { ...packageOf('node'), scope: [{ targetRef: 'A', role: 'editable' }], workflow: { runId: 'run-1', nodeId: 'node' } },
      model: f.services.resolve('workerFast')!, dependencies: [], stopRevision: 0 };
    const owner = await f.conversation.commit(tx => tx.createTask(worker as never, input, { ownership: { kind: 'conversation' } }), context);
    const child = await f.harness.commit(tx => tx.createConversation({ ownership: { kind: 'task', taskId: owner } }), context);
    const records = new Map<string, LedgerExecution>();
    let generation = 2;
    const host = { ...f.host, designWorkflows: { checkAdaptive: async () => true },
      admission: {
        prepare: async (_ctx: unknown, call: ExecutionIntent['identity'], args: ExecuteInput) => {
          assert.equal(args.call.expectedGeneration, undefined);
          assert.equal(args.call.afterReceipt, undefined);
          return { ok: true, value: { identity: call, identityKey: call.callId, commandDigest: call.callId, input: args, normalizedCommand: { affectedTargets: [{ targetRef: args.targetRef, write: true }] } } };
        },
        admit: async (_ctx: unknown, intent: ExecutionIntent) => {
          const executionId = intent.identityKey;
          records.set(executionId, { executionId, identityKey: executionId, commandDigest: intent.commandDigest, targetRef: 'A', incarnation: 'one', linkState: 'linked', progress: {} as never,
            receipt: { receiptId: executionId + ':receipt', outcome: 'succeeded', generation: ++generation, artifacts: [], report: {} } });
          await f.harness.commit(async tx => {
            const producer = await tx.createTask(worker as never, input, { conversationId: child.id, ownership: { kind: 'conversation' } });
            (await tx.doc(HostExecutionIntentsDoc, f.conversation.id)).intents[executionId] = { taskId: String(producer), callId: executionId, commandDigest: intent.commandDigest, normalizedCommand: {} };
            (await tx.doc(HostExecutionLinksDoc, f.conversation.id)).links[executionId] = { executionId } as never;
          }, context);
          return { ok: true, value: { executionId, identityKey: executionId, status: 'admitted', targetRef: 'A' } };
        },
      }, executions: { get: async (_ctx: unknown, id: string) => ({ ok: true, value: records.get(id)! }) },
    } as unknown as HostApi;
    const guard = guardWorkerHost(host, { harness: f.harness, models: { roles: {}, health: {} } as never, authorize: () => true, runKey: () => 'run-1' });
    const bound = { ...identity, durableConversationId: String(child.id) } as HostContext;
    const command = (afterReceipt?: string): ExecuteInput => ({ targetRef: 'A', call: { kind: 'operation', name: 'write', version: '1', ...(afterReceipt ? { afterReceipt } : { expectedGeneration: 0 }) } });
    const first = await guard.admission.prepare(bound, { taskId: 'tool', callId: 'first' }, command());
    assert.ok(first.ok); assert.equal(first.value.input.call.afterReceipt, undefined);
    assert.ok((await guard.admission.admit(bound, first.value)).ok);
    const second = await guard.admission.prepare(bound, { taskId: 'tool', callId: 'second' }, command('first:receipt'));
    assert.ok(second.ok, JSON.stringify(second)); assert.equal(second.value.input.call.afterReceipt, undefined);
    assert.ok((await guard.admission.admit(bound, second.value)).ok);
    assert.equal(generation, 4);
    // Receipt generations and foreign receipt hints do not grant authority: the existing
    // target/effect contract guard remains decisive and the ledger owns generation.
    const legacyHint = await guard.admission.prepare(bound, { taskId: 'tool', callId: 'third' }, command('foreign:receipt'));
    assert.ok(legacyHint.ok);
    assert.equal(legacyHint.value.input.call.afterReceipt, undefined);
    const wrongTarget = await guard.admission.prepare(bound, { taskId: 'tool', callId: 'outside' }, { ...command(), targetRef: 'B' });
    assert.equal(wrongTarget.ok, false);
    host.designWorkflows!.checkAdaptive = async () => false;
    const outsideContract = await guard.admission.prepare(bound, { taskId: 'tool', callId: 'outside-contract' }, command());
    assert.equal(outsideContract.ok, false);
  } finally { await f.harness.close(context); }
});
