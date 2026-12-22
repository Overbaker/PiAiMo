// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { HybridModuleRegistry, ModuleJobs, fitBezierPatch, object, requireThat, type Json } from '../src/core/index.js';
import { MemoryJobs, createComputeModule, createPatchFitter } from '../src/adapters/index.js';
import { ManagedComputeRunner, scratchRemoved } from '../src/runtime/index.js';
import { context, hash, id, input, outputDir, roofFit } from './helpers.js';

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function runner(t: test.TestContext, options: Partial<ConstructorParameters<typeof ManagedComputeRunner>[0]> = {}) {
  const workRoot = outputDir('compute'), r = new ManagedComputeRunner({ workRoot, maxConcurrent: 1, maxQueue: 2, maxMemoryMb: 96, allowTestOperations: true, ...options });
  t.after(() => { r.close(); rmSync(workRoot, { recursive: true, force: true }); }); return r;
}

test('isolated compute keeps the caller event loop responsive and returns the same fit as in-process', async t => {
  const r = runner(t); let ticks = 0; const timer = setInterval(() => ticks++, 20);
  try { await r.execute('selftest.spin', { ms: 600 }, new AbortController().signal); } finally { clearInterval(timer); }
  assert.ok(ticks >= 10, `event loop ticked ${ticks} times during compute`);
  const fit = roofFit(), remote = object(await r.execute('fit-bezier-patch', { fit, method: 'analytic-gradient' } as unknown as Json, new AbortController().signal));
  assert.equal(remote.finalLoss, fitBezierPatch(fit, 'analytic-gradient').finalLoss);
  assert.ok(r.events.every(scratchRemoved));
});

test('cancellation kills the process and removes its scratch; timeout and crash are distinct failures', async t => {
  const r = runner(t, { timeoutMs: 400 }), controller = new AbortController();
  const pending = r.execute('selftest.spin', { ms: 5000 }, controller.signal);
  setTimeout(() => controller.abort(), 150);
  const started = Date.now(); await assert.rejects(pending, /compute_cancelled/); assert.ok(Date.now() - started < 1500);
  const event = r.events.at(-1)!; assert.equal(event.outcome, 'cancelled'); assert.ok(scratchRemoved(event));
  await new Promise(resolve => setTimeout(resolve, 50)); assert.equal(alive(event.pid), false);
  await assert.rejects(r.execute('selftest.spin', { ms: 3000 }, new AbortController().signal), /compute_timeout/);
  // Non-timeout failures need a startup budget separate from the deliberate 400 ms timeout case.
  const failures = runner(t, { timeoutMs: 5000 });
  await assert.rejects(failures.execute('selftest.crash', {}, new AbortController().signal), /compute_process_exited/);
  await assert.rejects(failures.execute('shell.exec', {}, new AbortController().signal), /compute_operation_unsupported/);
  assert.equal(failures.stats().children, 0); assert.ok(failures.events.every(scratchRemoved));
  assert.equal(r.stats().children, 0); assert.ok(r.events.every(scratchRemoved));
});

test('bounded CPU admission queues within limit, rejects beyond it and never overlaps more than the slot count', async t => {
  const r = runner(t, { maxConcurrent: 1, maxQueue: 1 }), signal = new AbortController().signal;
  const a = r.execute('selftest.spin', { ms: 300 }, signal), b = r.execute('selftest.spin', { ms: 100 }, signal);
  await assert.rejects(r.execute('selftest.spin', { ms: 100 }, signal), /compute_admission_rejected/);
  await Promise.all([a, b]);
  const [ea, eb] = r.events; assert.ok(eb.startedAt >= ea.endedAt, 'second job waited for the only CPU slot');
  const queued = new AbortController(), c = r.execute('selftest.spin', { ms: 300 }, signal), d = r.execute('selftest.spin', { ms: 100 }, queued.signal);
  queued.abort(); await assert.rejects(d, /compute_cancelled/); await c; assert.equal(r.stats().queued, 0);
});

test('a module job runs to completion through the runner without polling or a model', async t => {
  const r = runner(t), registry = new HybridModuleRegistry(), manifest = { ...createPatchFitter('analytic-gradient').manifest, id: 'isolated-fit', implementation: 'managed-compute/1' };
  registry.register(createComputeModule(manifest, 'fit-bezier-patch', () => {}, p => requireThat(typeof object(p).finalLoss === 'number', 'bad_result')));
  registry.select('shape.fit.geometry', { moduleId: 'isolated-fit', version: '1', config: {} });
  const store = new MemoryJobs(), jobs = new ModuleJobs(registry, store, id, hash), job = jobs.prepare('p', 'fit-1', 'shape.fit.geometry', { ...input(), payload: { fit: roofFit(), method: 'analytic-gradient' } as unknown as Json });
  const done = await job.run({ ...context(), compute: r });
  assert.equal(done.state, 'succeeded'); assert.equal(jobs.status('p', job.record.id).state, 'succeeded');
  assert.ok(Number(object(done.output!.payload).finalLoss) < 1e-9);
});

test('two independent tasks really overlap when two slots are configured', async t => {
  const r = runner(t, { maxConcurrent: 2 }), signal = new AbortController().signal;
  await Promise.all([r.execute('selftest.spin', { ms: 400 }, signal), r.execute('selftest.spin', { ms: 400 }, signal)]);
  const [x, y] = r.events; assert.ok(x.startedAt < y.endedAt && y.startedAt < x.endedAt, 'actual start/end intervals overlap'); assert.notEqual(x.pid, y.pid);
});
