// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { assertContract, type ExecutionProgressEvent } from '@aimo/contracts';
import type { ExecutionProgress, HostContext } from '@aimo/host-api';
import { HostProgressService, type ProgressExecution, type ProgressExecutionSource } from '../src/host/progress-service.js';
import { readProgress } from '../src/host/progress-state.js';
import { conversationId, projectionFixture, timestamp } from '../../../packages/durable-host/test/durable-projector-fixture.js';

const context: HostContext = { tenant: 'tenant', projectId: 'project', principalId: 'principal', conversationId };
const stages = ['admitted', 'dispatched', 'running', 'returning', 'succeeded', 'failed', 'cancelled', 'timed_out', 'unknown'] as const;
const stageRank = (stage: ExecutionProgress['stage']) => Math.min(stages.indexOf(stage), 4);
function progress(stage: ExecutionProgress['stage'] = 'admitted', time = timestamp, elapsedMs = 0, uiThread: ExecutionProgress['uiThread'] = 'unknown'): ExecutionProgress {
  return { stage, elapsedMs, lastObservedAt: new Date(time).toISOString(), uiThread };
}
function execution(value = progress()): ProgressExecution {
  return { executionId: 'execution', context, admittedAt: timestamp, progress: value };
}

test('P09: 10-second heartbeats append UI events without subscribers or model turns and restart keeps sequence and elapsed time', async () => {
  const f = projectionFixture();
  let time = timestamp;
  let scheduled: (() => void) | undefined;
  let timerStopped = false;
  const source: ProgressExecutionSource = { running: async () => [execution()], read: async () => ({ ok: true, value: execution() }) };
  let pipeline = new HostProgressService(f.eventStore, source, {
    clock: () => time, schedule: (tick, interval) => {
      assert.equal(interval, 10_000); scheduled = tick; return () => { timerStopped = true; };
    },
  });
  try {
    await pipeline.start();
    for (let index = 1; index <= 3; index++) {
      time += 10_000; scheduled!(); await pipeline.tick();
    }
    await pipeline.stop(); assert.equal(timerStopped, true);
    await f.restart();
    time -= 5_000;
    pipeline = new HostProgressService(f.eventStore, source, { clock: () => time });
    await pipeline.tick();
    time += 15_000; await pipeline.tick();
    const events = f.store.replay(conversationId, 0) as ExecutionProgressEvent[];
    assert.deepEqual(events.map(event => event.payload.elapsedMs), [0, 10_000, 20_000, 30_000, 40_000]);
    assert.deepEqual(events.map(event => event.eventId), [1, 2, 3, 4, 5].map(sequence => `execution:p:${sequence}`));
    assert.ok(events.every(event => event.type === 'execution.progress'));
    assert.ok(events.every(event => event.payload.lastObservedAt === new Date(timestamp).toISOString()));
    for (const event of events) assertContract('ProductEvent', event);
    const status = await pipeline.status(context, ['execution']);
    assert.ok(status.ok); if (status.ok) assert.equal(status.value.execution!.elapsedMs, 40_000);
  } finally { await pipeline.stop(); await f.close(); }
});

test('P09: late and duplicate observations cannot regress stage, elapsed, observation time or UI-thread state', async () => {
  const f = projectionFixture();
  const source: ProgressExecutionSource = { running: async () => [], read: async () => ({ ok: true, value: execution() }) };
  const pipeline = new HostProgressService(f.eventStore, source, { clock: () => timestamp });
  try {
    await pipeline.observe(execution(progress('running', timestamp + 20_000, 20_000, 'busy')));
    const late = await pipeline.observe(execution(progress('dispatched', timestamp + 10_000, 10_000, 'idle')));
    assert.deepEqual(late, progress('running', timestamp + 20_000, 20_000, 'busy'));
    assert.equal(f.store.cursor(conversationId), 1);
    await pipeline.observe(execution(progress('returning', timestamp + 30_000, 30_000, 'idle')));
    const terminal = await pipeline.observe(execution(progress('succeeded', timestamp + 40_000, 40_000, 'idle')));
    await pipeline.observe(execution(progress('failed', timestamp + 50_000, 50_000, 'busy')));
    assert.deepEqual(readProgress(f.store.db, 'execution')!.progress, terminal);
    assert.equal(f.store.cursor(conversationId), 3);
  } finally { await pipeline.stop(); await f.close(); }
});

