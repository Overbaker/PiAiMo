// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { observationFresh, StatusRefresh, StatusRequest } from '../src/status-refresh.js';

test('polling is bounded, pauses hidden, and never overlaps even when forced', async () => {
  let now = 0; let visible = true; let calls = 0; let release!: () => void;
  const poll = new StatusRefresh(async () => { calls++; await new Promise<void>(r => { release = r; }); }, () => visible, () => now);
  const first = poll.tick(); await poll.tick(true); assert.equal(calls, 1); release(); await first;
  now = 9999; await poll.tick(); assert.equal(calls, 1);
  visible = false; now = 20000; await poll.tick(true); assert.equal(calls, 1);
  visible = true; const resumed = poll.tick(true); assert.equal(calls, 2); release(); await resumed;
});

test('late A discovery and responses from an old project are rejected', () => {
  const requests = new StatusRequest(); let project = 'one';
  const a = requests.begin(() => project === 'one'); const b = requests.begin(() => project === 'one');
  assert.equal(a.signal.aborted, true); assert.equal(a.current(), false); assert.equal(b.current(), true);
  project = 'two'; assert.equal(b.current(), false);
});

test('freshness does not claim missing, invalid, future or expired observations are current', () => {
  const now = Date.parse('2026-09-08T12:00:00Z');
  assert.equal(observationFresh('2026-09-08T11:59:30Z', now), true);
  for (const value of [null, 'invalid', '2026-09-08T12:00:01Z', '2026-09-08T11:59:29Z']) assert.equal(observationFresh(value, now), false);
});
