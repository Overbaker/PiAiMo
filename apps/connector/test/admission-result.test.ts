// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { ConnectorEngine } from '../src/engine.js';
import { harness, submit } from './helpers.js';

for (const reason of ['expired', 'horizon', 'busy'] as const) test(`pre-dispatch ${reason} refusal is durable and never becomes a later dispatch`, async () => {
  const h = harness();
  try {
    const engine = reason === 'busy' ? new ConnectorEngine('device-one', h.journal, h.adapter, 0) : h.engine;
    const events: unknown[] = []; engine.onEvent = event => events.push(event);
    const input = await submit({ deadlineUtc: new Date(Date.now() + (reason === 'expired' ? -1000 : reason === 'horizon' ? 700_000 : 60_000)).toISOString() });
    const receipt = await engine.submit(input);
    assert.equal(receipt.dispatchState, 'terminal');
    const result = h.journal.get(input.executionId)!.result!;
    assert.equal(result.sourceEvidence, 'not_dispatched'); assert.equal(result.report, null);
    assert.equal(result.snapshot.resultCompleteness, 'complete');
    assert.equal(result.snapshot.error?.code, { expired: 'request_expired', horizon: 'deadline_horizon_exceeded', busy: 'connector_busy' }[reason]);
    assert.equal(result.snapshot.outcome, reason === 'expired' ? 'timed_out' : 'failed');
    assert.ok(events.some((event: any) => event.kind === 'execution.result'));
    // A replacement channel/engine with free capacity must not resurrect the rejected request.
    const restarted = new ConnectorEngine('device-one', h.journal, h.adapter);
    await restarted.recover(); await restarted.submit(input); await restarted.query(input.executionId); await restarted.drain();
    assert.equal(h.adapter.dispatched.length, 0);
    assert.deepEqual(h.journal.get(input.executionId)!.result, result);
  } finally { h.close(); }
});
