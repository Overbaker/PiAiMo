// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryPolicy, remainingLocalDeadline } from '../src/durable/delivery-policy.js';
import type { Run } from '@aimo/contracts';

test('profiles freeze total elapsed time and children cannot reset their parent deadline', () => {
  const admittedAt = '2026-10-21T00:00:00.000Z', start = Date.parse(admittedAt);
  assert.equal(deliveryPolicy(undefined, admittedAt).objectiveMs, 1_800_000);
  const policy = deliveryPolicy('short', admittedAt);
  const run = { acceptedAt: admittedAt, frozenInput: {}, deliveryPolicy: policy, phase: 'running', outcome: null } as Run;
  assert.equal(remainingLocalDeadline(run, start + 599_999), '2026-10-21T00:10:00.000Z');
  assert.throws(() => remainingLocalDeadline(run, start + 600_000), /expired/);
  assert.equal(run.phase, 'running'); assert.equal(run.outcome, null);
  assert.throws(() => deliveryPolicy('long', ''), /original task admission time/);
});

test('guidance and recalled multi-block context retain canonical transcript lookup text', async () => {
  const { withDeliveryPolicy } = await import('../src/durable/delivery-policy.js');
  const { messageText } = await import('@aimo/durable-host');
  const content = [{ type: 'text' as const, text: 'request metadata' }, { type: 'image' as const, data: 'aA==', mimeType: 'image/png' }, { type: 'text' as const, text: 'authorized recalled experience' }];
  const result = withDeliveryPolicy({ content, text: 'noncanonical presentation text', frozenInput: {} as never, artifactRefs: [] }, deliveryPolicy('short', '2026-10-21T00:00:00.000Z'));
  assert.equal(result.text, messageText(result.content));
  assert.match(result.text, /authorized recalled experience/);
  assert.equal((result.content as typeof content).filter(block => block.type === 'image').length, 1);
});
