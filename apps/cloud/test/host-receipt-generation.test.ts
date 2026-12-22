// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExecutionReceipt, ExecuteInput } from '@aimo/host-api';
import type { ExecutionRecord } from '../src/records.js';
import { HostAdmissionService } from '../src/host/admission-service.js';
import { HostExecutionService } from '../src/host/execution-service.js';
import { CachedHostTargets } from '../src/host/cached-targets.js';
import { ConversationGate, success } from '../src/host/conversation-gate.js';
import { ExecutionIdentityLedger } from '../src/host/execution-identity.js';
import { ExecutionLinkReconciler } from '../src/host/link-reconciler.js';
import { createLedgerExecution } from '../src/host/ledger-execution.js';
import { executionReceipt } from '../src/host/execution-receipt.js';
import { snapshotConversationKey } from '../src/host/snapshot-service.js';
import { context, discovery, fixture, value } from './snapshot-fixture.js';
import { resolved } from './host-l0-fixture.js';
import { fakeHost, openCore, ctx } from '../../../packages/ext-aimo-core/test/helpers.js';
import { IdentityDoc } from '../../../packages/ext-aimo-core/src/index.js';
import { fauxAssistantMessage, fauxToolCall, NodeExecutionEnv } from '../../../packages/durable-host/test/pi-support.js';

async function generationFixture() {
  const input = discovery();
  input.observations[0]!.targets.targets[0]!.target = { ...resolved.target };
  input.profiles[0]!.host = resolved.target.kind === 'host_selector' ? resolved.target.hostInstanceId : '';
  input.observations[0]!.capabilities = structuredClone(resolved.catalog);
  const f = fixture(input);
  const original = value(await f.service.build(context));
  const observed = original.targets[0]!;
  f.scope.entries.push({ targetRef: observed.targetRef, role: 'editable' });
  const targets = new CachedHostTargets(f.service, { observed: () => input.observations[0]! });
  const authority = { authorize: () => success(undefined), device: () => success(undefined), execution: () => success(undefined) };
  const ledger = new ExecutionIdentityLedger(f.store, 'generation-pair');
  ledger.reconcile(ledger.pair(), []);
  const links = new ExecutionLinkReconciler(ledger, { ensureLinkAndTracker: async () => {} } as never, error => { throw error; });
  f.store.put('run', 'run', { principalId: context.principalId, projectId: context.projectId, run: { runId: 'run', conversationId: context.conversationId } });
  const admission = new HostAdmissionService(authority, new ConversationGate(), ledger, links, {
    target: (context, ref, write) => targets.resolve(context, ref, write),
    discovery: () => input.observations[0]!, scope: async () => success(f.scope), scopeCurrent: () => success(f.scope),
    commitIntent: async () => {}, code: async () => { throw new Error('No code expected'); },
    receipt: async (_context, receiptId, ref, incarnation) => {
      const entry = [...f.receipts].find(([, receipt]) => receipt.receiptId === receiptId);
      const binding = entry && f.store.get<{ targetRef: string; incarnation: string }>('host_execution_target', entry[0]);
      return binding?.targetRef === ref && binding.incarnation === incarnation ? entry?.[1] : undefined;
    },
    createExecution: (context, intent, target) => createLedgerExecution(f.store, {} as never, 'run', context, intent, target),
  });
  const executions = new HostExecutionService(f.store, ledger, authority, {
    getExecutionResult(_actor, id) {
      const record = f.store.require<ExecutionRecord>('execution', id);
      return record.result ?? { snapshot: record.snapshot, report: null, sourceEvidence: 'unresolved' };
    },
  }, {} as never, () => ({ kind: 'user', principalId: context.principalId, sessionId: '', csrfToken: '' }));
  const write = (basis: { expectedGeneration?: number; afterReceipt?: string }): ExecuteInput => ({ targetRef: observed.targetRef,
    call: { kind: 'operation', name: 'write', version: '1', ...basis } });
  return { ...f, original, observed, admission, executions, links, write,
    async settle(id: string, evidence: 'handle' | 'createdTargets' | 'targetGeneration' | 'unknown') {
      const record = f.store.require<ExecutionRecord>('execution', id);
      record.snapshot = { ...record.snapshot, dispatchState: 'terminal', outcome: 'succeeded', revision: 1, resultCompleteness: 'complete' };
      const reportTarget = evidence === 'handle' && record.submit.target.kind === 'host_selector'
        ? { kind: 'host_handle' as const, deviceId: 'device', opaqueHandle: 'returned-handle', metadata: { ...record.submit.target, targetGeneration: 9 } }
        : null;
      record.result = { snapshot: record.snapshot, sourceEvidence: 'router_response', report: reportTarget ? {
        target: reportTarget, status: 'succeeded', success: true, summary: 'Wrote document', code: '',
        compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, warnings: [],
      } : null, ...(evidence === 'targetGeneration' ? { targetGeneration: 9 } : {}),
      ...(evidence === 'createdTargets' ? { createdTargets: [{ ...observed, generation: 9 }] } : {}) };
      f.store.put('execution', id, record);
      const receipt = value(await executions.get(context, id)).receipt!;
      f.receipts.set(id, receipt);
      value(await f.service.mergeCreatedTargets(context, id, receipt));
      return receipt;
    },
  };
}

