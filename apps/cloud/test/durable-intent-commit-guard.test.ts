// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { startDurableRuntime } from '../src/durable/runtime.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';
import { success } from '../src/host/conversation-gate.js';
import { fixture } from './durable-conversations-fixture.js';
import { resolved } from './host-l0-fixture.js';
import { BACKGROUND_CONTEXT, Harness, createRegistry, createModels, fauxProvider, type ConversationId } from '../../../packages/durable-host/test/pi-support.js';
import { RuntimeIdentity, RuntimeStatus } from '../../../packages/durable-host/src/runtime/documents.js';
import { HostExecutionIntentsDoc, openDurableStorage } from '@aimo/durable-host';

for (const change of ['revoke', 'role', 'epoch', 'none'] as const) test(`execution intent storage commit rechecks ${change} after its real Durable callback is paused`, async () => {
  const f = await fixture();
  let runtime: Awaited<ReturnType<typeof startDurableRuntime>> | undefined;
  let reader: Harness | undefined;
  let resume!: () => void;
  let unlock: Promise<void> | undefined;
  try {
    const conversation = f.legacy({ title: 'Intent race', runtime: 'legacy-0.85' });
    const context = f.http.durable.authorize(f.actor, conversation.conversationId);
    const target = { ...resolved.target, targetGeneration: 1 };
    const incarnation = targetIncarnation(target), ref = targetReference('device', incarnation);
    const observed = { targetRef: ref, incarnation, generation: 1, deviceId: 'device', host: 'Rhino', documentId: 'document', displayName: 'Document', profileKey: 'profile' };
    f.service.store.put('device', 'device', { device: { deviceId: 'device', ownerPrincipalId: 'owner', connectionState: 'online' } });
    f.service.store.put('working_set', conversation.conversationId, { conversationId: conversation.conversationId, revision: 1, routingMode: 'auto', updatedAt: new Date(0).toISOString(),
      entries: [{ entryId: 'document', target, role: 'edit', label: 'Document' }] });
    f.service.store.put('run', 'run', { projectId: f.project.projectId, principalId: 'owner', run: { runId: 'run', conversationId: conversation.conversationId } });
    f.service.devices.observed = () => ({ targets: { deviceId: 'device', completeness: 'complete', observedAt: null, targets: [{ target, availability: 'Ready', displayName: 'Document' }] }, capabilities: resolved.catalog });
    const faux = fauxProvider(), models = createModels(); models.setProvider(faux.provider);
    const errors: unknown[] = [];
    let durableId = 1 as ConversationId;
    const openRuntime = () => startDurableRuntime({ storagePath: join(f.directory, 'durable.sqlite'), lockPath: join(f.directory, 'durable.owner.lock'), models,
      settings: { compaction: { enabled: false }, retry: { enabled: false } }, extensions: () => [], conversationId: () => durableId,
      services: { sessions: f.service, snapshot: { observedTargets: async () => success([observed]), checkTarget: async () => success(observed) } as never,
        pairId: 'intent-race', actor: () => f.actor, tenantOfProject: () => f.project.projectId, runForTask: () => 'run', code: async () => '',
        approvalMode: () => 'ask', createdTarget: () => false, scopeDecisionAuthorized: () => false, interactions: { delivery: { complete: async () => { throw new Error('Unexpected delivery in host fixture'); } } } as never, onError: error => errors.push(error) },
      onError: error => errors.push(error) });
    runtime = await openRuntime();
    const root = await runtime.harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } },
      init: async (tx, id) => { Object.assign(await tx.doc(RuntimeIdentity, id), context); await tx.doc(RuntimeStatus, id); } });
    durableId = root.id;
    const intent = await runtime.host.admission.prepare(context, { taskId: 'task', callId: 'intent' }, { targetRef: ref, call: { kind: 'operation', name: 'write', version: '1', expectedGeneration: 1 } });
    assert.ok(intent.ok);
    let entered!: () => void;
    const reached = new Promise<void>(resolve => { entered = resolve; });
    const paused = new Promise<void>(resolve => { resume = resolve; });
    const commit = runtime.harness.commit.bind(runtime.harness);
    let pauseNext = true;
    runtime.harness.commit = (work, context) => commit(async tx => {
      const result = await work(tx);
      if (pauseNext) { pauseNext = false; entered(); await paused; }
      return result;
    }, context);
    const pending = runtime.host.admission.admit(context, intent.value);
    const settled = pending.then(value => ({ value }), error => ({ error }));
    await Promise.race([reached, settled.then(() => { throw new Error('Did not reach intent commit'); })]);
    if (change === 'revoke') f.service.store.delete('membership', 'owner:' + f.project.projectId);
    if (change === 'role') {
      const scope = f.service.getWorkingSet(f.actor, conversation.conversationId);
      scope.entries[0]!.role = 'reference';
      f.service.store.put('working_set', conversation.conversationId, scope);
    }
    if (change === 'epoch') unlock = runtime.services.gate.withAdmissionLock(context, async () => {});
    const membership = change === 'revoke' ? { principalId: 'owner', projectId: f.project.projectId, role: 'owner' } : undefined;
    const before = JSON.stringify(f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all());
    const cursor = f.service.store.cursor(conversation.conversationId);
    resume();
    const result = await settled;
    await unlock;
    if (change === 'none') {
      const document = await runtime.harness.snapshot(HostExecutionIntentsDoc, root.id, BACKGROUND_CONTEXT);
      assert.ok('value' in result && result.value.ok);
      assert.equal(document?.intents[intent.value.identityKey]?.commandDigest, intent.value.commandDigest);
      assert.equal(f.service.store.all('execution').length, 1);
    } else {
      assert.ok('error' in result || !result.value.ok);
      assert.equal(JSON.stringify(f.service.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all()), before);
      assert.equal(f.service.store.cursor(conversation.conversationId), cursor);
      assert.equal(f.service.store.all('execution').length, 0);
      await assert.rejects(runtime.harness.snapshot(HostExecutionIntentsDoc, root.id, BACKGROUND_CONTEXT), /Session failed/i);
      // Official 1.4 fails the owner after a Storage commit error. Prove rollback
      // through an independent disk reader, rather than the failed Session's cache.
      await runtime.close();
      runtime = undefined;
      reader = await Harness.open(await openDurableStorage(join(f.directory, 'durable.sqlite')),
        { models, registry: createRegistry(), settings: { compaction: { enabled: false }, retry: { enabled: false } } }, BACKGROUND_CONTEXT);
      const document = await reader.snapshot(HostExecutionIntentsDoc, root.id, BACKGROUND_CONTEXT);
      assert.equal(document?.intents[intent.value.identityKey], undefined);
      await reader.close(BACKGROUND_CONTEXT);
      reader = undefined;
      if (membership) {
        f.service.store.put('membership', 'owner:' + f.project.projectId, membership);
        runtime = await openRuntime();
        const retry = await runtime.host.admission.admit(context, intent.value);
        assert.ok(retry.ok);
        assert.equal((await runtime.harness.snapshot(HostExecutionIntentsDoc, root.id, BACKGROUND_CONTEXT))?.intents[intent.value.identityKey]?.commandDigest, intent.value.commandDigest);
        assert.equal(f.service.store.all('execution').length, 1, 'new owner admits the original intent exactly once');
      }
    }
  } finally { resume?.(); await unlock; await reader?.close(BACKGROUND_CONTEXT); await runtime?.close(); await f.close(); }
});