test('progress event and persisted sequence roll back together and notify only committed state', async () => {
  const f = projectionFixture();
  const source: ProgressExecutionSource = { running: async () => [], read: async () => ({ ok: true, value: execution() }) };
  const pipeline = new HostProgressService(f.eventStore, source, { clock: () => timestamp });
  try {
    f.store.db.exec(`CREATE TRIGGER progress_crash BEFORE INSERT ON host_execution_progress
      BEGIN SELECT RAISE(ABORT, 'injected crash'); END`);
    await assert.rejects(pipeline.observe(execution()), /injected crash/);
    assert.equal(f.store.cursor(conversationId), 0); assert.equal(readProgress(f.store.db, 'execution'), undefined);
    f.store.db.exec('DROP TRIGGER progress_crash');
    const notifications: number[] = [];
    f.store.events.on(conversationId, event => {
      assert.equal(f.store.db.isTransaction, false);
      assert.equal(readProgress(f.store.db, 'execution')!.sequence, 1);
      notifications.push(event.sequence);
    });
    await pipeline.observe(execution());
    assert.deepEqual(notifications, [1]); assert.equal(f.store.replay(conversationId, 0)[0]!.eventId, 'execution:p:1');
  } finally { await pipeline.stop(); await f.close(); }
});

test('HostApi.progress.subscribe checks the whole request, rechecks revocation and releases aborted subscriptions', async () => {
  const f = projectionFixture();
  let allowed = true;
  const source: ProgressExecutionSource = {
    running: async () => [],
    read: async (ctx, id) => allowed && ctx.tenant === context.tenant && id === 'execution'
      ? { ok: true, value: execution() }
      : { ok: false, error: { code: 'unauthorized', message: 'Denied' } },
  };
  const pipeline = new HostProgressService(f.eventStore, source, { clock: () => timestamp });
  try {
    const received: ExecutionProgress[] = [];
    assert.equal((await pipeline.subscribe(context, ['execution', 'foreign'], (_id, value) => received.push(value))).ok, false);
    assert.equal(f.store.cursor(conversationId), 0); assert.equal(received.length, 0);
    const abort = new AbortController();
    const subscribed = await pipeline.subscribe({ ...context, signal: abort.signal }, ['execution'], (_id, value) => received.push(value));
    assert.ok(subscribed.ok); assert.equal(received.length, 1);
    await pipeline.observe(execution(progress('running', timestamp + 1, 1, 'busy')));
    assert.equal(received.length, 2);
    received[1]!.elapsedMs = -100;
    assert.equal(readProgress(f.store.db, 'execution')!.progress.elapsedMs, 1);
    abort.abort(); await pipeline.observe(execution(progress('returning', timestamp + 2, 2, 'idle')));
    assert.equal(received.length, 2);
    await pipeline.subscribe(context, ['execution'], (_id, value) => received.push(value));
    assert.equal(received.length, 3);
    allowed = false; await pipeline.observe(execution(progress('succeeded', timestamp + 3, 3, 'idle')));
    assert.equal(received.length, 3);
    assert.equal((await pipeline.status(context, ['execution'])).ok, false);
    assert.equal((await pipeline.subscribe({ ...context, tenant: 'foreign' }, ['execution'], () => {})).ok, false);
  } finally { await pipeline.stop(); await f.close(); }
});