for (const evidence of ['handle', 'createdTargets', 'targetGeneration'] as const) {
  test(`a faux parent writes again using the ${evidence} generation receipt without a reload`, async () => {
    const f = await generationFixture();
    const host = fakeHost();
    Object.assign(host, { admission: f.admission, executions: f.executions });
    const core = await openCore(host, () => new NodeExecutionEnv({ cwd: f.store.directory }));
    let receipt: ExecutionReceipt | undefined;
    try {
      await core.harness.commit(async tx => Object.assign(await tx.doc(IdentityDoc, core.root.id), context), ctx);
      core.faux.setResponses([
        fauxAssistantMessage(fauxToolCall('aimo_execute', f.write({ expectedGeneration: 1 })), { stopReason: 'toolUse' }),
        async transcript => {
          const result = transcript.messages.at(-1)!;
          assert.ok(result.role === 'toolResult' && !result.isError && result.content[0]?.type === 'text');
          const id = JSON.parse(result.content[0].text).executionId;
          receipt = await f.settle(id, evidence);
          return fauxAssistantMessage(fauxToolCall('aimo_execution', { action: 'wait', executionIds: [id] }), { stopReason: 'toolUse' });
        },
        transcript => {
          const result = transcript.messages.at(-1)!;
          assert.ok(result.role === 'toolResult' && !result.isError && result.content[0]?.type === 'text');
          assert.match(result.content[0].text, /"generation":9/);
          return fauxAssistantMessage(fauxToolCall('aimo_execute', f.write({ afterReceipt: receipt!.receiptId })), { stopReason: 'toolUse' });
        },
        transcript => {
          const result = transcript.messages.at(-1)!;
          assert.ok(result.role === 'toolResult' && !result.isError && result.content[0]?.type === 'text', JSON.stringify(result));
          const record = f.store.require<ExecutionRecord>('execution', JSON.parse(result.content[0].text).executionId);
          assert.ok(record.submit.operationOrCode.kind === 'operation');
          assert.equal(record.submit.operationOrCode.expectedGeneration, 9);
          return fauxAssistantMessage('Second write admitted.');
        },
      ]);
      const settled = await (await core.root.submit({ type: 'input', content: 'Write twice.' }, ctx)).wait(ctx);
      assert.equal(settled.status, 'done', JSON.stringify(settled));
      assert.equal(value(await f.service.observedTargets(context))[0]?.generation, 9);
      assert.deepEqual(f.store.get('aimo.created_targets', snapshotConversationKey(context)), { targets: [] });
      assert.equal(value(await f.service.checkTarget(context, f.observed.targetRef, true)).generation, 9);
      const page = value(await f.service.contextData(context)).pages.find(page => page.path === '/aimo/conversation/aimo.host_snapshot.jsonl')!;
      // The tracked generation stays out of the prompt rows (writes need no basis; rows must not churn per write).
      assert.ok(!('generation' in JSON.parse(page.content.split('\n')[0]!)));
      assert.deepEqual(value(await f.service.read(context)), f.original);
      assert.equal(f.calls, 1);
      f.reopen();
      assert.equal(value(await f.service.observedTargets(context))[0]?.generation, 9);
    } finally { await core.close(); await f.links.close(); f.close(); }
  });
}

test('a succeeded receipt with genuinely unknown generation still admits the next write without a reload', async () => {
  const f = await generationFixture();
  try {
    const first = value(await f.admission.admit(context, value(await f.admission.prepare(context, { taskId: 'task', callId: 'first' }, f.write({ expectedGeneration: 1 })))));
    const receipt = await f.settle(first.executionId, 'unknown');
    assert.equal(receipt.generation, undefined);
    const next = value(await f.admission.prepare(context, { taskId: 'task', callId: 'second' }, f.write({ afterReceipt: receipt.receiptId })));
    assert.equal((next.normalizedCommand as { call: { expectedGeneration: number | null } }).call.expectedGeneration, null);
    assert.equal(f.calls, 1);
  } finally { await f.links.close(); f.close(); }
});

test('receipt generations reject replacement incarnations, malformed values and failed outcomes', () => {
  const incarnation = resolved.incarnation;
  const result = { snapshot: { revision: 1, dispatchState: 'terminal', outcome: 'succeeded', artifactRefs: [] },
    sourceEvidence: 'router_response', report: { target: { ...resolved.target, documentId: 'replacement', targetGeneration: 9 } } };
  assert.equal(executionReceipt('execution', incarnation, result as never)!.generation, undefined);
  for (const targetGeneration of [undefined, -1, 1.5, '9', NaN]) {
    assert.equal(executionReceipt('execution', incarnation, { ...result, report: null, targetGeneration } as never)!.generation, undefined);
  }
  assert.equal(executionReceipt('execution', incarnation, { ...result, report: null,
    snapshot: { ...result.snapshot, outcome: 'failed' }, targetGeneration: 9 } as never)!.generation, undefined);
});
