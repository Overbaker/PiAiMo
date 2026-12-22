// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { aimoDocuments, IdentityDoc } from '../../../packages/ext-aimo-core/src/documents.js';
import { ctx, fakeHost, openCore } from '../../../packages/ext-aimo-core/test/helpers.js';
import { fixture as admissionFixture, context as cloudContext, write } from './host-l0-fixture.js';
import { HostDeliveryService } from '../src/host/delivery-service.js';
import { fixture as codemodeFixture } from '../../../packages/ext-aimo-core/test/durable-codemode-helpers.js';
import { executeTool } from '../../../packages/ext-aimo-core/src/tools/execute.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(settle => { resolve = settle; });
  return { promise, resolve };
}

test('a codemode inner admission racing real aimo_complete is refused while its Durable commit holds the lock', async () => {
  const admission = await admissionFixture(), inner = await codemodeFixture(), host = fakeHost();
  const entered = deferred(), release = deferred();
  const source = { executions: async () => ({ ok: true as const, value: [] }), artifact: async () => { throw new Error('No artifacts expected'); }, evidence: async () => undefined, savedPath: () => undefined };
  const delivery = new HostDeliveryService(admission.authority, admission.gate, source);
  host.delivery.complete = (context, input, commit) => delivery.complete(context, input, async result => { entered.resolve(); await release.promise; await commit(result); });
  const core = await openCore(host);
  try {
    await core.root.commit(async tx => {
      Object.assign(await tx.doc(IdentityDoc, core.root.id), cloudContext);
      (await tx.doc(aimoDocuments['aimo.status'], core.root.id)).state = 'answering';
    }, ctx);
    const prepared = await admission.admission.prepare(cloudContext, { taskId: 'task', callId: 'outer#0' }, write);
    assert.equal(prepared.ok, true);
    const completion = core.call('aimo_complete', { summary: 'Delivered', deliverables: [] });
    await entered.promise;
    assert.equal(admission.gate.isAdmissionLocked(cloudContext), true);
    inner.host.admission = admission.admission;
    inner.tools.registrations = [...inner.registrations.filter(tool => tool.name !== 'aimo_execute'), executeTool(inner.host)];
    inner.tools.hostContext = (_api, context) => ({ ...cloudContext, signal: context.abortSignal });
    inner.tools.identityKey = async () => 'recorded-inner-identity';
    // executeTool resolves committed identity, including the codemode invocation's own call id.
    await inner.session.commit(async tx => { Object.assign(await tx.doc(IdentityDoc, inner.conversation.id), cloudContext); }, ctx);
    const refused = await inner.run(`return await tools.aimo_execute(${JSON.stringify(write)});`);
    assert.equal(refused.isError, true);
    assert.match(JSON.stringify(refused), /admission is locked/);
    if (prepared.ok) assert.equal((await admission.admission.admit(cloudContext, prepared.value)).ok, false);
    assert.equal(admission.creates, 0);
    release.resolve(); assert.equal((await completion).isError, false);
    assert.equal((await core.harness.snapshot(aimoDocuments['aimo.status'], core.root.id, ctx))!.state, 'delivered');
  } finally { release.resolve(); await core.close(); await inner.session.close(ctx); await admission.close(); }
});

