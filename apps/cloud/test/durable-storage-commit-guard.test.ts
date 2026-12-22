// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { guardedCommitContext, openDurableStorage } from '../../../packages/durable-host/src/index.js';
import { startExecutionRuntime } from '../../../packages/durable-host/src/runtime/index.js';
import { cloudLifecycle } from '../src/lifecycle.js';
import { Harness, defineDoc, defineTask, defineExtension, BACKGROUND_CONTEXT, createModels, createRegistry } from '../../../packages/durable-host/test/pi-support.js';

test('official SDK fails the owner on withdrawn COMMIT authorization; supervised reopen preserves disk state and task identity', async () => {
  const directory = mkdtempSync(join(import.meta.dirname, '.commit-storage-'));
  const path = join(directory, 'durable.sqlite');
  const doc = defineDoc<{ value: number }>({ kind: 'guard-proof', version: 1, scope: 'session', initial: () => ({ value: 0 }), checkpointWhen: () => false });
  const executed: number[] = [];
  const task = defineTask<number, { phase: 'run' }, number>({ name: 'guard-recovery-proof', version: 1, initial: () => ({ phase: 'run' }),
    phases: { run: async (task, runtime, context) => {
      executed.push(task.input);
      await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: task.input } }), context);
    } }, abort: async (_task, runtime, context) => { await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context); },
  });
  const extension = defineExtension({ name: 'guard-test', tasks: [task] });
  const exits: number[] = [], reports: unknown[] = [];
  let admissionsStopped = 0, fatalReports = 0;
  const lifecycle = cloudLifecycle({ exit: code => { exits.push(code); }, report: error => reports.push(error) });
  let closed!: Promise<void>;
  const runtime = await startExecutionRuntime({ storagePath: path, lockPath: join(directory, 'owner.lock'), models: createModels(),
    settings: { compaction: { enabled: false }, retry: { enabled: false } }, extensions: () => [extension],
    conversationId: () => 1 as never, onError: error => reports.push(error),
    onSessionFailed: () => { fatalReports++; lifecycle.stop(true); },
    mount: () => ({ host: {} as never, gate: { run: async (_context, work) => work() } as never, async start() {}, async close() {} }),
  });
  const harness = runtime.harness;
  lifecycle.attach({ stopAdmission: () => { admissionsStopped++; }, close: () => closed = runtime.close() });
  let reopened: Harness | undefined;
  let publications = 0, callbacks = 0;
  try {
    harness.report(new Error('Nonfatal listener report'), { kind: 'listener_error' });
    assert.equal(fatalReports, 0);
    assert.equal(lifecycle.stopping, false, 'ordinary reports must not restart the service');
    const root = await harness.root(BACKGROUND_CONTEXT);
    const oldTask = await root.commit(tx => tx.createTask(task, 10, { ownership: { kind: 'conversation' } }), BACKGROUND_CONTEXT);
    await harness.waitForTask(oldTask, BACKGROUND_CONTEXT);
    await harness.commit(async tx => { (await tx.doc(doc)).value = 7; }, BACKGROUND_CONTEXT);
    const observation = harness.observeCommits({ advance: () => { publications++; }, end() {} });
    let allowed = true;
    const context = guardedCommitContext(() => { if (!allowed) throw new Error('Revoked'); });
    await assert.rejects(harness.commit(async tx => {
      callbacks++;
      (await tx.doc(doc)).value = 1;
      allowed = false;
    }, context), /Commit authorization was withdrawn/);
    assert.equal(fatalReports, 1, 'real SDK onReport must reach process failure handling');
    assert.equal(admissionsStopped, 1, 'admission stops synchronously on fatal report');
    assert.equal(publications, 0, 'rolled-back batch is never published');
    observation.detach();
    allowed = true;
    await assert.rejects(harness.commit(async tx => { callbacks++; (await tx.doc(doc)).value = 2; }, context), /Session failed/i);
    await closed;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(exits, [1]);
    assert.equal(callbacks, 1, 'failed and rejected callbacks are never automatically replayed');
    const registry = createRegistry(); registry.install(extension);
    reopened = await Harness.open(await openDurableStorage(path), { models: createModels(), registry, settings: { compaction: { enabled: false }, retry: { enabled: false } } }, BACKGROUND_CONTEXT);
    assert.equal((await reopened.snapshot(doc, BACKGROUND_CONTEXT))?.value, 7, 'independent reopen reads disk, not failed Session cache');
    assert.equal((await reopened.getTask(oldTask, BACKGROUND_CONTEXT))?.id, oldTask);
    reopened.resume();
    const newRoot = await reopened.root(BACKGROUND_CONTEXT);
    const next = await newRoot.commit(tx => tx.createTask(task, 20, { ownership: { kind: 'conversation' } }), BACKGROUND_CONTEXT);
    await reopened.waitForTask(next, BACKGROUND_CONTEXT);
    assert.deepEqual(executed, [10, 20], 'completed original task is retained; new task can execute');
    await reopened.commit(async tx => { (await tx.doc(doc)).value = 2; }, BACKGROUND_CONTEXT);
    assert.equal((await reopened.snapshot(doc, BACKGROUND_CONTEXT))?.value, 2);
  } finally { await reopened?.close(BACKGROUND_CONTEXT); await runtime.close(); rmSync(directory, { recursive: true, force: true }); }
});
