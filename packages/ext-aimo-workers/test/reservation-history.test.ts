// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStorage } from '@earendil-works/pi-durable';
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { Reservations, keyOf } from '../src/documents.js';
import { fixture, context, packageOf } from './support.js';

test('historical released/refused receipts retain identity without task reads during new DAG admission', async () => {
  const storage = new MemoryStorage(), taskRead = storage.task.bind(storage);
  let archivedReads = 0;
  storage.task = async (id, context) => { if (Number(id) < 0) archivedReads++; return taskRead(id, context); };
  const f = await fixture({ storage });
  try {
    const history = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [keyOf(-i - 1, 'old'), {
      supervisorId: -i - 1, packageId: 'old', taskId: -i - 1, run: 'old', principal: 'user', provider: 'faux',
      state: i % 2 ? 'released' as const : 'refused' as const, createdAt: 1,
    }]));
    await f.conversation.commit(async tx => Object.assign((await tx.doc(Reservations)).entries, history), context);
    await f.delegate([packageOf('a'), { ...packageOf('b'), dependsOn: ['a'] }]);
    f.harness.resume(); await f.conversation.waitForIdle(context);
    assert.equal(archivedReads, 0);
    const entries = (await f.harness.snapshot(Reservations, context))!.entries;
    for (const [key, value] of Object.entries(history)) assert.deepEqual(entries[key], value);
    assert.equal(Object.values(entries).filter(value => value.state === 'queued' || value.state === 'running').length, 0);
    assert.equal(f.faux.state.callCount, 2);
  } finally { await f.harness.close(context); }
});

test('stale queued and running reservations still reconcile terminal tasks and free capacity', async () => {
  const f = await fixture({ response: Array.from({ length: 4 }, () => fauxAssistantMessage('done')) });
  try {
    await f.delegate([packageOf('a'), packageOf('b')]); f.harness.resume(); await f.conversation.waitForIdle(context);
    const old = Object.entries((await f.harness.snapshot(Reservations, context))!.entries);
    assert.equal(old.length, 2);
    await f.conversation.commit(async tx => {
      const entries = (await tx.doc(Reservations)).entries;
      entries[old[0]![0]]!.state = 'queued'; entries[old[1]![0]]!.state = 'running';
    }, context);
    await f.delegate([packageOf('c')], 'call-2'); await f.conversation.waitForIdle(context);
    const entries = (await f.harness.snapshot(Reservations, context))!.entries;
    for (const [key] of old) assert.equal(entries[key]!.state, 'released');
    assert.ok(Object.values(entries).every(value => value.state === 'released'));
    assert.equal(f.faux.state.callCount, 3);
  } finally { await f.harness.close(context); }
});
