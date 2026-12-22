// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { BACKGROUND_CONTEXT } from '../../../packages/durable-host/test/pi-support.js';
import type { ToolExecutionApi } from '../../../packages/durable-host/test/pi-support.js';
import { executeTool } from '../../../packages/ext-aimo-core/src/tools/execute.js';
import { fakeHost, openCore } from '../../../packages/ext-aimo-core/test/helpers.js';
import { IdentityDoc } from '../../../packages/ext-aimo-core/src/documents.js';
import { context, fixture, operation, write } from './host-l0-fixture.js';
import type { AdmissionBoundary } from '../src/host/link-reconciler.js';

const boundaries: AdmissionBoundary[] = ['after_admission', 'after_link_creation', 'before_ledger_ack'];
for (const boundary of boundaries) test(`P29 actual aimo_execute tool crash at ${boundary} is repaired to exactly one tracker`, async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 8 }), async ordinal => {
    const f = await fixture();
    const host = fakeHost();
    host.admission = { prepare: (...args) => f.admission.prepare(...args), admit: (...args) => f.admission.admit(...args) };
    const tool = executeTool(host);
    const api = { conversationId: f.conversation.id, taskId: 99, callId: `call#${ordinal}`, snapshot: async () => context,
      memo: async (name: string, memoContext: unknown) => {
        assert.equal(name, 'aimo.operation_catalog');
        assert.equal(memoContext, BACKGROUND_CONTEXT);
        return undefined; // A direct execute call has no deferred/codemode catalog binding.
      },
    } as unknown as ToolExecutionApi;
    try {
      f.setCrash(boundary);
      await assert.rejects(tool.execute(operation, api, BACKGROUND_CONTEXT), /crash:/);
      const original = f.ledger.links()[0]!.executionId;
      await f.reopen(); await f.reconciler.reconcile();
      const replay = await tool.execute(operation, api, BACKGROUND_CONTEXT);
      const result = JSON.parse(replay.output!.find(item => item.type === 'text')!.text);
      assert.equal(result.status, 'existing'); assert.equal(result.executionId, original);
      assert.equal(f.creates, 1);
      const tasks = await f.memory.scanTasks({}, 100, undefined, BACKGROUND_CONTEXT);
      assert.equal(tasks.items.length, 1); assert.equal(tasks.items[0]!.background, true);
      assert.equal(f.ledger.links()[0]!.linkState, 'linked');
      const conflict = await tool.execute(write, api, BACKGROUND_CONTEXT);
      assert.equal(conflict.isError, true);
      assert.equal(JSON.parse(conflict.output!.find(item => item.type === 'text')!.text).code, 'identity_conflict');
      assert.equal(f.creates, 1);
    } finally { await f.close(); }
  }), { seed: 290505 + boundaries.indexOf(boundary), numRuns: 12 });
});

test('P05 faux model uses actual core execute and returns before unresolved host work completes', async () => {
  const f = await fixture(); const host = fakeHost();
  host.admission = f.admission;
  const core = await openCore(host);
  try {
    await core.root.commit(async tx => { Object.assign(await tx.doc(IdentityDoc, core.root.id), context); }, BACKGROUND_CONTEXT);
    const result = await core.call('aimo_execute', operation);
    assert.equal(result.isError, false);
    const record = JSON.parse(result.content.find(item => item.type === 'text')!.text);
    assert.equal(record.status, 'admitted'); assert.equal(f.creates, 1);
    assert.equal(f.store.get<{ sent: boolean }>('execution', record.executionId)?.sent, false);
    assert.equal(core.faux.state.callCount, 2);
  } finally { await core.close(); await f.close(); }
});
