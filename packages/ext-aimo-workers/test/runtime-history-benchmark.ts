// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Synthetic runtime-overhead benchmark, never evidence of Astra/model/end-to-end speedup.
 * Run before/after the candidate with identical Node/SDK/history and preserve both JSON records.
 */
import assert from 'node:assert/strict';
import { MemoryStorage } from '@earendil-works/pi-durable';
import { fauxAssistantMessage, type FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { Reservations, WorkerResults, keyOf } from '../src/documents.js';
import { fixture, context, packageOf } from './support.js';

const rows = [];
for (const history of [0, 100, 1000]) {
  for (let repeat = 0; repeat < 5; repeat++) {
    const storage = new MemoryStorage();
    const taskRead = storage.task.bind(storage);
    let historicalTaskReads = 0, allTaskReads = 0;
    storage.task = async (id, context) => { allTaskReads++; if (Number(id) < 0) historicalTaskReads++; return taskRead(id, context); };
    const received = new Map<string, unknown>();
    const respond: FauxResponseFactory = async transcript => {
      const message = [...transcript.messages].reverse().find(value => value.role === 'user')!;
      const text = typeof message.content === 'string' ? message.content : message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('');
      const input = JSON.parse(text), id = input.purpose.replace('Do ', '');
      received.set(id, input);
      return fauxAssistantMessage(`${id}: verified fixture result`);
    };
    const f = await fixture({ storage, response: [respond, respond, respond, respond] });
    try {
      await f.conversation.commit(async tx => {
        const entries = (await tx.doc(Reservations)).entries;
        for (let i = 1; i <= history; i++) entries[keyOf(-i, 'archived')] = {
          supervisorId: -i, packageId: 'archived', taskId: -i, run: 'historical', principal: 'user', provider: 'faux',
          state: i % 2 ? 'released' : 'refused', createdAt: 1,
        };
      }, context);
      historicalTaskReads = 0; allTaskReads = 0;
      const started = performance.now();
      await f.delegate([packageOf('a'), { ...packageOf('b'), dependsOn: ['a'] }, packageOf('c'), { ...packageOf('d'), dependsOn: ['b', 'c'] }]);
      f.harness.resume(); await f.conversation.waitForIdle(context);
      const elapsedMs = performance.now() - started;
      const tasks = (await storage.scanTasks({ kind: 'aimo.worker' }, 100, undefined, context)).items;
      assert.equal(tasks.length, 4); assert.ok(tasks.every(task => task.state.status === 'terminal' && task.state.outcome.status === 'completed'));
      const results = await f.harness.snapshot(WorkerResults, f.conversation.id, context);
      const reports = Object.values(results!.tasks).map(result => [result.packageId, result.text]).sort();
      assert.deepEqual(reports, ['a', 'b', 'c', 'd'].map(id => [id, `${id}: verified fixture result`]));
      assert.equal(f.faux.state.callCount, 4);
      for (const [id, predecessors] of [['b', ['a']], ['d', ['b', 'c']]] as const) {
        const input = received.get(id) as { dependencyResults: Array<{ packageId: string; text: string }> };
        assert.deepEqual(input.dependencyResults.map(result => [result.packageId, result.text]), predecessors.map(key => [key, `${key}: verified fixture result`]));
      }
      const reservations = await f.harness.snapshot(Reservations, context);
      assert.equal(Object.keys(reservations!.entries).length, history + 4, 'retain historical deduplication receipts');
      assert.equal(Object.values(reservations!.entries).filter(value => value.state === 'running' || value.state === 'queued').length, 0);
      rows.push({ history, repeat, elapsedMs, historicalTaskReads, allTaskReads, modelCalls: f.faux.state.callCount, reports });
    } finally { await f.harness.close(context); }
  }
}
console.log(JSON.stringify({ scope: 'synthetic-real-Durable-memory-runtime-overhead', model: 'faux-identical-output', fullGoalAccepted: false, rows }, null, 2));
