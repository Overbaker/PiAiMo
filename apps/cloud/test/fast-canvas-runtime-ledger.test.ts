// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Harness, MemoryStorage, createRegistry, createModels, BACKGROUND_CONTEXT, defineDoc, fauxAssistantMessage } from '../../../packages/durable-host/test/pi-support.js';
import { fastCanvasRuntime } from '../src/durable/fast-canvas-runtime.js';
import type { FastCanvasTaskInput } from '../src/durable/fast-canvas-task.js';
import { FAST_CANVAS_COHORT_V2 } from './support/fast-canvas-cohort-v2.js';

const Jobs = defineDoc<any>({ checkpointWhen: () => false, kind: 'aimo.canvas_fast_jobs', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ requests: {}, active: {} }) });

for (const mode of ['routing', 'mismatched-receipt', 'historical-no-routing'] as const) {
  test(`runtime ledger survives interruption before answer memo: ${mode}`, async t => {
    const storage = new MemoryStorage();
    const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry() }, BACKGROUND_CONTEXT);
    t.after(() => harness.close(BACKGROUND_CONTEXT));
    const conversation = await harness.createConversation({ ownership: { kind: 'ownerless' } }, BACKGROUND_CONTEXT);
    const input: FastCanvasTaskInput = {
      identity: { tenant: 'tenant', principalId: 'owner', projectId: 'project', conversationId: 'logical' },
      runId: 'run', requestId: 'user:request', canvasOnly: true,
      input: FAST_CANVAS_COHORT_V2[0]!.input,
      model: { provider: 'openrouter', id: 'fast', configRevision: 'frozen', ...(mode === 'historical-no-routing' ? {} : { providerRouting: { sort: 'latency' as const } }) },
    };
    const record = { principalId: 'owner', projectId: 'project', run: { conversationId: 'logical', phase: 'answering', cancelSummary: { requested: false }, deliveryPolicy: { deadlineAt: new Date(Date.now() + 60000).toISOString() } } };
    const service = { store: { require: () => record, get: (kind: string) => kind === 'durable_active_run' ? 'run' : undefined } };
    let calls = 0;
    const role = { ...input.model, thinkingLevel: 'low' };
    const models = { roles: { canvasPlanner: role }, models: {
      getModel: () => ({ id: 'fast', provider: 'openrouter' }), checkAuth: async () => true,
      completeSimple: async () => { calls++; return fauxAssistantMessage(JSON.stringify(FAST_CANVAS_COHORT_V2[0]!.expected)); },
    } };
    const mounted = { harness, storage, services: { authority: { authorize: () => ({ ok: true, value: undefined }) } } };
    const adapter = fastCanvasRuntime(service as any, models as any, {} as any, () => mounted as any, () => conversation.id);
    adapter.start(); t.after(() => adapter.close());
    await harness.commit(async tx => { (await tx.doc(Jobs, conversation.id)).requests[input.requestId] = { taskId: 7, runId: input.runId }; }, BACKGROUND_CONTEXT);
    const task = adapter.extension.tasks![0]!;
    const memos = new Map<string, unknown>([['captured-input', structuredClone(input)]]);
    let interrupt = true, checkpoint: any;
    const executor = {
      taskId: 7, signal: new AbortController().signal,
      memo: async (key: string, value: unknown, _context?: unknown) => {
        if (key === 'provider-answer' && _context !== undefined && interrupt) throw new Error('simulated shutdown before provider-answer memo');
        if (_context !== undefined) memos.set(key, value);
        return memos.get(key);
      },
      commit: async (work: () => unknown) => { checkpoint = await work(); },
    };
    const phase = task.definition.phases.plan!;
    await assert.rejects(phase({ input } as any, executor as any, BACKGROUND_CONTEXT), /simulated shutdown/);
    assert.equal(calls, 1);
    assert.equal(memos.has('provider-answer'), false);
    const saved = await harness.snapshot(Jobs, conversation.id, BACKGROUND_CONTEXT);
    assert.ok(saved.requests[input.requestId].modelEntry);
    const ledger = (await storage.entry(conversation.id, saved.requests[input.requestId].modelEntry, BACKGROUND_CONTEXT))!.entry;
    assert.equal(ledger.kind, 'aimo.canvas_model');
    assert.deepEqual((ledger.data as any).modelResolution, input.model);
    assert.ok((ledger.data as any).model[0].usage);
    if (mode === 'mismatched-receipt') {
      await harness.commit(async tx => {
        const entry = await tx.appendEntry(conversation.id, { kind: 'aimo.canvas_model', data: { ...(ledger.data as any), modelResolution: { ...input.model, providerRouting: { sort: 'throughput' } } } });
        (await tx.doc(Jobs, conversation.id)).requests[input.requestId].modelEntry = Number(entry.id);
      }, BACKGROUND_CONTEXT);
    }
    // A changed current role must not replace a valid historical receipt's frozen identity.
    if (mode === 'historical-no-routing') Object.assign(role, { providerRouting: { sort: 'latency' } });
    interrupt = false;
    await phase({ input } as any, executor as any, BACKGROUND_CONTEXT);
    assert.equal(calls, 1, 'recovery must not send another provider request');
    assert.equal(checkpoint.checkpoint.phase, mode === 'mismatched-receipt' ? 'fallback' : 'apply');
    if (mode === 'mismatched-receipt') {
      assert.equal(checkpoint.checkpoint.reason, 'model_failed');
      assert.equal(memos.has('provider-answer'), false);
    } else {
      assert.equal(checkpoint.checkpoint.plan.status, 'planned');
      assert.deepEqual(checkpoint.checkpoint.captured.model, input.model);
      assert.ok(memos.has('provider-answer'));
      assert.equal((await storage.scanEntries({ conversationId: conversation.id }, 100, undefined, BACKGROUND_CONTEXT)).items.filter(entry => entry.kind === 'aimo.canvas_model').length, 1);
    }
  });
}
