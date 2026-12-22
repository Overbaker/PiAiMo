// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deferred, documentId, harness, hostId, submit, success } from './helpers.js';
import { within } from './round2-support.js';

const malformed = [
  ['CompileSucceeded', undefined], ['CompileSucceeded', null], ['CompileSucceeded', 'false'], ['CompileSucceeded', 0],
  ['Effects', undefined], ['Effects', false], ['Effects', 0], ['Effects', 'none'], ['Effects', []],
] as const;

for (const code of ['CompileFailed', 'InvalidOperationParameters']) for (const [key, value] of malformed) {
  test(`${code} cannot use ${key}=${JSON.stringify(value)} as proof of no document effects`, async () => {
    const h = harness();
    try {
      const input = await submit(code === 'CompileFailed' ? {
        target: { kind: 'host_selector', deviceId: 'device-one', hostInstanceId: hostId, targetKind: 'Grasshopper', scope: 'GhComponent', documentId, componentId: randomUUID() },
        operationOrCode: { kind: 'code', lane: 'GhCode', codeArtifactRef: { artifactId: 'candidate-code', version: 1 } },
      } : {});
      h.adapter.executeGate = deferred();
      await h.engine.submit(input);
      const runId = h.journal.get(input.executionId)!.snapshot.routerRunId!;
      const raw: Record<string, unknown> = { ...success(runId), Status: 'Failed', Success: false, ErrorCode: code };
      if (value === undefined) delete raw[key]; else raw[key] = value;
      h.adapter.executeGate.resolve(raw);
      await within(h.engine.drain());
      const original = h.journal.get(input.executionId)!;
      assert.equal(original.snapshot.outcome, 'unknown', 'missing or malformed facts never become safe failure evidence');
      assert.equal(original.result!.sourceEvidence, 'unresolved');
      assert.equal(original.result!.report, null);
      assert.deepEqual(original.raw, raw, 'retain the original frame body for reconciliation');
      await h.engine.submit(input);
      await within(h.engine.drain());
      assert.equal(h.adapter.dispatched.length, 1);

      const affected = randomUUID();
      const effects = { CreatedCount: 1, DeletedCount: 0, CreatedIds: [affected], DeletedIds: [], CreatedIdsTruncated: false, DeletedIdsTruncated: false };
      h.adapter.queryResult = { RunId: runId, State: 'Terminal', Report: { ...success(runId), Effects: effects } };
      await within(h.engine.query(input.executionId));
      const recovered = h.journal.get(input.executionId)!;
      assert.equal(recovered.snapshot.outcome, 'succeeded');
      assert.equal(recovered.snapshot.resultCompleteness, 'incomplete');
      assert.deepEqual(recovered.result!.report!.effects!.createdIds, [affected]);
      assert.deepEqual(recovered.raw, raw);
      assert.deepEqual(h.adapter.queried, [runId]);
      assert.equal(h.adapter.dispatched.length, 1, 'reconciliation never repeats the original execution');
    } finally { h.close(); }
  });
}

for (const compiled of [false, true]) test(`explicit compilation=${compiled} and null effects preserve the original failure facts`, async () => {
  const h = harness();
  try {
    h.adapter.executeGate = deferred();
    const input = await submit();
    await h.engine.submit(input);
    const runId = h.journal.get(input.executionId)!.snapshot.routerRunId!;
    h.adapter.executeGate.resolve({ ...success(runId), Status: 'Failed', Success: false, ErrorCode: 'CompileFailed', CompileSucceeded: compiled });
    await within(h.engine.drain());
    const row = h.journal.get(input.executionId)!;
    assert.equal(row.snapshot.outcome, 'failed');
    assert.equal(row.snapshot.resultCompleteness, 'complete');
    assert.equal(row.result!.sourceEvidence, 'router_response');
    assert.equal(row.result!.report!.compilation.succeeded, compiled);
    assert.equal(row.result!.report!.effects, null);
  } finally { h.close(); }
});
