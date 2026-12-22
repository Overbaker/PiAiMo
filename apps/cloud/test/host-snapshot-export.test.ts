// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { ExecuteInput } from '@aimo/host-api';
import { RouterAdapter } from '../../connector/src/router.js';
import { managedOutputError } from '../src/managed-output-policy.js';
import { managedOutputError as connectorOutputError } from '../../connector/src/managed-output-policy.js';
import { bindManagedOutput } from '../src/host/managed-output.js';
import { createLedgerExecution } from '../src/host/ledger-execution.js';
import { context, fixture, resolved } from './host-l0-fixture.js';
import { value } from './snapshot-fixture.js';
import type { ExecutionRecord } from '../src/records.js';

test('Rhino snapshot export takes the known generation when none is given; afterReceipt preserves reference authority and binds the native output', async () => {
  const f = await fixture();
  const previous = resolved.catalog.operations;
  try {
    resolved.catalog.operations = [{ ...previous[0]!, name: 'export_snapshot', version: '1.0.0', mutability: 'read_only',
      parameterSchema: { type: 'object', required: ['Path'], properties: { Path: { type: 'string' } }, additionalProperties: false } }];
    f.setScope('reference');
    const input: ExecuteInput = { targetRef: 'target', call: { kind: 'operation', name: 'export_snapshot', version: '1.0.0', managedOutput: { name: 'restored-building.3dm' } } };
    const identity = { taskId: 'task', callId: 'export' };
    const missing = value(await f.admission.prepare(context, identity, input));
    f.store.put('run', 'run', { principalId: context.principalId, projectId: context.projectId, run: { runId: 'run', conversationId: context.conversationId } });
    const filled = f.store.require<ExecutionRecord>('execution', createLedgerExecution(f.store, {} as never, 'run', context, missing, { ...resolved, generation: 4 })).submit;
    assert.ok(filled.operationOrCode.kind === 'operation');
    assert.equal(filled.operationOrCode.expectedGeneration, 4);
    const withoutOutput = await f.admission.prepare(context, identity, { ...input, call: {
      kind: 'operation', name: 'export_snapshot', version: '1.0.0', expectedGeneration: 1,
    } });
    const defaultOutput = value(withoutOutput).normalizedCommand as { call: { managedOutput: { name: string }; parameters: { Path: string } } };
    assert.deepEqual(defaultOutput.call.managedOutput, { name: 'result.3dm' });
    assert.equal(defaultOutput.call.parameters.Path, 'aimo-managed-output');
    const both = value(await f.admission.prepare(context, identity, { ...input, call: { ...input.call, expectedGeneration: 1, afterReceipt: 'predecessor' } }));
    assert.equal((both.normalizedCommand as { call: { expectedGeneration: number } }).call.expectedGeneration, 1);
    for (const basis of [{ expectedGeneration: 1 }, { afterReceipt: 'predecessor' }] as const) {
      const intent = value(await f.admission.prepare(context, identity, { ...input, call: { ...input.call, ...basis } }));
      const expected = 'expectedGeneration' in basis ? 1 : 7;
      assert.equal((intent.normalizedCommand as { call?: { expectedGeneration: number } }).call?.expectedGeneration, expected);
      assert.deepEqual((intent.normalizedCommand as { affectedTargets?: Array<{ write: boolean }> }).affectedTargets?.map(target => target.write), [false]);
      f.store.put('run', 'run', { principalId: context.principalId, projectId: context.projectId, run: { runId: 'run', conversationId: context.conversationId } });
      const executionId = createLedgerExecution(f.store, {} as never, 'run', context, intent, resolved);
      const submit = f.store.require<ExecutionRecord>('execution', executionId).submit;
      assert.deepEqual(submit.managedOutput, { name: 'restored-building.3dm' });
      assert.ok(submit.operationOrCode.kind === 'operation');
      assert.deepEqual(submit.operationOrCode.parameters, { Path: 'aimo-managed-output' });
      assert.equal(submit.operationOrCode.expectedGeneration, expected);
      assert.equal('managedOutput' in submit.operationOrCode, false);
      let allocations = 0;
      const path = 'D:\\managed\\restored-building.3dm';
      const adapter = new RouterAdapter('device', { status: async () => ({ State: 'Ready' }) } as never, {
        allocateOutput(name: string) { assert.equal(name, 'restored-building.3dm'); allocations++; return path; },
      } as never);
      adapter.discover = async () => ({ capabilities: resolved.catalog, targets: { deviceId: 'device', completeness: 'complete', observedAt: null,
        targets: [{ target: resolved.target, availability: 'Ready', displayName: 'Rhino', observation: { state: 'available', observedAt: null } }] } });
      const prepared = await adapter.prepare(submit, randomUUID());
      assert.equal(allocations, 1);
      assert.equal(prepared.managedOutputPath, path);
      assert.equal((prepared.request.parameters as { Path: string }).Path, path);
      assert.equal(prepared.request.expectedGeneration, expected);
    }
  } finally { resolved.catalog.operations = previous; await f.close(); }
});

test('capture managed-output refusals tell the caller to omit the binding and read the returned artifact', () => {
  const call = { kind: 'operation' as const, name: 'capture_viewport', version: '1.0.0', parameters: { Width: 800, Height: 600, Path: 'aimo-managed-output' } };
  for (const policy of [managedOutputError, connectorOutputError]) {
    const refusal = policy(call, resolved.target, { name: 'capture.png' });
    assert.equal(refusal?.code, 'managed_output_path_forbidden');
    assert.match(refusal?.message ?? '', /capture_viewport.*artifact/);
    assert.match(refusal?.message ?? '', /Omit managedOutput and Path/);
    assert.match(refusal?.message ?? '', /readPath/);
    assert.equal(policy({ ...call, parameters: { Width: 800, Height: 600 } }, resolved.target), undefined);
  }
  const refused = bindManagedOutput({ targetRef: 'target', call: { ...call, managedOutput: { name: 'capture.png' } } }, resolved.target);
  assert.ok(!refused.ok && refused.error.message.includes('Omit managedOutput and Path'));
});
