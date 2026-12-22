// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentDoc, type ConversationId } from '@earendil-works/pi-durable';
import { workerModelRoles } from '@aimo/host-api';
import { fixture, context, packageOf } from './support.js';

for (const role of workerModelRoles.filter(role => !['workerFast', 'workerStrong'].includes(role))) {
  test(`selected ${role} executes in an owned child conversation on the same harness`, async () => {
    const f = await fixture();
    const observed: unknown[] = [];
    const resolve = f.services.resolve;
    f.services.resolve = (requested, identity) => { observed.push(identity); return resolve(requested, identity); };
    try {
      await f.delegate([{ ...packageOf('selected'), role }]);
      f.harness.resume(); await f.conversation.waitForIdle(context);
      const workers = (await f.storage.scanTasks({ kind: 'aimo.worker' }, 100, undefined, context)).items;
      assert.equal(workers.length, 1);
      const worker = workers[0]!;
      assert.equal((worker.input as { model: { role: string } }).model.role, role);
      assert.equal(worker.state.status === 'terminal' && worker.state.outcome.status, 'completed', JSON.stringify(worker));
      const children = (await f.storage.scanConversations({ ownerTaskId: worker.id }, 100, undefined, context)).items;
      assert.equal(children.length, 1);
      const agent = await f.harness.snapshot(AgentDoc, children[0]!.id as ConversationId, context);
      assert.equal(agent!.model.provider, f.faux.provider.id);
      assert.deepEqual(observed, [{ tenant: 'tenant', principalId: 'user', projectId: 'project', conversationId: 'parent' }]);
    } finally { await f.harness.close(context); }
  });
}

test('unavailable selected role refuses admission before creating a supervisor', async () => {
  const f = await fixture({ services: { resolve: () => undefined } });
  try {
    await assert.rejects(f.delegate([{ ...packageOf('selected'), role: 'workerMimoUltraSpeed' }]), /worker_model_role_unavailable:workerMimoUltraSpeed/);
    assert.equal((await f.storage.scanTasks({ kind: 'aimo.worker_supervisor' }, 100, undefined, context)).items.length, 0);
  } finally { await f.harness.close(context); }
});

test('workflow supervisor resolves models against parent identity instead of trusting supplied model objects', async () => {
  const { createSupervisorPort } = await import('../src/index.js');
  const f = await fixture();
  try {
    const identity = { tenant: 'tenant', principalId: 'user', projectId: 'project', conversationId: 'parent' };
    const selected = f.services.resolve('workerMimoPro')!;
    let admitted: unknown;
    const host = { ...f.host, workers: { ...f.services,
      resolve(role: typeof selected.role, context?: typeof identity) {
        assert.deepEqual(context, identity);
        return role === 'workerMimoPro' ? selected : undefined;
      },
    } };
    const supervise = createSupervisorPort(host);
    const transaction = { createTask: async (_definition: unknown, input: unknown) => { admitted = input; return 42; } };
    const input = { identity, run: 'run', stopRevision: 0, packages: [{ ...packageOf('selected'), role: 'workerMimoPro' as const }],
      models: [{ ...selected, provider: 'unapproved', id: 'unapproved', model: { provider: 'unapproved', modelId: 'unapproved' } }] };
    assert.equal(await supervise(transaction, input, 1), 42);
    assert.deepEqual((admitted as { models: unknown[] }).models, [selected]);
    await assert.rejects(supervise(transaction, { ...input, packages: [{ ...packageOf('denied'), role: 'workerStrong' }] }, 1), /worker_model_role_unavailable:workerStrong/);
  } finally { await f.harness.close(context); }
});
