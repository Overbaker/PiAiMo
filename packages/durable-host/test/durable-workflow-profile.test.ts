// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { gateWorkerSupervisor } from '../src/workers.js';
import { fixture, context, packageOf } from '../../ext-aimo-workers/test/support.js';

test('workflow worker creation reads the selected profile inside its transaction', async () => {
  const f = await fixture(); let created = 0;
  try {
    const supervise = gateWorkerSupervisor(async () => { created++; return 123; }, () => f.conversation.id);
    const input = { identity: { tenant: 'tenant', principalId: 'user', projectId: 'project', conversationId: 'parent' }, run: 'run-1', packages: [packageOf('node')], models: [f.services.resolve('workerFast')!], stopRevision: 0 };
    await f.conversation.configure({ extensions: f.registry.snapshot().installed().filter(extension => extension.name === 'aimo-core') }, context);
    await assert.rejects(f.conversation.commit(tx => supervise(tx, input, 1), context), /workers_not_selected/);
    assert.equal(created, 0);
    await f.conversation.configure({ extensions: f.registry.snapshot().installed().filter(extension => ['aimo-core', 'workers'].includes(extension.name)) }, context);
    assert.equal(await f.conversation.commit(tx => supervise(tx, input, 1), context), 123);
    assert.equal(created, 1);
  } finally { await f.harness.close(context); }
});
