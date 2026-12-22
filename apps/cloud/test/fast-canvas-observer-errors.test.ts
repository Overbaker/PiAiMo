// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Harness, MemoryStorage, createRegistry, createModels, BACKGROUND_CONTEXT as context, defineTask, defineExtension } from '../../../packages/durable-host/test/pi-support.js';
import { fastCanvasRuntime } from '../src/durable/fast-canvas-runtime.js';
import type { FastCanvasTaskInput } from '../src/durable/fast-canvas-task.js';

for (const mode of ['throw', 'reject'] as const) {
  test(`fast canvas observer reports a ${mode} and processes a later terminal task`, async () => {
    const errors: unknown[] = [];
    const failure = new Error('SQLITE_BUSY');
    const registry = createRegistry();
    const task = defineTask<FastCanvasTaskInput, { phase: 'run' }, null>({ name: 'aimo.canvas_fast', version: 1, initial: () => ({ phase: 'run' }), phases: { run: async (_task, runtime, ctx) => {
      await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'failed', error: { message: 'failed' } } }), ctx);
    } }, abort: async () => {} });
    registry.install(defineExtension({ name: 'observer-test', tasks: [task] }));
    const harness = await Harness.open(new MemoryStorage(), { models: createModels(), registry, settings: { progress: { persistWithinMs: 0 } } }, context);
    const root = await harness.root(context);
    let first = true;
    const transitions: string[] = [];
    const service = { store: { get: () => {
      if (first && mode === 'throw') { first = false; throw failure; }
      return 'run';
    } } };
    const mounted = { harness, receipts: { transition: () => {
      if (first && mode === 'reject') { first = false; return Promise.reject(failure); }
      transitions.push('processed');
      return Promise.resolve();
    } } };
    const adapter = fastCanvasRuntime(service as unknown as Parameters<typeof fastCanvasRuntime>[0],
      {} as Parameters<typeof fastCanvasRuntime>[1], {} as Parameters<typeof fastCanvasRuntime>[2],
      () => mounted as unknown as ReturnType<Parameters<typeof fastCanvasRuntime>[3]>, () => root.id, error => { errors.push(error); });
    adapter.start();
    try {
      harness.resume();
      const input = { identity: { tenant: 't', principalId: 'p', projectId: 'project', conversationId: 'logical' }, runId: 'run', requestId: 'request' } as FastCanvasTaskInput;
      for (let index = 0; index < 2; index++) {
        const id = await root.commit(tx => tx.createTask(task, input, { ownership: { kind: 'conversation' } }), context);
        await harness.waitForTask(id, context);
        await setImmediate();
      }
      assert.deepEqual(errors, [failure]);
      assert.deepEqual(transitions, ['processed']);
    } finally { adapter.close(); await harness.close(context); }
  });
}
