// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { HostResult } from '@aimo/host-api';
import { HostDeliveryService, type DeliverySource } from '../src/host/delivery-service.js';
import { context, interactionFixture } from './host-interaction-fixture.js';

const source: DeliverySource = { executions: async () => ({ ok: true, value: [] }), artifact: async () => { throw new Error('No artifact expected'); }, evidence: async () => undefined };
const input = { summary: 'Design report', deliverables: [] };

test('delivery cannot commit unresolved design conditions; study and legacy can still complete', async () => {
  const f = interactionFixture();
  let commits = 0;
  let verification: HostResult<void> = { ok: false, error: { code: 'evidence_missing', message: 'far: unknown; measure the accepted scope' } };
  const service = new HostDeliveryService(f.authority, f.gate, source, undefined, () => verification);
  try {
    assert.equal((await service.complete(context, input, async () => { commits++; })).ok, false);
    assert.equal(commits, 0);
    verification = { ok: true, value: undefined };
    assert.equal((await service.complete(context, input, async () => { commits++; })).ok, true);
    assert.equal(commits, 1);
  } finally { f.close(); }
});

test('design verification is checked after awaited evidence reads', async () => {
  const f = interactionFixture();
  let current = true, commits = 0;
  const changing: DeliverySource = { ...source, executions: async () => { await Promise.resolve(); current = false; return { ok: true, value: [] }; } };
  const service = new HostDeliveryService(f.authority, f.gate, changing, undefined, () => current ? { ok: true, value: undefined } : { ok: false, error: { code: 'evidence_missing', message: 'far: stale' } });
  try {
    const result = await service.complete(context, input, async () => { commits++; });
    assert.equal(result.ok, false);
    assert.equal(commits, 0);
  } finally { f.close(); }
});

test('guarded durable commit rechecks conditions at the actual write boundary', async () => {
  const f = interactionFixture();
  let current = true, writes = 0;
  const service = new HostDeliveryService(f.authority, f.gate, source, check => check, () => current ? { ok: true, value: undefined } : { ok: false, error: { code: 'evidence_missing', message: 'far: stale' } });
  try {
    await assert.rejects(service.complete(context, input, async (_delivery, commitContext) => {
      await Promise.resolve(); current = false;
      (commitContext as () => void)();
      writes++;
    }), /far: stale/);
    assert.equal(writes, 0);
  } finally { f.close(); }
});
