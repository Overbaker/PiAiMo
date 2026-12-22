// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fc from 'fast-check';
import { ctx, runtime } from './helpers.js';

it('R1: installed advisory extension makes zero requests and no completion gate in core profiles', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), async seeded => {
    const f = await runtime(false);
    try {
      if (seeded) await f.seed();
      const agent = await f.root.agent(ctx);
      assert.ok(!agent.tools.some(tool => tool.name === 'aimo_review'));
      assert.ok(!agent.sections.some(section => section.key === 'aimo_advisory'));
      assert.equal((await f.call('aimo_complete', { summary: 'Core delivery', deliverables: [] })).isError, false);
      assert.equal(f.deliveries, 1);
      assert.equal(f.reviewer.state.callCount, 0);
    } finally { await f.close(); }
  }), { seed: 4101, numRuns: 6 });
});

it('R1: a recovered advisory task in a core-only conversation makes zero advisory requests', async () => {
  const { item, obligation } = await import('./helpers.js');
  const { createReviewTask, AdvisoryDoc } = await import('../src/index.js');
  const f = await runtime(false);
  try {
    const advice = item(); advice.trace = null; advice.status = 'pending';
    const review = obligation(); review.verdict = null; review.status = 'pending';
    await f.seed(review, advice);
    const taskId = await f.root.commit(tx => tx.createTask(createReviewTask(f.host), { requestId: advice.requestId }, { ownership: { kind: 'conversation' }, conversationId: f.root.id, background: true }), ctx);
    await f.harness.waitForTask(taskId, ctx);
    assert.equal(f.reviewer.state.callCount, 0);
    assert.equal((await f.harness.snapshot(AdvisoryDoc, f.root.id, ctx))!.items[advice.requestId]!.status, 'unknown');
  } finally { await f.close(); }
});
