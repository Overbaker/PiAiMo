// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { harness, submit, success } from './helpers.js';

for (const conflict of ['outcome', 'effects'] as const) test(`GetRun preserves a known incomplete terminal when later ${conflict} conflict`, async () => {
  const h = harness();
  try {
    const input = await submit(); const reserved = h.journal.reserve(input).row;
    const runId = reserved.snapshot.routerRunId!;
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: { runId } }, Date.now());
    const effects = { CreatedCount: 1, CreatedIds: [randomUUID()], CreatedIdsTruncated: false, DeletedCount: 0, DeletedIds: [], DeletedIdsTruncated: false };
    const original = { ...success(runId), Status: 'Failed', Success: false, ErrorCode: 'FixtureFailure', ErrorDetail: 'A prior step wrote before failing.', Effects: effects };
    h.adapter.queryResult = { RunId: runId, State: 'Terminal', Report: original };
    await h.engine.query(input.executionId);
    const before = h.journal.get(input.executionId)!;
    assert.equal(before.snapshot.outcome, 'failed'); assert.equal(before.snapshot.resultCompleteness, 'incomplete');
    h.adapter.queryResult = { RunId: runId, State: 'Terminal', Report: conflict === 'outcome' ? success(runId) : { ...original, Effects: { ...effects, CreatedCount: 2, CreatedIds: [...effects.CreatedIds, randomUUID()] } } };
    await h.engine.query(input.executionId);
    const after = h.journal.get(input.executionId)!;
    assert.equal(after.snapshot.outcome, 'failed'); assert.equal(after.snapshot.resultCompleteness, 'incomplete');
    assert.deepEqual(after.result!.report, before.result!.report);
    assert.deepEqual(after.lastQuery, h.adapter.queryResult);
    assert.equal(after.snapshot.error!.code, 'terminal_conflict');
    assert.equal(after.snapshot.error!.retryPolicy, 'reconcile_first');
    await h.engine.submit(input); await h.engine.drain(); assert.equal(h.adapter.dispatched.length, 0);
  } finally { h.close(); }
});
