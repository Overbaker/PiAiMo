// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { guardCommitObserver } from '../../durable-host/src/runtime/projection.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { Reservations, defaultLimits } from '../src/index.js';
import { fixture, context, packageOf } from './support.js';
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';

test('W3: concurrent admission, dependency failure and abort preserve running/queued limits and monotonically recorded usage', async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 3 }), fc.boolean(), async (running, queued, abort) => {
    const limits = { ...defaultLimits, concurrent: running, perRun: running, perPrincipal: running, perProvider: running, queued, perRunQueued: queued };
    const f = await fixture({ services: { limits }, response: Array.from({ length: 20 }, () => fauxAssistantMessage('spent')) });
    const usage = new Map<string, number>(); let maxRunning = 0, maxQueued = 0, violation: string | undefined;
    const unsubscribe = f.harness.observeCommits({ advance: guardCommitObserver(f.harness, publication => {
      for (const change of publication.changes) {
        if (change.type !== 'document' || change.kind !== 'change') continue;
        if (change.record.kind === 'aimo.worker_reservations') {
          const entries = Object.values(change.value.entries as Record<string, { state: string }>);
          const r = entries.filter(entry => entry.state === 'running').length, q = entries.filter(entry => entry.state === 'queued').length;
          maxRunning = Math.max(maxRunning, r); maxQueued = Math.max(maxQueued, q);
          if (r > running || q > queued) violation = JSON.stringify({ r, q, running, queued });
        }
        if (change.record.kind === 'pi.usage') {
          const total = Object.values(change.value.models as Record<string, { totalTokens: number }>).reduce((sum, value) => sum + value.totalTokens, 0), id = String(change.conversationId);
          if (total < (usage.get(id) ?? 0)) violation = 'usage decreased'; usage.set(id, total);
        }
      }
    }), end: () => {} });
    try {
      await Promise.all(Array.from({ length: 3 }, (_, index) => f.delegate(Array.from({ length: 4 }, (_, p) => packageOf('p' + p)), 'batch-' + index)));
      f.harness.resume();
      if (abort) await f.conversation.abort(context, { background: true }); else await f.conversation.waitForIdle(context);
      assert.equal(violation, undefined); assert.ok(maxRunning <= running); assert.ok(maxQueued <= queued);
      const reservations = (await f.harness.snapshot(Reservations, context))?.entries ?? {};
      const live = Object.values(reservations).filter(entry => ['queued', 'running'].includes(entry.state));
      assert.equal(live.length, 0, JSON.stringify(live));
      if (!abort) assert.ok([...usage.values()].some(value => value > 0));
    } finally { unsubscribe.detach(); await f.harness.close(context); }
  }), { numRuns: 12 });
});

test('W3: missing optional role refuses delegation without a supervisor or reservation', async () => {
  const f = await fixture({ services: { resolve: () => undefined } });
  try {
    await assert.rejects(f.delegate(), /worker_model_role_unavailable/);
    assert.equal((await f.storage.scanTasks({ kind: 'aimo.worker_supervisor' }, 100, undefined, context)).items.length, 0);
  } finally { await f.harness.close(context); }
});

test('W3: queue deadlines include dependency waits and task deadlines stop child work', async () => {
  const f = await fixture({ services: { limits: { ...defaultLimits, queueTimeoutMs: 10, taskTimeoutMs: 30 } },
    response: Array.from({ length: 3 }, () => async () => { await new Promise(resolve => setTimeout(resolve, 100)); return fauxAssistantMessage('late'); }) });
  try {
    await f.delegate([packageOf('first'), { ...packageOf('dependent'), dependsOn: ['first'] }]); f.harness.resume(); await f.conversation.waitForIdle(context);
    const tasks = (await f.storage.scanTasks({ kind: 'aimo.worker' }, 100, undefined, context)).items;
    assert.ok(tasks.every(task => task.state.status === 'terminal' && task.state.outcome.status === 'failed'));
    const dependent = tasks.find(task => (task.input as { package: { id: string } }).package.id === 'dependent')!;
    assert.equal((await f.storage.scanConversations({ ownerTaskId: dependent.id }, 100, undefined, context)).items.length, 0);
  } finally { await f.harness.close(context); }
});
