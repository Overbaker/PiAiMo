// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { optionalCanvasAdvice, type CanvasIntentAdvisor } from '../src/design-canvas/intent-advisor.js';

const input = { intent: 'Use the site image as reference', resources: [{ resourceId: 'card-one', label: 'Site.png', actions: ['inspect', 'use_as_reference'] as const }] };

test('advice deadline returns even when a provider ignores cancellation', async () => {
  const hanging: CanvasIntentAdvisor = { advise: () => new Promise(() => {}) };
  const result = await Promise.race([
    optionalCanvasAdvice(hanging, input, { enabled: true, timeoutMs: 50 }),
    new Promise(resolve => setTimeout(() => resolve('deadline not enforced'), 300)),
  ]);
  assert.deepEqual(result, { fallback: 'timeout' });
});

test('disabled, unavailable, timeout and low-confidence advice leave deterministic actions untouched', async () => {
  let calls = 0;
  const advisor: CanvasIntentAdvisor = { advise: async () => { calls++; return { resourceId: 'card-one', action: 'use_as_reference', confidence: .5 }; } };
  assert.deepEqual(await optionalCanvasAdvice(advisor, input, { enabled: false }), { fallback: 'disabled' }); assert.equal(calls, 0);
  assert.deepEqual(await optionalCanvasAdvice(undefined, input, { enabled: true }), { fallback: 'unavailable' });
  assert.deepEqual(await optionalCanvasAdvice(advisor, input, { enabled: true, threshold: .85 }), { fallback: 'low_confidence' });
  const slow: CanvasIntentAdvisor = { advise: (_input, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })) };
  assert.deepEqual(await optionalCanvasAdvice(slow, input, { enabled: true, timeoutMs: 50 }), { fallback: 'timeout' });
  assert.deepEqual(input.resources[0]!.actions, ['inspect', 'use_as_reference']);
});

test('high-confidence advice can only name an existing resource and one of its already exposed actions', async () => {
  const valid: CanvasIntentAdvisor = { advise: async () => ({ resourceId: 'card-one', action: 'use_as_reference', confidence: .92, label: 'Use the site reference' }) };
  const result = await optionalCanvasAdvice(valid, input, { enabled: true });
  assert.equal(result.fallback, null); assert.deepEqual(result.suggestion, { resourceId: 'card-one', resourceLabel: 'Site.png', action: 'use_as_reference', confidence: .92, label: 'Use the site reference' });
  for (const candidate of [{ resourceId: 'foreign', action: 'inspect' as const, confidence: .99 }, { resourceId: 'card-one', action: 'request_edit' as const, confidence: .99 }]) {
    assert.deepEqual(await optionalCanvasAdvice({ advise: async () => candidate }, input, { enabled: true }), { fallback: 'invalid_candidate' });
  }
});
