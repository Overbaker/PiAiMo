// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { workerFusionFixtures, assertFusionEligible, fusedPackage, evaluateFusedReport } from '../worker-fusion-fixtures.mjs';
test('fusion retains every stage check and distinct heldout input; final-only or wrong intermediate cannot pass', () => {
  assert.equal(workerFusionFixtures.filter(value => value.split === 'heldout').length, 3);
  assert.equal(new Set(workerFusionFixtures.map(value => JSON.stringify(value.packages))).size, 4);
  for (const fixture of workerFusionFixtures) {
    assertFusionEligible(fixture); assert.equal(fusedPackage(fixture).dependsOn.length, 0);
    assert.ok(evaluateFusedReport(JSON.stringify({ stages: fixture.expected }), fixture).every(value => value.passed));
    assert.ok(evaluateFusedReport(JSON.stringify({ stages: { egress: fixture.expected.egress } }), fixture).every(value => !value.passed));
    const wrong = structuredClone(fixture.expected); wrong.occupancy.capacity++;
    assert.equal(evaluateFusedReport(JSON.stringify({ stages: wrong }), fixture).find(value => value.packageId === 'occupancy').passed, false);
    if (!fixture.expected.egress.accepted) {
      const falsePositive = structuredClone(fixture.expected); falsePositive.egress.accepted = true;
      assert.equal(evaluateFusedReport(JSON.stringify({ stages: falsePositive }), fixture).find(value => value.packageId === 'egress').passed, false);
    }
  }
});
test('fusion refuses side effects, tools, scope changes, external consumers/reads, approvals or missing stage contracts', () => {
  const fixture = workerFusionFixtures[0];
  for (const patch of [{ effects: 'host-write' }, { tools: ['bash'] }, { scope: ['other'] }, { inputRefs: ['external'] }, { externalIntermediateConsumers: ['ui-checkpoint'] }, { externalReadsBetweenStages: true }, { approvalBoundary: true }, { allStageChecksRequired: false }]) {
    assert.throws(() => assertFusionEligible({ ...fixture, contract: { ...fixture.contract, ...patch } }), /fusion_contract/);
  }
  assert.throws(() => assertFusionEligible({ ...fixture, expected: { egress: fixture.expected.egress } }), /fusion_incomplete/);
});
