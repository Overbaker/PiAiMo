// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkerTaskProjection } from '@aimo/durable-host';
import { Reservations, StatusDoc } from '../src/index.js';
import { fixture, context, packageOf } from './support.js';

test('worker stop uses Harness.abortTask and validates the entire ownership set before changing it', async () => {
  const f = await fixture();
  try {
    await f.delegate();
    const projection = new WorkerTaskProjection(f.harness), view = await projection.read(f.conversation.id);
    assert.equal(view.tasks.length, 1); assert.equal(view.tasks[0]!.kind, 'aimo.worker_supervisor');
    await assert.rejects(projection.stop(f.conversation.id, [String(view.tasks[0]!.id), '999999'], 'run-1'), /worker_task_not_owned/);
    assert.equal((await f.harness.getTask(view.tasks[0]!.id, context))!.abortRequested, false);
    await projection.stop(f.conversation.id, [String(view.tasks[0]!.id)], 'run-1');
    await f.conversation.waitForIdle(context);
    assert.equal((await projection.read(f.conversation.id)).tasks.length, 0);
  } finally { await f.harness.close(context); }
});

test('stopped parents cannot restart from queued workers or results', async () => {
  const f = await fixture();
  try {
    await f.delegate([packageOf('one'), packageOf('two')]);
    await f.conversation.commit(async tx => { const status = await tx.doc(StatusDoc, f.conversation.id); status.state = 'stopped'; status.stopRevision++; }, context);
    f.harness.resume(); await f.conversation.waitForIdle(context);
    assert.equal(f.faux.state.callCount, 0);
    const reservations = (await f.harness.snapshot(Reservations, context))!.entries;
    assert.ok(Object.values(reservations).every(entry => entry.state === 'released'));
    assert.equal((await f.harness.snapshot(StatusDoc, f.conversation.id, context))!.state, 'stopped');
  } finally { await f.harness.close(context); }
});

test('workers profile removal is refused until its supervisor and children settle', async () => {
  const { ExtensionRegistry, ConversationComposition } = await import('@aimo/durable-host');
  const { manifest } = await import('../src/index.js');
  const f = await fixture();
  try {
    const registry = new ExtensionRegistry([{ manifest: { name: 'aimo-core', version: '0.1.0', order: 0 }, extension: f.registry.snapshot().extension('aimo-core')! }, { manifest, extension: f.extension }]);
    const composition = new ConversationComposition(registry, () => ['aimo-core', 'workers']);
    await f.delegate();
    await assert.rejects(composition.change(f.conversation, { expectedRevision: 0, extensions: ['aimo-core'] }, context), /live tasks/);
    await f.conversation.abort(context, { background: true });
    assert.equal(await composition.change(f.conversation, { expectedRevision: 0, extensions: ['aimo-core'] }, context), 1);
  } finally { await f.harness.close(context); }
});
