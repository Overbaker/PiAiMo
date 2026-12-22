// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Behavior cases ported from pi-subagents abortable.test.ts / usage.test.ts / agent-runner.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { abortable } from '../src/vendor/abortable.js';
import { addUsage, PendingUsagePool, getLifetimeTotal } from '../src/vendor/usage.js';
import { finalTurnError, getLastAssistantText } from '../src/pi/session-output.js';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { createStructuredCapture, createStructuredOutputTool, structuredRetryPrompt } from '../src/pi/structured-output.js';

test('upstream #159: cancelling wait absorbs late failure and removes listeners without cancelling work', async () => {
  const controller = new AbortController(); let rejectWork!: (error: Error) => void;
  const work = new Promise<void>((_resolve, reject) => { rejectWork = reject; });
  const wait = abortable(work, controller.signal); assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
  controller.abort(new Error('wait cancelled')); await assert.rejects(wait, /wait cancelled/);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  rejectWork(new Error('late child failure')); await new Promise(resolve => setTimeout(resolve, 10));
});
test('upstream usage accounting survives compaction and drains each delta once', () => {
  const usage = { input: 100, output: 200, cacheWrite: 50, cacheRead: 500000 };
  assert.equal(getLifetimeTotal(usage), 350);
  addUsage(usage, { input: 10, output: 20, cacheWrite: 5, cacheRead: 100 });
  assert.equal(getLifetimeTotal(usage), 385);
  const pool = new PendingUsagePool(); pool.add(usage);
  assert.equal(pool.drain()!.totalTokens, 500485); assert.equal(pool.drain(), undefined);
});
test('upstream #144: failed current invocation never inherits a previous response', () => {
  const old = { role: 'assistant', content: [{ type: 'text', text: 'old success' }], stopReason: 'stop' };
  const failed = { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'failed now' };
  const session = { messages: [old, failed] } as unknown as AgentSession;
  assert.equal(getLastAssistantText(session, 1), ''); assert.equal(finalTurnError(session, 1), 'failed now');
  assert.equal(getLastAssistantText(session, 2), ''); assert.equal(finalTurnError(session, 2), undefined);
});

test('upstream structured capture validates a payload and distinguishes missing versus invalid output', async () => {
  const capture = createStructuredCapture();
  assert.match(structuredRetryPrompt(capture), /did not call/);
  const tool = createStructuredOutputTool({ schema: { type: 'object' }, check: value => (value as { answer?: string }).answer ? true : 'answer is required' }, capture);
  const invalid = await tool.execute('one', {}, new AbortController().signal, undefined, {} as never);
  assert.equal(invalid.isError, true); assert.equal(capture.json, undefined);
  assert.match(structuredRetryPrompt(capture), /answer is required/);
  await tool.execute('two', { answer: 'verified shape' }, new AbortController().signal, undefined, {} as never);
  assert.deepEqual(JSON.parse(capture.json!), { answer: 'verified shape' });
});
