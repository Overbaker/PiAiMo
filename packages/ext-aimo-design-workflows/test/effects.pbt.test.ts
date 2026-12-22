// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { WorkflowRunsDoc } from '../src/index.js';
import { context, fixture, frozenOf, nodeOf } from './support.js';
for (const boundary of ['allocation', 'dispatch', 'receipt'] as const) test('T1: restart at ' + boundary + ' reconciles its original identity', async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 3 }), async restarts => {
    let f = await fixture();
    try {
      f.state.crash = boundary; const reached = new Promise<void>(resolve => { f.state.reached = resolve; });
      await f.runtime.start(frozenOf([nodeOf('a', 'A', true), nodeOf('b', 'A', true, ['a'])]), 'request'); await reached;
      const { storage, state } = f; await f.harness.close(context); state.crash = undefined;
      for (let i = 0; i < restarts; i++) { f = await fixture({ storage, state }); if (i + 1 < restarts) await f.harness.close(context); }
      if (boundary === 'allocation') { const execution = [...state.executions.values()][0]!; execution.receipt = { receiptId: execution.executionId + ':receipt', outcome: 'succeeded', generation: 1, artifacts: [], report: {} }; state.generations.set('A', 1); }
      f.harness.resume(); await f.conversation.waitForIdle(context);
      assert.equal(state.executions.size, 2); assert.equal(state.admitted.filter(id => id === 'workflow:a').length, boundary === 'allocation' ? 0 : 1); assert.equal(state.admitted.filter(id => id === 'workflow:b').length, 1); assert.equal((await f.harness.snapshot(WorkflowRunsDoc, f.conversation.id, context))!.runs['run-1']!.state, 'completed');
    } finally { await f.harness.close(context); }
  }), { numRuns: 3 });
});
test('T1: abort retains an effect and prevents its dependent', async () => {
  const f = await fixture(); f.state.held = true; const reached = new Promise<void>(resolve => { f.state.reached = resolve; });
  try { const id = await f.runtime.start(frozenOf([nodeOf('a', 'A', true), nodeOf('b', 'A', true, ['a'])]), 'request'); await reached; await f.harness.abortTask(id as never, context); await f.conversation.waitForIdle(context); const state = (await f.harness.snapshot(WorkflowRunsDoc, f.conversation.id, context))!.runs['run-1']!; assert.equal(state.state, 'aborted'); assert.equal(f.state.executions.size, 1); assert.deepEqual(f.state.admitted, ['workflow:a']); assert.ok(Object.values(state.nodes).some(node => node.executionId === [...f.state.executions.values()][0]!.executionId)); }
  finally { await f.harness.close(context); }
});
