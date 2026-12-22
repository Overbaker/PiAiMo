// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fc from 'fast-check';
import { ReviewObligationsDoc, ReviewPlanDoc, verdictPasses, reviewUserAction } from '../src/index.js';
import { ctx, obligation, runtime } from './helpers.js';

it('R2: every stale binding and malformed verdict is unknown', () => {
  fc.assert(fc.property(fc.constantFrom('evidence', 'plan', 'target', 'execution', 'request', 'confidence', 'status', 'missing'), fc.integer({ min: 1, max: 100 }), (field, n) => {
    const value = obligation();
    if (field === 'evidence') value.verdict!.basis.evidenceIds = [`other@${n}`];
    if (field === 'plan') value.verdict!.basis.planRevision = n;
    if (field === 'target') value.verdict!.basis.targetIncarnation += n;
    if (field === 'execution') value.verdict!.basis.producingExecution += n;
    if (field === 'request') value.verdict!.requestId += n;
    if (field === 'confidence') value.verdict!.confidence = [NaN, Infinity, -1, 1.1, 0.84][n % 5]!;
    if (field === 'status') value.status = 'pending';
    if (field === 'missing') value.verdict = null;
    assert.equal(verdictPasses(value, 0), false);
  }), { seed: 4201, numRuns: 100 });
});

it('R2: direct and actual codemode dispatch apply the same gate, including aliases and waivers', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), fc.boolean(), async (inner, waived) => {
    const f = await runtime();
    try {
      const value = obligation(); value.verdict = null; value.status = 'pending'; await f.seed(value);
      const args = { summary: 'Done', deliverables: [], ...(waived ? { waive: [{ obligationId: 'appearance', reason: 'client accepted as is' }] } : {}) };
      const result = inner ? await f.call('codemode', { code: `const complete = tools['aimo_complete']; text(await complete(${JSON.stringify(args)}));` }) : await f.call('aimo_complete', args);
      assert.equal(result.isError, !waived);
      assert.equal(f.deliveries, waived ? 1 : 0);
      assert.equal(f.reviewer.state.callCount, 0);
      const current = (await f.harness.snapshot(ReviewObligationsDoc, f.root.id, ctx))!.obligations.appearance!;
      assert.equal(current.waiver?.reason, waived ? 'client accepted as is' : undefined);
    } finally { await f.close(); }
  }), { seed: 4202, numRuns: 8 });
});

it('R2: fresh verdict passes; replanning, replacing targets and changing evidence refuse completion', async () => {
  for (const change of ['none', 'plan', 'target', 'evidence', 'execution']) {
    const f = await runtime();
    try {
      await f.seed();
      if (change === 'plan') await f.root.commit(async tx => { (await tx.doc(ReviewPlanDoc, f.root.id)).revision++; }, ctx);
      if (change === 'target') f.replaceTarget();
      if (change === 'evidence' || change === 'execution') await f.root.commit(async tx => {
        const current = (await tx.doc(ReviewObligationsDoc, f.root.id)).obligations.appearance!;
        if (change === 'evidence') current.basis.evidenceIds = ['other@2']; else current.basis.producingExecution = 'other';
      }, ctx);
      const result = await f.call('aimo_complete', { summary: 'Done', deliverables: [] });
      assert.equal(result.isError, change !== 'none'); assert.equal(f.deliveries, change === 'none' ? 1 : 0);
    } finally { await f.close(); }
  }
});

it('R2: user action records a reason, rejects blank or unknown waivers, and has no core bypass', async () => {
  const f = await runtime();
  const core = await runtime(false);
  try {
    const value = obligation(); value.verdict = null; value.status = 'unknown'; await f.seed(value);
    await assert.rejects(reviewUserAction(f.harness, f.root.id, ctx, { kind: 'waive', actor: 'user:principal', waivers: [{ obligationId: 'appearance', reason: ' ' }] }), /nonempty/);
    await assert.rejects(reviewUserAction(f.harness, f.root.id, ctx, { kind: 'waive', actor: 'user:principal', waivers: [{ obligationId: 'missing', reason: 'accepted' }] }), /Unknown/);
    await assert.rejects(reviewUserAction(core.harness, core.root.id, ctx, { kind: 'read' }), /not selected/);
    const result = await reviewUserAction(f.harness, f.root.id, ctx, { kind: 'waive', actor: 'user:principal', waivers: [{ obligationId: 'appearance', reason: 'client accepted as is' }] });
    assert.equal(result.obligations[0]!.state, 'waived');
    assert.equal((await f.call('aimo_complete', { summary: 'Done', deliverables: [] })).isError, false);
    const waiver = (await f.harness.snapshot(ReviewObligationsDoc, f.root.id, ctx))!.obligations.appearance!.waiver!;
    assert.equal(waiver.actor, 'user:principal');
    await f.call('aimo_review', { action: 'plan', expectedRevision: 0 });
    assert.equal((await f.call('aimo_complete', { summary: 'Done', deliverables: [] })).isError, true);
  } finally { await f.close(); await core.close(); }
});

it('R2: changing a plan during delivery is caught by the wrapper commit fence', async () => {
  const f = await runtime();
  try {
    await f.seed();
    const complete = f.host.delivery.complete;
    f.host.delivery.complete = async (...args) => {
      await f.root.commit(async tx => { (await tx.doc(ReviewPlanDoc, f.root.id)).revision++; }, ctx);
      return complete(...args);
    };
    const result = await f.call('aimo_complete', { summary: 'Done', deliverables: [] });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.content), /Review changed/);
  } finally { await f.close(); }
});

it('R2: user projection marks replaced targets unknown so a reasoned waiver remains available', async () => {
  const f = await runtime();
  try {
    await f.seed();
    assert.equal((await reviewUserAction(f.harness, f.root.id, ctx, { kind: 'read' }, f.host)).obligations[0]!.state, 'pass');
    f.replaceTarget();
    assert.equal((await reviewUserAction(f.harness, f.root.id, ctx, { kind: 'read' }, f.host)).obligations[0]!.state, 'unknown');
  } finally { await f.close(); }
});
