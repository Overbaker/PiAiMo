// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import type { CommitPublication, SubmissionRecord, TaskRecord } from '@earendil-works/pi-durable';
import { RuntimeTaskBindings } from '../src/runtime/task-bindings.js';

const publication = (changes: unknown[]) => ({ changes }) as CommitPublication;
const task = (id: number, owner?: number) => ({ id, owner, conversationId: 69,
  state: { status: 'pending' } }) as unknown as TaskRecord<unknown, unknown, unknown>;

// Pi replaces the conversation-owned generation on every model turn; only tool tasks have an owner.
test('the same placed submission binds every generation handoff and its tool children', () => {
  fc.assert(fc.property(fc.integer({ min: 2, max: 30 }), turns => {
    const saved = new Map<string, string>();
    const bindings = new RuntimeTaskBindings({ requestRun: (id, request) => id === '69' && request === 'user:request' ? 'web-run' : undefined,
      read: id => saved.get(id), save: (id, run) => saved.set(id, run) });
    bindings.submission({ id: 82, conversationId: 69, requestId: 'user:request', status: 'placed' } as SubmissionRecord);
    for (let turn = 0; turn < turns; turn++) {
      const generation = 83 + turn * 3;
      bindings.publish(publication([
        { type: 'task', value: task(generation) },
        { type: 'document', kind: 'change', conversationId: 69, record: { kind: 'pi.live' }, value: { run: { taskId: generation, inputs: [82] } } },
      ]));
      bindings.publish(publication([{ type: 'task', value: task(generation + 1, generation) }]));
      assert.equal(saved.get(String(generation + 1)), 'web-run', `turn ${turn}`);
    }
    bindings.publish(publication([{ type: 'submission', value: { id: 82, status: 'done' } }]));
    assert.deepEqual(bindings.sizes(), { submissions: 0, tasks: 0, children: 0, runs: 0 });
  }), { seed: 20261008, numRuns: 50 });
});
