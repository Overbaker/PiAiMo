// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { performance } from 'node:perf_hooks';
import { executeTool } from '../src/tools/execute.js';
import { executionTool } from '../src/tools/execution.js';
import { fakeHost, openCore } from './helpers.js';

const input = { targetRef: 'target', call: { kind: 'operation', name: 'read', version: '1' } } as const;

test('P05 execute admits immediately while host work remains unresolved, without declarations or a repair gate', async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 999 }), async ordinal => {
    const host = fakeHost();
    let waits = 0;
    let identity: { taskId: string; callId: string } | undefined;
    host.admission.prepare = async (_context, call, args) => {
      identity = call;
      return { ok: true, value: { input: args, identity: call, identityKey: `key-${ordinal}`, commandDigest: 'digest', normalizedCommand: {} } };
    };
    host.admission.admit = async () => ({ ok: true, value: { executionId: `execution-${ordinal}`, targetRef: 'target', identityKey: `key-${ordinal}`, status: 'admitted' } });
    host.executions.wait = async () => { waits++; return new Promise(() => {}); };
    const f = await openCore(host);
    try {
      const started = performance.now();
      const result = await f.call('aimo_execute', input);
      assert.ok(performance.now() - started < 2000);
      assert.equal(JSON.parse(result.content.find(block => block.type === 'text')!.text).executionId, `execution-${ordinal}`);
      assert.equal(waits, 0); assert.ok(identity?.taskId); assert.equal(identity?.callId, 'call-1');
      assert.equal(executeTool(host).replay, 'safe'); assert.equal(executionTool(host).replay, 'safe');
    } finally { await f.close(); }
  }), { seed: 50504, numRuns: 20 });
});

test('execute returns generation refusals without admission and execution routes all four actions through L0', async () => {
  const host = fakeHost(); let admissions = 0;
  host.admission.prepare = async () => ({ ok: false, error: { code: 'generation_basis_missing', message: 'A write needs a generation basis.' } });
  host.admission.admit = async () => { admissions++; throw new Error('Refusal must not dispatch.'); };
  const f = await openCore(host);
  try {
    const result = await f.call('aimo_execute', input);
    assert.equal(result.isError, true); assert.equal(admissions, 0);
    const calls: string[] = [];
    host.executions.status = async () => { calls.push('status'); return { ok: true, value: {} }; };
    host.executions.wait = async (_context, ids, mode) => { calls.push(`wait:${mode}`); return { ok: true, value: { receipts: {}, pendingExecutionIds: ids } }; };
    host.executions.reconcile = async () => { calls.push('reconcile'); return { ok: true, value: {} }; };
    host.executions.cancel = async () => { calls.push('cancel'); return { ok: true, value: {} }; };
    for (const action of ['status', 'wait', 'reconcile', 'cancel']) await f.call('aimo_execution', { action, executionIds: ['execution'], ...(action === 'wait' ? { mode: 'any' } : {}) });
    assert.deepEqual(calls, ['status', 'wait:any', 'reconcile', 'cancel']);
  } finally { await f.close(); }
});
