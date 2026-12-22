// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { AgentDoc, type ConversationId } from '@earendil-works/pi-durable';
import { Delegations, Reservations, submissionId } from '../src/index.js';
import { fixture, context, packageOf } from './support.js';

test('W1: replay around the supervisor commit creates one identity', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), async crashes => {
    const f = await fixture();
    try {
      for (const after of crashes) {
        await assert.rejects(f.delegate([packageOf('p')], 'call-1', async change => {
          if (!after) throw new Error('crash_before');
          await f.conversation.commit(change, context); throw new Error('crash_after');
        }));
      }
      await f.delegate(); await f.delegate();
      const records = await f.storage.scanTasks({ kind: 'aimo.worker_supervisor' }, 100, undefined, context);
      assert.equal(records.items.length, 1);
      assert.equal(Object.keys((await f.harness.snapshot(Delegations, f.conversation.id, context))!.calls).length, 1);
    } finally { await f.harness.close(context); }
  }), { numRuns: 12 });
});

test('W1: real task graph creates and owns one conversation and one deterministic submission per package', async () => {
  const f = await fixture();
  try {
    await f.delegate([packageOf('one'), packageOf('two')]); f.harness.resume();
    await f.conversation.waitForIdle(context);
    const tasks = await f.storage.scanTasks({}, 100, undefined, context);
    const supervisors = tasks.items.filter(task => task.kind === 'aimo.worker_supervisor'), workers = tasks.items.filter(task => task.kind === 'aimo.worker');
    assert.equal(supervisors.length, 1); assert.equal(workers.length, 2);
    assert.equal(supervisors[0]!.owner, undefined);
    for (const worker of workers) {
      assert.equal(worker.owner, supervisors[0]!.id);
      const children = await f.storage.scanConversations({ ownerTaskId: worker.id }, 100, undefined, context);
      assert.equal(children.items.length, 1);
      const child = children.items[0]!, input = worker.input as { package: { id: string } };
      const submissions = await f.storage.scanSubmissions({ conversationId: child.id }, 100, undefined, context);
      assert.equal(submissions.items.length, 1);
      assert.equal(submissions.items[0]!.requestId, submissionId(supervisors[0]!.id, input.package.id, 1));
      const agent = await f.harness.snapshot(AgentDoc, child.id as ConversationId, context);
      assert.deepEqual(agent!.extensions, ['aimo-core']);
      assert.equal(worker.state.status, 'terminal', JSON.stringify(worker));
      assert.equal(worker.state.status === 'terminal' && worker.state.outcome.status, 'completed', JSON.stringify(worker));
    }
    assert.ok(Object.values((await f.harness.snapshot(Reservations, context))!.entries).every(entry => entry.state === 'released'));
    assert.deepEqual(f.reports, []);
  } finally { await f.harness.close(context); }
});

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
for (const boundary of ['supervisor', 'worker', 'conversation', 'submission', 'checkpoint']) {
  for (const side of ['before', 'after']) test(`W1: process crash ${side} ${boundary} creation/submission boundary`, async () => {
    const directory = mkdtempSync(join(import.meta.dirname, '.crash-'));
    try {
      const path = join(directory, 'state.sqlite');
      const crashed = spawnSync(process.execPath, ['--import', 'tsx', join(import.meta.dirname, 'crash-runner.ts'), path, boundary, side], { encoding: 'utf8', timeout: 15000 });
      assert.equal(crashed.status, 77, crashed.stderr + crashed.stdout);
      const resumed = spawnSync(process.execPath, ['--import', 'tsx', join(import.meta.dirname, 'crash-runner.ts'), path, 'none', 'none'], { encoding: 'utf8', timeout: 15000 });
      assert.equal(resumed.status, 0, resumed.stderr + resumed.stdout);
      const storage = await openNodeSqliteStorage(path);
      try {
        const supervisors = await storage.scanTasks({ kind: 'aimo.worker_supervisor' }, 100, undefined, context), workers = await storage.scanTasks({ kind: 'aimo.worker' }, 100, undefined, context);
        assert.equal(supervisors.items.length, 1); assert.equal(workers.items.length, 1);
        const children = await storage.scanConversations({ ownerTaskId: workers.items[0]!.id }, 100, undefined, context);
        assert.equal(children.items.length, 1);
        const submissions = await storage.scanSubmissions({ conversationId: children.items[0]!.id }, 100, undefined, context);
        assert.equal(submissions.items.length, 1);
        assert.equal(submissions.items[0]!.requestId, submissionId(supervisors.items[0]!.id, 'p', 1));
      } finally { await storage.close(context); }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
}

test('W1: explicit dependencies fail fast; independent workers settle', async () => {
  const f = await fixture({ response: [async () => { throw new Error('provider_failure'); }, (await import('@earendil-works/pi-ai/providers/faux')).fauxAssistantMessage('independent')] });
  try {
    const dependent = { ...packageOf('dependent'), dependsOn: ['failed'] };
    await f.delegate([packageOf('failed'), dependent, packageOf('independent')]); f.harness.resume(); await f.conversation.waitForIdle(context);
    const tasks = (await f.storage.scanTasks({ kind: 'aimo.worker' }, 100, undefined, context)).items;
    const dependency = tasks.find(task => (task.input as { package: { id: string } }).package.id === 'dependent')!;
    assert.ok(dependency.state.status === 'terminal' && dependency.state.outcome.status !== 'completed', JSON.stringify(dependency));
    assert.equal((await f.storage.scanConversations({ ownerTaskId: dependency.id }, 100, undefined, context)).items.length, 0);
    const independent = tasks.find(task => (task.input as { package: { id: string } }).package.id === 'independent')!;
    assert.equal(independent.state.status === 'terminal' && independent.state.outcome.status, 'completed');
    const supervisor = (await f.storage.scanTasks({ kind: 'aimo.worker_supervisor' }, 100, undefined, context)).items[0]!;
    assert.equal(supervisor.state.status === 'terminal' && supervisor.state.outcome.status, 'completed');
  } finally { await f.harness.close(context); }
});
