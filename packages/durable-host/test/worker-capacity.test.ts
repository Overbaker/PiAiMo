// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { workerServices } from '../src/workers.js';
import { fixture, context, packageOf } from '../../ext-aimo-workers/test/support.js';

test('host capacity wait cancellation removes its wait without aborting the running worker', { timeout: 10000 }, async () => {
  let release!: () => void, started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ response: [async () => { started(); await barrier; return fauxAssistantMessage('exact result'); }] });
  const port = workerServices({ harness: f.harness, models: {} as never, runKey: () => 'run-1', authorize: () => true });
  try {
    await f.delegate([packageOf('a')]); f.harness.resume(); await entered;
    const worker = (await f.storage.scanTasks({ kind: 'aimo.worker' }, 10, undefined, context)).items[0]!;
    const controller = new AbortController();
    const waiting = port.waitForCapacity!({ taskIds: [Number(worker.id)], timeoutMs: 10000, signal: controller.signal });
    controller.abort(); await assert.rejects(waiting);
    assert.equal((await f.harness.getTask(worker.id, context))!.abortRequested, false);
    release(); await f.conversation.waitForIdle(context);
    assert.equal((await f.harness.getTask(worker.id, context))!.state.status, 'terminal');
    // Already completed task is a wake hint, even when another ID is missing.
    await port.waitForCapacity!({ taskIds: [Number(worker.id), 9999999], timeoutMs: 10000, signal: new AbortController().signal });
    assert.equal(f.faux.state.callCount, 1);
  } finally { release(); await f.harness.close(context); }
});

test('host capacity fallback timer handles empty or missing task hints', async () => {
  const f = await fixture();
  const port = workerServices({ harness: f.harness, models: {} as never, runKey: () => 'run-1', authorize: () => true });
  try {
    await port.waitForCapacity!({ taskIds: [], timeoutMs: 1, signal: new AbortController().signal });
    await port.waitForCapacity!({ taskIds: [9999999], timeoutMs: 1, signal: new AbortController().signal });
  } finally { await f.harness.close(context); }
});
