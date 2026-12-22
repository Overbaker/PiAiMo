// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fc from 'fast-check';
import { Value } from 'typebox/value';
import { mergeObservedTargets, WriteExecuteInputSchema, type ObservedTarget } from '../src/index.js';

const target: ObservedTarget = { targetRef: 'target', incarnation: 'inc', generation: null, deviceId: 'device', host: 'Rhino', documentId: 'doc', displayName: 'Doc', profileKey: 'profile' };

it('newest known generation wins within the same incarnation including the 7-versus-2 regression', () => {
  assert.equal(mergeObservedTargets([{ ...target, generation: 7 }], [{ ...target, generation: 2 }])[0]!.generation, 7);
  fc.assert(fc.property(fc.option(fc.nat({ max: 1000 }), { nil: null }), fc.option(fc.nat({ max: 1000 }), { nil: null }), (a, b) => {
    const known = [a, b].filter((value): value is number => value !== null);
    const expected = known.length ? Math.max(...known) : null;
    for (const [left, right] of [[a, b], [b, a]]) {
      assert.equal(mergeObservedTargets([{ ...target, generation: left! }], [{ ...target, generation: right! }])[0]!.generation, expected);
    }
  }), { seed: 72002, numRuns: 100 });
  assert.throws(() => mergeObservedTargets([target], [{ ...target, incarnation: 'other' }]), /conflicting incarnations/);
});

it('unknown generation is retained explicitly and cannot be supplied as a write basis', () => {
  const observed = mergeObservedTargets([target], [target])[0]!;
  assert.equal(observed.generation, null);
  const call = { kind: 'operation', name: 'write', version: '1', parameters: {} };
  assert.equal(Value.Check(WriteExecuteInputSchema, { targetRef: observed.targetRef, call }), false);
  assert.equal(Value.Check(WriteExecuteInputSchema, { targetRef: observed.targetRef, call: { ...call, expectedGeneration: observed.generation } }), false);
});
