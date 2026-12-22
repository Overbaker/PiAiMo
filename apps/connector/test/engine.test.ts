// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { executionDigest, assertContract } from '@aimo/contracts/executor';
import { Journal } from '../src/journal.js';
import { ConnectorEngine } from '../src/engine.js';
import { harness, submit, deferred, FakeAdapter, success } from './helpers.js';

test('durable duplicate submission dispatches once and changed digest conflicts', async () => {
  const h = harness();
  try {
    const input = await submit();
    h.adapter.executeGate = deferred();
    const [first, second] = await Promise.all([h.engine.submit(input), h.engine.submit(input)]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(first.executionId, second.executionId);
    assert.equal(h.adapter.dispatched.length, 1);
    const stored = h.journal.get(input.executionId)!;
    assert.equal(stored.prepared!.request.runId, stored.snapshot.routerRunId);
    assert.equal(stored.prepared!.request.deadlineUtc, input.deadlineUtc);
    const changed = { ...input, agentId: 'changed-agent' }; changed.requestDigest = await executionDigest(changed);
    await assert.rejects(h.engine.submit(changed), /another immutable request/);
    h.adapter.executeGate.resolve(success(stored.snapshot.routerRunId));
    await h.engine.drain();
    assertContract('ExecutionResult', h.journal.get(input.executionId)!.result);
    await h.engine.submit(input, new Date(0).toISOString());
    assert.equal(h.adapter.dispatched.length, 1);
  } finally { h.close(); }
});

test('cancel before submit leaves a durable tombstone and never dispatches', async () => {
  const h = harness();
  try {
    const input = await submit();
    assert.equal((await h.engine.cancel(input.executionId)).disposition, 'suppressed');
    const receipt = await h.engine.submit(input);
    assert.equal(receipt.dispatchState, 'suppressed');
    await h.engine.drain();
    assert.equal(h.adapter.dispatched.length, 0);
    assert.equal(h.journal.get(input.executionId)!.result!.sourceEvidence, 'not_dispatched');
    assertContract('ExecutionResult', h.journal.get(input.executionId)!.result);
  } finally { h.close(); }
});

test('cancel during input preparation atomically suppresses dispatch', async () => {
  const h = harness();
  try {
    h.adapter.prepareGate = deferred();
    const input = await submit();
    await h.engine.submit(input);
    assert.equal((await h.engine.cancel(input.executionId)).disposition, 'suppressed');
    h.adapter.prepareGate.resolve();
    await h.engine.drain();
    assert.equal(h.adapter.dispatched.length, 0);
  } finally { h.close(); }
});

test('inflight cancellation overtakes long execution and ACK does not claim terminal or idle', async () => {
  const h = harness();
  try {
    h.adapter.executeGate = deferred();
    const input = await submit(); await h.engine.submit(input);
    await new Promise(resolve => setImmediate(resolve));
    const ack = await h.engine.cancel(input.executionId);
    assert.equal(ack.cancelState, 'acknowledged');
    assert.equal(h.adapter.cancelled[0], h.journal.get(input.executionId)!.snapshot.routerRunId);
    const before = h.journal.get(input.executionId)!.snapshot;
    assert.equal(before.outcome, 'unknown'); assert.equal(before.targetObservation.state, 'unknown');
    h.adapter.executeGate.resolve(success(before.routerRunId)); await h.engine.drain();
    assert.equal(h.journal.get(input.executionId)!.snapshot.outcome, 'succeeded');
  } finally { h.close(); }
});

test('crash after dispatch intent only queries original run, missing Router record stays unknown', async () => {
  const h = harness();
  const input = await submit();
  const row = h.journal.reserve(input).row;
  h.journal.beginDispatch(input.executionId, { verb: 'Execute', request: { runId: row.snapshot.routerRunId } }, Date.now());
  h.journal.close();
  const reopened = new Journal(join(h.directory, 'journal.sqlite'), 'test-identity');
  try {
    const adapter = new FakeAdapter(); const engine = new ConnectorEngine('device-one', reopened, adapter);
    await engine.recover();
    assert.deepEqual(adapter.queried, [row.snapshot.routerRunId]); assert.equal(adapter.dispatched.length, 0);
    const result = reopened.get(input.executionId)!.result!;
    assert.equal(result.sourceEvidence, 'unresolved'); assert.equal(result.snapshot.outcome, 'unknown'); assert.equal(result.report, null);
    await engine.submit(input); await engine.drain(); assert.equal(adapter.dispatched.length, 0);
  } finally { reopened.close(); rmSync(h.directory, { recursive: true, force: true }); }
});

test('GetRun terminal is explicitly incomplete; result ACK loss only resends recorded result', async () => {
  const h = harness();
  try {
    const input = await submit(); const row = h.journal.reserve(input).row;
    h.journal.beginDispatch(input.executionId, { verb: 'Sequence', request: { runId: row.snapshot.routerRunId } }, Date.now());
    h.adapter.queryResult = { RunId: row.snapshot.routerRunId, State: 'Terminal', Report: success(row.snapshot.routerRunId) };
    await h.engine.query(input.executionId);
    assert.equal(h.journal.get(input.executionId)!.result!.sourceEvidence, 'router_query');
    assert.equal(h.journal.get(input.executionId)!.snapshot.resultCompleteness, 'incomplete');
    const second = await submit(); await h.engine.submit(second); await h.engine.drain();
    const original = h.journal.get(second.executionId)!.result!;
    const received: unknown[] = []; h.engine.onEvent = event => received.push(event);
    await h.engine.query(second.executionId);
    assert.deepEqual(received[0], { kind: 'execution.result', payload: original });
    h.journal.acknowledge(second.executionId, original.snapshot.revision);
    h.journal.acknowledge(second.executionId, original.snapshot.revision);
    assert.equal(h.journal.unsettled().some(entry => entry.executionId === second.executionId), false);
    assert.equal(h.adapter.dispatched.length, 1);
  } finally { h.close(); }
});

test('expired command, tampered digest, wrong device, stale epoch and capacity refuse before dispatch', async () => {
  const h = harness(2);
  try {
    const expired = await submit({ deadlineUtc: new Date(Date.now() - 1).toISOString() });
    assert.equal((await h.engine.submit(expired)).dispatchState, 'terminal');
    assert.equal(h.journal.get(expired.executionId)!.result!.sourceEvidence, 'not_dispatched');
    assert.equal(h.journal.get(expired.executionId)!.snapshot.outcome, 'timed_out');
    const input = await submit();
    await assert.rejects(h.engine.submit({ ...input, requestDigest: 'sha256:' + 'a'.repeat(64) }), /digest/);
    await assert.rejects(h.engine.submit(await submit({ target: { kind: 'router_local', deviceId: 'another-device' } })), /another paired device/);
    await assert.rejects(h.engine.submit(input, undefined, () => false), /Connection changed/);
    await h.engine.submit(input); await h.engine.drain();
    await assert.rejects(h.engine.submit(await submit()), /capacity/);
    assert.equal(h.adapter.dispatched.length, 1);
    assert.throws(() => new Journal(join(h.directory, 'missing.sqlite'), 'test-identity'), /missing/);
    assert.throws(() => new Journal(join(h.directory, 'journal.sqlite'), 'wrong-identity'), /different pairing/);
  } finally { h.close(); }
});

test('successful raw result persists before failed upload; upload-only recovery preserves outcome', async () => {
  const h = harness();
  try {
    h.adapter.executeGate = deferred(); h.adapter.artifacts.failUpload = true;
    const input = await submit(); await h.engine.submit(input);
    h.adapter.executeGate.resolve({ ...success(h.journal.get(input.executionId)!.snapshot.routerRunId), Payload: { Count: 2, DocumentPath: 'C:\\secret\\document.3dm' } });
    await h.engine.drain();
    const before = h.journal.get(input.executionId)!;
    assert.ok(before.raw); assert.equal(before.snapshot.outcome, 'succeeded'); assert.equal(before.snapshot.resultCompleteness, 'incomplete');
    h.adapter.artifacts.failUpload = false; await h.engine.query(input.executionId);
    assert.equal(h.journal.get(input.executionId)!.snapshot.resultCompleteness, 'complete');
    assert.equal(h.adapter.dispatched.length, 1);
    assert.equal(h.adapter.artifacts.outputs[0]!.bytes.toString().includes('C:'), false);
  } finally { h.close(); }
});

test('a stale or contradictory Router report is retained locally and never published as success', async () => {
  const h = harness();
  try {
    h.adapter.executeGate = deferred(); const input = await submit(); await h.engine.submit(input);
    h.adapter.executeGate.resolve(success('00000000-0000-4000-8000-000000000001'));
    await h.engine.drain();
    const row = h.journal.get(input.executionId)!;
    assert.ok(row.raw); assert.equal(row.result!.sourceEvidence, 'unresolved'); assert.equal(row.snapshot.outcome, 'unknown'); assert.equal(row.result!.report, null);
  } finally { h.close(); }
});
