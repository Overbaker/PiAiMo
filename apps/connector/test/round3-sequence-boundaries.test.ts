// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ConnectorEngine } from '../src/engine.js';
import { RouterAdapter } from '../src/router.js';
import { RouterClient } from '../src/generated/router-client.js';
import { LocalRouterFixture, selector, targetInfo } from './round2-support.js';
import { FakeArtifacts, harness, submit, success } from './helpers.js';

const passed = () => ({ ...success(randomUUID()), TargetInfo: targetInfo() });
const failed = () => ({ ...passed(), Status: 'Failed', Success: false, ErrorCode: 'FixtureFailure', ErrorDetail: 'Fixture step failed.' });

const cases = [
  { name: 'out-of-range failure index', index: 99, reports: [], complete: false },
  { name: 'invalid negative failure index', index: -2, reports: [], complete: false },
  { name: 'missing already-executed prefix', index: 2, reports: [passed()], complete: false },
  { name: 'reports after the Abort failure', index: 0, reports: [failed(), passed()], complete: false },
  { name: 'failure inside the supposedly successful prefix', index: 2, reports: [passed(), failed(), failed()], complete: false },
  { name: 'preflight failure with no step reports', index: -1, reports: [], complete: true },
  { name: 'failure before a step report exists', index: 2, reports: [passed(), passed()], complete: true },
  { name: 'failed terminal after successful prefix', index: 2, reports: [passed(), passed(), failed()], complete: true },
];

for (const scenario of cases) test(`Sequence completeness: ${scenario.name}`, async () => {
  const wire = await new LocalRouterFixture().start(); const h = harness();
  try {
    wire.resultFactory = () => ({ Ok: false, CompletedSteps: scenario.reports.filter(report => report.Success).length, FailedStepIndex: scenario.index, ErrorCode: 'FixtureFailure', ErrorDetail: 'Fixture step failed.', Reports: scenario.reports, Target: targetInfo() });
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), new FakeArtifacts()));
    const input = await submit({ target: selector, operationOrCode: { kind: 'sequence', onFailure: 'Abort', steps: Array.from({ length: 3 }, () => ({ kind: 'operation' as const, name: 'fixture_step', version: '1.0.0', parameters: {} })) } });
    await engine.submit(input); await engine.drain();
    const row = h.journal.get(input.executionId)!;
    assert.equal(row.snapshot.outcome, 'failed');
    assert.equal(row.snapshot.resultCompleteness, scenario.complete ? 'complete' : 'incomplete');
    assert.deepEqual(row.raw, wire.lastResult);
    await engine.submit(input); await engine.drain(); assert.equal(wire.executions, 1);
  } finally { h.close(); await wire.close(); }
});
