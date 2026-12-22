// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { guardCommitObserver } from '../../durable-host/src/runtime/projection.js';
/** Actual Durable scheduler, synthetic zero-latency model: measures runtime/queue overhead only. */
import assert from 'node:assert/strict';
import { fauxAssistantMessage, type FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { Reservations, WorkerResults } from '../src/documents.js';
import { defaultLimits } from '../src/limits.js';
import { fixture, context, packageOf } from './support.js';
import { workerServices } from '../../durable-host/src/workers.js';
const rows = [];
for (let repeat = 0; repeat < 5; repeat++) {
  const starts: number[] = [], ends: number[] = [];
  const respond: FauxResponseFactory = async () => { starts.push(performance.now()); const output = fauxAssistantMessage('exact frozen result'); ends.push(performance.now()); return output; };
  const f = await fixture({ services: { limits: { ...defaultLimits, concurrent: 1, perRun: 1 } }, response: Array.from({ length: 8 }, () => respond) });
  if (!process.argv.includes('--poll')) f.services.waitForCapacity = workerServices({ harness: f.harness, models: {} as never, runKey: () => 'run-1', authorize: () => true }).waitForCapacity;
  let maxRunning = 0;
  const unsubscribe = f.harness.observeCommits({ advance: guardCommitObserver(f.harness, publication => {
    for (const change of publication.changes) if (change.type === 'document' && change.kind === 'change' && change.record.kind === Reservations.definition.kind) {
      maxRunning = Math.max(maxRunning, Object.values(change.value.entries as Record<string, { state: string }>).filter(value => value.state === 'running').length);
    }
  }), end: () => {} });
  try {
    const started = performance.now();
    await f.delegate(Array.from({ length: 8 }, (_, i) => packageOf(String(i)))); f.harness.resume(); await f.conversation.waitForIdle(context);
    const elapsedMs = performance.now() - started;
    const tasks = (await f.storage.scanTasks({ kind: 'aimo.worker' }, 100, undefined, context)).items;
    assert.equal(tasks.length, 8); assert.ok(tasks.every(task => task.state.status === 'terminal' && task.state.outcome.status === 'completed'));
    assert.equal(maxRunning, 1); assert.equal(f.faux.state.callCount, 8);
    const results = Object.values((await f.harness.snapshot(WorkerResults, f.conversation.id, context))!.tasks);
    assert.ok(results.every(result => result.text === 'exact frozen result'));
    rows.push({ repeat, elapsedMs, modelCalls: f.faux.state.callCount, maxRunning, dispatchGapsMs: starts.slice(1).map((start, i) => start - ends[i]!), reports: results.map(result => [result.packageId, result.text]).sort() });
  } finally { unsubscribe.detach(); await f.harness.close(context); }
}
console.log(JSON.stringify({ scope: 'synthetic-real-Durable-queue-overhead', waitMode: process.argv.includes('--poll') ? 'poll' : 'host-capacity-port', model: 'faux-identical-output', fullGoalAccepted: false, rows }, null, 2));
