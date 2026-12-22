// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { context, interactionFixture, value } from './host-interaction-fixture.js';

test('P13: accepted executable scope stays inside observed targets and the approval matrix', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom('ask' as const, 'yolo' as const), fc.array(fc.record({
    target: fc.integer({ min: 0, max: 7 }), role: fc.constantFrom('reference' as const, 'output' as const, 'editable' as const),
    observed: fc.boolean(), created: fc.boolean(), remove: fc.boolean(), accept: fc.boolean(),
  }), { maxLength: 18 }), async (mode, actions) => {
    const f = interactionFixture(); f.setMode(mode);
    try {
      for (const action of actions) {
        const ref = f.refs[action.target]!;
        if (action.observed) f.observed.add(ref);
        if (action.created) f.created.add(ref);
        const before = value(await f.scope.read(context));
        const prior = before.entries.find(entry => entry.targetRef === ref);
        const reduction = action.remove || !!prior && (action.role === 'reference' || action.role === prior.role);
        const result = await f.scope.propose(context, { expectedRevision: before.revision, changes: [{ targetRef: ref, role: action.role, op: action.remove ? 'remove' : 'add' }] });
        if (!result.ok) { assert.equal(result.error.code, 'target_unknown'); assert.ok(!reduction && !f.observed.has(ref) && !f.created.has(ref)); continue; }
        const automatic = reduction || mode === 'yolo';
        assert.equal(result.value.result.decision, automatic ? 'accepted' : 'pending_user');
        if (!automatic) value(await f.scope.apply(context, { proposalId: result.value.proposalId, expectedRevision: result.value.expectedRevision, decision: action.accept ? 'accepted' : 'rejected' }));
        for (const entry of value(await f.scope.read(context)).entries) assert.ok(f.observed.has(entry.targetRef) || f.created.has(entry.targetRef));
      }
    } finally { f.close(); }
  }), { seed: 5613, numRuns: 80 });
});

test('scope reductions apply immediately even when the same proposal expands scope', async () => {
  const f = interactionFixture();
  try {
    f.setMode('yolo'); f.observed.add(f.refs[0]!); f.created.add(f.refs[0]!); f.observed.add(f.refs[1]!);
    value(await f.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef: f.refs[0]!, role: 'editable', op: 'add' }] }));
    f.setMode('ask');
    const proposal = value(await f.scope.propose(context, { expectedRevision: 1, changes: [
      { targetRef: f.refs[0]!, role: 'editable', op: 'remove' }, { targetRef: f.refs[1]!, role: 'editable', op: 'add' },
    ] }));
    assert.equal(proposal.result.decision, 'pending_user'); assert.deepEqual(proposal.result.entries, []);
    assert.equal(proposal.expectedRevision, 2);
    value(await f.scope.apply(context, { proposalId: proposal.proposalId, expectedRevision: 2, decision: 'rejected' }));
    assert.deepEqual(value(await f.scope.read(context)).entries, []);
  } finally { f.close(); }
});

test('scope rejects stale revisions and a pending expansion after its target leaves observation', async () => {
  const f = interactionFixture();
  try {
    f.observed.add(f.refs[0]!);
    const proposal = value(await f.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef: f.refs[0]!, role: 'editable', op: 'add' }] }));
    f.observed.clear();
    const refused = await f.scope.apply(context, { proposalId: proposal.proposalId, expectedRevision: 0, decision: 'accepted' });
    assert.equal(refused.ok, false); if (!refused.ok) assert.equal(refused.error.code, 'target_unknown');
    value(await f.scope.propose(context, { expectedRevision: 0, changes: [] }));
    const stale = await f.scope.propose(context, { expectedRevision: 0, changes: [] });
    assert.equal(stale.ok, false); if (!stale.ok) assert.equal(stale.error.code, 'scope_stale');
  } finally { f.close(); }
});

test('an offline or revoked device never blocks an immediate scope reduction', async () => {
  const f = interactionFixture();
  try {
    f.setMode('yolo'); f.created.add(f.refs[0]!);
    value(await f.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef: f.refs[0]!, role: 'editable', op: 'add' }] }));
    f.targets.clear(); f.created.clear(); f.observed.clear(); f.setReductionFailure();
    f.authority.device = () => ({ ok: false, error: { code: 'unauthorized', message: 'Device access revoked' } });
    const reduced = value(await f.scope.propose(context, { expectedRevision: 1, changes: [{ targetRef: f.refs[0]!, role: 'reference', op: 'add' }] }));
    assert.equal(reduced.result.decision, 'accepted'); assert.equal(reduced.result.entries[0]!.role, 'reference');
    value(await f.scope.propose(context, { expectedRevision: 2, changes: [{ targetRef: f.refs[0]!, role: 'reference', op: 'remove' }] }));
    assert.deepEqual(value(await f.scope.read(context)).entries, []);
  } finally { f.close(); }
});

test('rejecting a pending scope expansion does not resolve or authorize an offline target', async () => {
  const f = interactionFixture();
  try {
    f.observed.add(f.refs[0]!);
    const proposal = value(await f.scope.propose(context, { expectedRevision: 0,
      changes: [{ targetRef: f.refs[0]!, role: 'editable', op: 'add' }] }));
    assert.equal(proposal.result.decision, 'pending_user');
    f.observed.clear(); f.targets.clear();
    f.authority.device = () => { assert.fail('Rejected targets require no device authorization'); };
    const rejected = value(await f.scope.apply(context, { proposalId: proposal.proposalId,
      expectedRevision: proposal.expectedRevision, decision: 'rejected' }));
    assert.equal(rejected.decision, 'rejected');
    assert.deepEqual(rejected.entries, []);
  } finally { f.close(); }
});
