// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import type { ExecutionReceipt, HostApi, HostContext, LedgerExecution } from '@aimo/host-api';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { createRegistry, defineExtension, Harness, MemoryStorage } from '@earendil-works/pi-durable';

import { ExecutionReceiptRuntime, createHostExecutionTracker, RuntimeIdentity, RuntimeStatus, RuntimeReceipts,
  RuntimeLinks, type ReceiptBoundary, type TrackerPorts } from '../src/runtime/index.js';

export const context: HostContext = { tenant: 'tenant', principalId: 'parent', projectId: 'project', conversationId: 'conversation' };
export const ctx = BACKGROUND_CONTEXT;
export const receipt = (id: string, revision = 1): ExecutionReceipt => ({ receiptId: `receipt:${id}:${revision}`, outcome: 'succeeded',
  artifacts: [], report: { text: `result ${id}` }, generation: revision });

export async function runtimeFixture(state: 'idle' | 'stopped' | 'delivered' | 'answering' = 'stopped', memory = new MemoryStorage()) {
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses(Array.from({ length: 30 }, () => fauxAssistantMessage('received')));
  const registry = createRegistry();
  let resolvePorts!: (ports: TrackerPorts) => void;
  const ready = new Promise<TrackerPorts>(resolve => { resolvePorts = resolve; });
  const tracker = createHostExecutionTracker(() => ready);
  const extension = defineExtension({ name: 'runtime-test', tasks: [tracker] }); registry.install(extension);
  const harness = await Harness.open(memory, { models, registry,
    settings: { progress: { persistWithinMs: 0 }, compaction: { enabled: false }, retry: { enabled: false } } }, ctx);
  const root = await harness.root(ctx, { agent: { extensions: [extension], model: { provider: faux.provider.id, modelId: faux.getModel().id } },
    init: async (tx, id) => {
      Object.assign(await tx.doc(RuntimeIdentity, id), context);
      (await tx.doc(RuntimeStatus, id)).state = state;
      await tx.doc(RuntimeReceipts, id); await tx.doc(RuntimeLinks, id);
    },
  });
  const records = new Map<string, LedgerExecution>();
  const waiters = new Map<string, Set<() => void>>();
  let crash: ReceiptBoundary | undefined;
  let acknowledgements = 0;
  const host = { executions: {
    async get(_context: HostContext, id: string) {
      const record = records.get(id);
      return record ? { ok: true as const, value: structuredClone(record) } : { ok: false as const, error: { code: 'execution_unknown' as const, message: id } };
    },
    async wait(bound: HostContext, ids: string[]) {
      for (const id of ids) if (!records.get(id)?.receipt) await new Promise<void>((resolve, reject) => {
        const done = () => { cleanup(); resolve(); };
        const aborted = () => { cleanup(); reject(bound.signal?.reason); };
        const cleanup = () => { waiters.get(id)?.delete(done); bound.signal?.removeEventListener('abort', aborted); };
        if (!waiters.has(id)) waiters.set(id, new Set()); waiters.get(id)!.add(done);
        bound.signal?.addEventListener('abort', aborted, { once: true });
        if (bound.signal?.aborted) aborted();
      });
      return { ok: true as const, value: { receipts: Object.fromEntries(ids.map(id => [id, records.get(id)!.receipt!])), pendingExecutionIds: [] } };
    },
    async acknowledgeReceipt(_context: HostContext, id: string, revision: number) {
      const proof = await harness.snapshot(RuntimeReceipts, root.id, ctx);
      assert.ok(['queued', 'placed', 'written'].includes(proof?.receipts[`receipt:${id}:${revision}`]?.state ?? ''));
      acknowledgements++; return { ok: true as const, value: undefined };
    },
  } } as unknown as HostApi;
  let tail: Promise<unknown> = Promise.resolve();
  const gate = { run<T>(_context: HostContext, work: () => Promise<T>): Promise<T> {
    const result = tail.catch(() => {}).then(work); tail = result; return result;
  } };
  const receipts = new ExecutionReceiptRuntime({ harness, host, gate, conversationId: () => root.id,
    crash: boundary => { if (crash === boundary) { crash = undefined; throw new Error(`crash:${boundary}`); } },
  });
  resolvePorts({ host, receipts });
  return { harness, registry, memory, root, faux, host, gate, tracker, receipts, records,
    get acknowledgements() { return acknowledgements; },
    setCrash(value: ReceiptBoundary) { crash = value; },
    async admit(id: string) {
      records.set(id, { executionId: id, targetRef: 'target', incarnation: 'incarnation', identityKey: id, commandDigest: id, linkState: 'linked',
        progress: { stage: 'running', elapsedMs: 0, lastObservedAt: new Date().toISOString(), uiThread: 'unknown' } });
      return harness.commit(async tx => {
        const links = await tx.doc(RuntimeLinks, root.id); links.links[id] = { executionId: id, state: 'linked' };
        const status = await tx.doc(RuntimeStatus, root.id); status.runningExecutions++;
        return tx.createTask(tracker, { executionId: id, ...context }, { conversationId: root.id, ownership: { kind: 'conversation' }, background: true });
      }, ctx);
    },
    settle(id: string, revision = 1) {
      const current = records.get(id)!;
      current.receipt = receipt(id, revision); current.settlementRevision = revision;
      current.progress = { ...current.progress, stage: 'succeeded', outcome: 'succeeded' };
      for (const done of waiters.get(id) ?? []) done();
      return current.receipt;
    },
    close: () => harness.close(ctx),
  };
}
