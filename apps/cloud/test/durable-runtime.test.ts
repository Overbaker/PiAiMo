// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '../../../packages/durable-host/test/pi-support.js';
import { NodeExecutionEnv } from '../../../packages/durable-host/test/pi-support.js';
import { defineExtension } from '../../../packages/durable-host/test/pi-support.js';
import { startDurableRuntime } from '../src/durable/runtime.js';
import { Artifacts } from '../src/artifacts.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';
import type { ExecutionRecord } from '../src/records.js';
import { executeTool } from '../../../packages/ext-aimo-core/src/tools/execute.js';
import { RuntimeIdentity, RuntimeStatus, RuntimeReceipts } from '../../../packages/durable-host/src/runtime/index.js';
import { context, fixture, actor, resolved } from './host-l0-fixture.js';

const { createModels } = await import('../../../packages/durable-host/test/pi-support.js');
const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('../../../packages/durable-host/test/pi-support.js');

test('cloud runtime mounts L0, registers the real tracker, settles atomically and stops without cancelling host work', { timeout: 10_000 }, async () => {
  const f = await fixture();
  const directory = await mkdtemp(new URL('./.durable-runtime-', import.meta.url).pathname);
  let runtime: Awaited<ReturnType<typeof startDurableRuntime>> | undefined;
  try {
    const incarnation = targetIncarnation(resolved.target), ref = targetReference('device', incarnation);
    const target = { targetRef: ref, incarnation, generation: 1, deviceId: 'device', host: 'router', documentId: 'router', displayName: 'Router', profileKey: 'profile' };
    const sessions = {
      store: f.store, auth: f.auth, artifacts: new Artifacts(f.store, f.auth, 'http://fixture.invalid', () => {}),
      conversationRecord: () => ({ summary: { projectId: 'project' } }),
      getWorkingSet: () => ({ conversationId: 'conversation', revision: 0, routingMode: 'auto', updatedAt: new Date().toISOString(),
        entries: [{ entryId: 'entry', target: resolved.target, role: 'edit', label: 'Router' }] }),
      getExecutionResult(_actor: unknown, id: string) {
        const record = f.store.get<ExecutionRecord>('execution', id)!;
        return record.result ?? { snapshot: record.snapshot, report: null, sourceEvidence: 'unresolved' };
      },
      devices: {
        observed: () => ({ targets: { deviceId: 'device', completeness: 'complete', observedAt: null,
          targets: [{ target: resolved.target, availability: 'Ready' }] }, capabilities: resolved.catalog }),
        submit(record: ExecutionRecord) { record.sent = true; f.store.put('execution', record.submit.executionId, record); }, control() {},
        async wait() { throw new Error('No legacy waits.'); }, async reconcile() { throw new Error('No reconciliation required.'); },
      },
    };
    f.store.put('run', 'run', { projectId: 'project', principalId: 'principal', run: { conversationId: 'conversation' } });
    const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
    const errors: unknown[] = [];
    let conversationId = f.conversation.id;
    runtime = await startDurableRuntime({ storagePath: join(directory, 'durable.sqlite'), lockPath: join(directory, 'owner.sqlite'), models,
      settings: { compaction: { enabled: false }, retry: { enabled: false } }, extensions: host => [defineExtension({ name: 'tool-test', tools: [executeTool(host)] })],
      conversationId: () => conversationId, onError: error => errors.push(error),
      services: { sessions: sessions as never, snapshot: { observedTargets: async () => ({ ok: true, value: [target] }),
        checkTarget: async () => ({ ok: true, value: target }) } as never,
        pairId: 'pair', actor: () => actor, tenantOfProject: () => 'tenant', runForTask: () => 'run', code: async () => '',
        approvalMode: () => 'ask', createdTarget: () => false, scopeDecisionAuthorized: () => false, interactions: { questions: {} as never, delivery: {} as never,
          environment: async bound => ({ ok: true, value: new Proxy(new NodeExecutionEnv({ cwd: directory }), {
            get(target, key) { if (key === 'id') return bound.conversationId; const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; },
          }) }),
        },
        onError: error => errors.push(error),
      },
    });
    assert.ok(runtime.registry.snapshot().task('aimo.host-execution'));
    const root = await runtime.harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id } },
      init: async (tx, id) => { Object.assign(await tx.doc(RuntimeIdentity, id), context); await tx.doc(RuntimeStatus, id); await tx.doc(RuntimeReceipts, id); },
    });
    conversationId = root.id;
    faux.setResponses([fauxAssistantMessage(fauxToolCall('aimo_execute', { targetRef: ref, call: { kind: 'operation', name: 'read', version: '1' } }, { id: 'execute' }), { stopReason: 'toolUse' }), fauxAssistantMessage('admitted')]);
    const input = await runtime.receipts.submit(context, { type: 'input', content: 'Read host state' });
    assert.equal((await input.wait(BACKGROUND_CONTEXT)).status, 'done');
    assert.equal(runtime.services.ledger.links().length, 1);
    const id = runtime.services.ledger.links()[0]!.executionId;
    const link = await runtime.harness.commit(async tx => {
      const tasks = await tx.scanTasks({ conversationId, kind: 'aimo.host-execution' }, 100);
      return tasks.items[0]!;
    }, BACKGROUND_CONTEXT);
    assert.equal(link.background, true);
    await runtime.stop(context);
    assert.equal(f.store.get<ExecutionRecord>('execution', id)!.cancelRequested, false);
    const record = f.store.get<ExecutionRecord>('execution', id)!;
    record.snapshot = { ...record.snapshot, revision: 1, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete' };
    record.result = { snapshot: record.snapshot, report: null, sourceEvidence: 'router_response' };
    f.store.transaction(() => runtime!.recordGatewaySettlement(record));
    assert.equal(f.store.get<ExecutionRecord>('execution', id)?.result?.snapshot.outcome, 'succeeded');
    assert.equal(f.store.all('notification_outbox').length, 1);
    const drain = runtime.services.outboxes.drain();
    const completed = await runtime.harness.waitForTask(link.id, BACKGROUND_CONTEXT);
    await drain;
    assert.equal(completed.state.outcome.status, 'completed');
    const proof = await runtime.harness.snapshot(RuntimeReceipts, root.id, BACKGROUND_CONTEXT);
    assert.equal(proof?.receipts[`receipt:${id}:1`]?.state, 'written');
    assert.equal(faux.state.callCount, 2);
    assert.equal(f.store.all<{ state: string }>('notification_outbox')[0]!.state, 'acked');
    assert.deepEqual(errors, []);
  } finally { await runtime?.close(); await f.close(); await rm(directory, { recursive: true, force: true }); }
});