test('P09 property: reordered frames, duplicate observations, clock regression and restarts preserve monotonic progress', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.record({ stage: fc.constantFrom(...stages),
    elapsed: fc.integer({ min: 0, max: 100_000 }), observed: fc.integer({ min: 0, max: 100_000 }),
    clock: fc.integer({ min: -10_000, max: 100_000 }), ui: fc.constantFrom('busy' as const, 'idle' as const, 'unknown' as const),
    restart: fc.boolean() }), { minLength: 1, maxLength: 25 }), async frames => {
    const f = projectionFixture();
    let time = timestamp;
    const source: ProgressExecutionSource = { running: async () => [], read: async () => ({ ok: true, value: execution() }) };
    let pipeline = new HostProgressService(f.eventStore, source, { clock: () => time });
    try {
      for (const frame of frames) {
        if (frame.restart) {
          await pipeline.stop(); await f.restart();
          pipeline = new HostProgressService(f.eventStore, source, { clock: () => time });
        }
        time = timestamp + frame.clock;
        const observation = execution(progress(frame.stage, timestamp + frame.observed, frame.elapsed, frame.ui));
        await pipeline.observe(observation); await pipeline.observe(observation);
      }
      const events = f.store.replay(conversationId, 0) as ExecutionProgressEvent[];
      for (const [index, event] of events.entries()) {
        assert.equal(event.eventId, `execution:p:${index + 1}`);
        assertContract('ProductEvent', event);
        const prior = events[index - 1];
        if (!prior) continue;
        assert.ok(event.payload.elapsedMs >= prior.payload.elapsedMs);
        assert.ok(stageRank(event.payload.stage) >= stageRank(prior.payload.stage));
        assert.ok(Date.parse(event.payload.lastObservedAt) >= Date.parse(prior.payload.lastObservedAt));
      }
      assert.deepEqual(readProgress(f.store.db, 'execution')!.progress,
        Object.fromEntries(Object.entries(events.at(-1)!.payload).filter(([key]) => key !== 'executionId')));
    } finally { await pipeline.stop(); await f.close(); }
  }), { seed: 20261009, numRuns: 100 });
});

test('progress identities cannot move between conversations and polling cannot exceed ten seconds', async () => {
  const f = projectionFixture();
  const source: ProgressExecutionSource = { running: async () => [], read: async () => ({ ok: true, value: execution() }) };
  const pipeline = new HostProgressService(f.eventStore, source);
  try {
    await pipeline.observe(execution());
    await assert.rejects(pipeline.observe({ ...execution(), context: { ...context, conversationId: 'foreign' } }), /cannot be rebound/);
    assert.equal(f.store.cursor('foreign'), 0);
    assert.throws(() => new HostProgressService(f.eventStore, source, { intervalMs: 10_001 }), /interval/);
  } finally { await pipeline.stop(); await f.close(); }
});

test('authoritative settlement refines unknown after restart and stale receipts cannot undo it', async () => {
  const f = projectionFixture();
  const source: ProgressExecutionSource = { running: async () => [], read: async () => ({ ok: true, value: execution() }) };
  let pipeline = new HostProgressService(f.eventStore, source, { clock: () => timestamp });
  try {
    await pipeline.observe({ ...execution(progress('unknown', timestamp + 20, 20)), settlementRevision: 1 });
    await pipeline.stop(); await f.restart();
    pipeline = new HostProgressService(f.eventStore, source, { clock: () => timestamp });
    await pipeline.observe({ ...execution(progress('succeeded', timestamp + 10, 10)), settlementRevision: 1 });
    assert.equal(readProgress(f.store.db, 'execution')!.progress.stage, 'unknown');
    const refined = await pipeline.observe({ ...execution(progress('succeeded', timestamp + 10, 10)), settlementRevision: 2 });
    assert.equal(refined.stage, 'succeeded'); assert.equal(refined.outcome, 'succeeded');
    assert.equal(refined.elapsedMs, 20); assert.equal(refined.lastObservedAt, new Date(timestamp + 20).toISOString());
    await pipeline.observe({ ...execution(progress('unknown', timestamp + 30, 30)), settlementRevision: 1 });
    assert.deepEqual(readProgress(f.store.db, 'execution')!.progress, refined);
    assert.equal(f.store.replay(conversationId, 0).at(-1)!.payload.stage, 'succeeded');
    source.read = async () => ({ ok: true, value: { ...execution(progress('succeeded', timestamp + 10, 10)), settlementRevision: 2 } });
    const status = await pipeline.status(context, ['execution']);
    assert.ok(status.ok); assert.equal(status.value.execution!.stage, 'succeeded');
  } finally { await pipeline.stop(); await f.close(); }
});
