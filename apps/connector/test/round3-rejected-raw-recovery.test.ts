// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConnectorEngine } from '../src/engine.js';
import { Journal } from '../src/journal.js';
import { RouterAdapter } from '../src/router.js';
import { RouterClient } from '../src/generated/router-client.js';
import { LocalRouterFixture, selector, targetInfo } from './round2-support.js';
import { FakeArtifacts, submit, success } from './helpers.js';

for (const rejected of ['unrelated-request', 'invalid-report'] as const) test(`rejected original ${rejected} remains evidence while original-run queries recover the terminal`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-rejected-raw-'));
  const filename = join(directory, 'journal.sqlite');
  const wire = await new LocalRouterFixture().start();
  const artifacts = new FakeArtifacts();
  let journal = new Journal(filename, 'test-identity', true);
  try {
    wire.wrongRequestId = rejected === 'unrelated-request';
    if (rejected === 'invalid-report') wire.resultFactory = () => ({ Ok: 'invalid', Reports: [] });
    const adapter = new RouterAdapter('device-one', new RouterClient(undefined, wire.path), artifacts);
    const engine = new ConnectorEngine('device-one', journal, adapter);
    const input = await submit({ target: selector, operationOrCode: { kind: 'sequence', onFailure: 'Abort', steps: [{ kind: 'operation', name: 'fixture_step', version: '1.0.0', parameters: {} }] } });
    await engine.submit(input); await engine.drain();
    const rejectedRow = journal.get(input.executionId)!;
    assert.equal(rejectedRow.snapshot.outcome, 'unknown');
    assert.equal(rejectedRow.result!.sourceEvidence, 'unresolved');
    assert.equal(artifacts.outputs.length, 0);
    const originalRunId = rejectedRow.snapshot.routerRunId!;
    const affectedId = randomUUID();
    wire.queryFactory = runId => ({ RunId: runId, State: 'Terminal', Report: {
      ...success(runId), Status: 'Failed', Success: false, ErrorCode: 'FixtureFailure', ErrorDetail: 'The original run wrote before failing.', TargetInfo: targetInfo(),
      Effects: { CreatedCount: 1, CreatedIds: [affectedId], CreatedIdsTruncated: false, DeletedCount: 0, DeletedIds: [], DeletedIdsTruncated: false },
    } });
    // A fresh engine must recover from the persisted evidence without sending another execution.
    journal.close(); journal = new Journal(filename, 'test-identity');
    const recovered = new ConnectorEngine('device-one', journal, adapter);
    await recovered.query(input.executionId);
    const saved = journal.get(input.executionId)!;
    assert.equal(wire.queries, 1);
    assert.equal(saved.snapshot.outcome, 'failed');
    assert.equal(saved.snapshot.resultCompleteness, 'incomplete');
    assert.equal(saved.result!.sourceEvidence, 'router_query');
    assert.equal(saved.result!.report!.code, 'FixtureFailure');
    assert.deepEqual(saved.result!.report!.effects!.createdIds, [affectedId]);
    assert.deepEqual(saved.raw, rejectedRow.raw);
    assert.deepEqual(saved.rawFrame, rejectedRow.rawFrame);
    assert.equal(saved.lastQuery!.RunId, originalRunId);
    assert.equal(artifacts.outputs.length, 0);
    await recovered.recover(); await recovered.submit(input); await recovered.drain();
    assert.equal(wire.executions, 1);
    assert.ok(wire.requests.filter(request => request.verb === 'GetRun').every(request => request.runId === originalRunId));
    assert.deepEqual(journal.get(input.executionId)!.rawFrame, rejectedRow.rawFrame);
  } finally { journal.close(); await wire.close(); rmSync(directory, { recursive: true, force: true }); }
});
