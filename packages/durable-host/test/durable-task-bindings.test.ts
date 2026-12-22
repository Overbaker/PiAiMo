// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CommitPublication, TaskRecord } from '@earendil-works/pi-durable';
import { RuntimeTaskBindings } from '../src/runtime/task-bindings.js';

const task = (id: number, owner?: number, terminal = false) => ({ id, owner, conversationId: 1,
  state: { status: terminal ? 'terminal' : 'pending' } }) as unknown as TaskRecord<unknown, unknown, unknown>;
const publication = (changes: unknown[]) => ({ changes }) as CommitPublication;

test('settled publications evict task/submission state and processing stays linear with history', () => {
  const saved = new Map<string, string>();
  let reads = 0;
  const bindings = new RuntimeTaskBindings({ requestRun: (_id, request) => request, read: id => { reads++; return saved.get(id); }, save: (id, run) => saved.set(id, run) });
  for (let index = 0; index < 2_000; index++) {
    const root = index * 3 + 1;
    bindings.publish(publication([
      { type: 'submission', value: { id: index, conversationId: 1, requestId: `run-${index}`, status: 'placed' } },
      { type: 'task', value: task(root + 2, root + 1) }, { type: 'task', value: task(root + 1, root) }, { type: 'task', value: task(root) },
      { type: 'document', kind: 'change', conversationId: 1, record: { kind: 'pi.live' }, value: { run: { taskId: root, inputs: [index] } } },
    ]));
    assert.equal(saved.get(String(root + 2)), `run-${index}`);
    bindings.publish(publication([
      { type: 'submission', value: { id: index, status: 'done' } },
      ...[root, root + 1, root + 2].map(id => ({ type: 'task', value: task(id, id === root ? undefined : id - 1, true) })),
    ]));
    assert.deepEqual(bindings.sizes(), { submissions: 0, tasks: 0, children: 0, runs: 0 });
  }
  const before = reads;
  bindings.publish(publication([{ type: 'document', kind: 'change', record: { kind: 'aimo.status' }, value: {} }]));
  assert.equal(reads, before);
  assert.ok(reads < 50_000, `Reads must scale with changed tasks: ${reads}`);
});

test('child indexes handle separate and reversed publications without scanning unrelated tasks', () => {
  const saved = new Map<string, string>();
  const bindings = new RuntimeTaskBindings({ requestRun: () => 'run', read: id => saved.get(id), save: (id, run) => saved.set(id, run) });
  bindings.publish(publication([{ type: 'task', value: task(3, 2) }, { type: 'task', value: task(2, 1) }]));
  bindings.publish(publication([{ type: 'document', kind: 'change', conversationId: 1, record: { kind: 'pi.live' }, value: { run: { taskId: 1, inputs: [10] } } }]));
  bindings.publish(publication([{ type: 'submission', value: { id: 10, conversationId: 1, requestId: 'request', status: 'placed' } }]));
  assert.equal(saved.get('3'), 'run');
  assert.deepEqual(bindings.sizes(), { submissions: 1, tasks: 0, children: 0, runs: 0 });
  bindings.publish(publication([{ type: 'submission', value: { id: 10, status: 'done' } }]));
  assert.deepEqual(bindings.sizes(), { submissions: 0, tasks: 0, children: 0, runs: 0 });
  bindings.publish(publication([{ type: 'task', value: task(4, 3) }]));
  assert.equal(saved.get('4'), 'run');
});


test('real batch job and physical task preserve exact server run bindings through terminal publications', () => {
  const saved = new Map<string, string>();
  const bindings = new RuntimeTaskBindings({ requestRun: () => undefined, read: id => saved.get(id), save: (id, run) => saved.set(id, run) });
  for (const [id, kind] of [[10, 'aimo.worker_batch_job'], [11, 'aimo.worker_batch']] as const) {
    bindings.publish(publication([{type:'task', value:{...task(id, id===11?10:undefined, true), kind, input:{run:'actual-run'}}}]));
    assert.equal(saved.get(String(id)), 'actual-run');
  }
  assert.deepEqual(bindings.sizes(), {submissions:0,tasks:0,children:0,runs:0});
});
