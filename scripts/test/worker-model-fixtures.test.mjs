// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateWorkerReport, workerModelFixtures } from '../worker-model-fixtures.mjs';
test('worker comparison checks exact semantic output, negative constraints and all predecessor identities', () => {
  for (const fixture of workerModelFixtures) for (const value of Object.values(fixture.expected)) {
    assert.equal(evaluateWorkerReport(JSON.stringify(value), value), true);
    assert.equal(evaluateWorkerReport(JSON.stringify({ ...value, unexpected: true }), value), false);
    assert.equal(evaluateWorkerReport('{}', value), false);
  }
  const rejected = workerModelFixtures[2].expected.egress;
  assert.equal(evaluateWorkerReport(JSON.stringify({ ...rejected, accepted: true }), rejected), false);
  assert.equal(evaluateWorkerReport(JSON.stringify({ ...rejected, sourcePackageId: 'other' }), rejected), false);
  assert.equal(evaluateWorkerReport('```json\n' + JSON.stringify(rejected) + '\n```', rejected), false);
});
