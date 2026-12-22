// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Journal } from '../src/journal.js';
import { RouterAdapter } from '../src/router.js';
import { RouterClient } from '../src/generated/router-client.js';
import { ConnectorEngine } from '../src/engine.js';
import { FakeArtifacts, deferred, harness, submit, success } from './helpers.js';
import { LocalRouterFixture, selector, targetInfo, within } from './round2-support.js';

test('ROUND2 Error/InvalidRequest after Compose admission is reconciled, never called not-dispatched', async () => {
  const wire = await new LocalRouterFixture().start(); const h = harness();
  try {
    wire.errorReply = { code: 'InvalidRequest', detail: 'Failure after a composed step.' };
    wire.queryFactory = runId => ({ RunId: runId, State: 'Terminal', Report: { ...success(runId), Status: 'Failed', Success: false, ErrorCode: 'InvalidRequest', ErrorDetail: 'Composed step failed.', TargetInfo: targetInfo(), Effects: { CreatedCount: 1, CreatedIds: [randomUUID()], CreatedIdsTruncated: false, DeletedCount: 0, DeletedIds: [], DeletedIdsTruncated: false } } });
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), new FakeArtifacts()));
    const input = await submit({ target: selector, operationOrCode: { kind: 'compose', action: 'ComponentScaffold', spec: { displayLabel: 'Fixture', summary: 'Fixture' } } });
    await engine.submit(input); await engine.drain(); await engine.query(input.executionId);
    const row = h.journal.get(input.executionId)!;
    assert.equal(row.result!.sourceEvidence, 'router_query'); assert.equal(row.snapshot.outcome, 'failed'); assert.equal(row.snapshot.resultCompleteness, 'incomplete');
    assert.equal(row.result!.report!.effects!.createdCount, 1); assert.equal(wire.executions, 1);
    await engine.submit(input); await engine.drain(); assert.equal(wire.executions, 1);
  } finally { h.close(); await wire.close(); }
});

test('ROUND2 unrelated response RequestId cannot claim a complete aggregate result', async () => {
  const wire = await new LocalRouterFixture().start(); const h = harness();
  try {
    wire.wrongRequestId = true;
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), new FakeArtifacts()));
    const input = await submit({ target: selector, operationOrCode: { kind: 'sequence', onFailure: 'Abort', steps: [{ kind: 'operation', name: 'fixture_step', version: '1.0.0', parameters: {} }] } });
    await engine.submit(input); await engine.drain();
    assert.equal(h.journal.get(input.executionId)!.snapshot.outcome, 'unknown'); assert.equal(wire.executions, 1);
  } finally { h.close(); await wire.close(); }
});

test('ROUND2 failed result delivery does not downgrade an already complete durable result', async () => {
  const h = harness();
  try {
    const input = await submit();
    h.engine.onEvent = event => { if (event.kind === 'execution.result') throw new Error('outgoing transport is closed'); };
    await h.engine.submit(input); await h.engine.drain();
    assert.equal(h.journal.get(input.executionId)!.snapshot.resultCompleteness, 'complete');
  } finally { h.close(); }
});

test('ROUND2 concurrent result recovery has one artifact publisher for the original execution', async () => {
  const h = harness();
  try {
    const input = await submit(); const row = h.journal.reserve(input).row;
    h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: { runId: row.snapshot.routerRunId } }, Date.now());
    h.journal.update(input.executionId, value => { value.raw = { ...success(row.snapshot.routerRunId), Payload: { result: 1 } }; });
    const gate = deferred<void>(); let publishers = 0;
    h.adapter.artifacts.upload = async () => { publishers++; await gate.promise; return { artifactId: 'recovered-artifact', version: 1 }; };
    const one = h.engine.query(input.executionId); const two = h.engine.query(input.executionId);
    await new Promise(resolve => setImmediate(resolve)); gate.resolve(); await within(Promise.all([one, two]));
    assert.equal(publishers, 1); assert.equal(h.adapter.dispatched.length, 0);
  } finally { h.close(); }
});

test('ROUND2 Sequence InputRequired remains an actual terminal outcome with its full steps retained', async () => {
  const wire = await new LocalRouterFixture().start(); const h = harness();
  try {
    wire.resultFactory = () => ({ Ok: false, CompletedSteps: 0, FailedStepIndex: 0, ErrorCode: '', ErrorDetail: '', Reports: [{ ...success(randomUUID()), Status: 'InputRequired', Success: false, InputRequest: { InputRequestId: randomUUID(), Question: 'Choose parameter' }, TargetInfo: targetInfo() }], Target: targetInfo() });
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), new FakeArtifacts()));
    const input = await submit({ target: selector, operationOrCode: { kind: 'sequence', onFailure: 'Abort', steps: [{ kind: 'operation', name: 'fixture_step', version: '1.0.0', parameters: {} }] } });
    await engine.submit(input); await engine.drain();
    const row = h.journal.get(input.executionId)!;
    assert.equal(row.snapshot.outcome, 'input_required'); assert.equal(row.snapshot.resultCompleteness, 'complete'); assert.deepEqual(row.raw, wire.lastResult);
  } finally { h.close(); await wire.close(); }
});

test('ROUND2 missing typed Compose body cannot be called complete even when Ok is true', async () => {
  const wire = await new LocalRouterFixture().start(); const h = harness();
  try {
    wire.resultFactory = () => ({ Ok: true, DisplayLabel: 'Missing body', OutputPath: '', Report: null, WireApplyReport: null, Target: null });
    const engine = new ConnectorEngine('device-one', h.journal, new RouterAdapter('device-one', new RouterClient(undefined, wire.path), new FakeArtifacts()));
    const input = await submit({ target: selector, operationOrCode: { kind: 'compose', action: 'ComponentScaffold', spec: { displayLabel: 'Fixture', summary: 'Fixture' } } });
    await engine.submit(input); await engine.drain();
    assert.equal(h.journal.get(input.executionId)!.snapshot.outcome, 'succeeded');
    assert.equal(h.journal.get(input.executionId)!.snapshot.resultCompleteness, 'incomplete');
  } finally { h.close(); await wire.close(); }
});
