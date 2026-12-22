// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Harness, MemoryStorage, configure, createRegistry, defineExtension, type Storage } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { WorkflowTaskRuntime } from '@aimo/durable-host';
import type { HostApi, FrozenWorkflow, WorkflowDomainServices, WorkflowNode, LedgerExecution, WorkflowState, ExecutionReceipt, ExecuteInput } from '@aimo/host-api';
import { createExtension } from '../src/index.js';
export { context };
export const frozenOf = (nodes: WorkflowNode[]): FrozenWorkflow => ({ runId: 'run-1', graphHash: 'graph-1', bindingRevision: 1, identity: { tenant: 'tenant', projectId: 'project', principalId: 'owner', conversationId: 'logical' }, inputs: { value: 1 }, nodes, domain: { graph: nodes } as never });
export const nodeOf = (id: string, target = 'A', writes = false, dependencies: string[] = []): WorkflowNode => ({ id, target, dependencies, planning: 'deterministic', effects: writes ? 'writes_host' : 'read_only', contract: { id, ports: [] } });
export type State = { executions: Map<string, LedgerExecution>; admitted: string[]; finished: string[]; generations: Map<string, number>; projections: WorkflowState[]; crash?: 'before-allocation' | 'allocation' | 'dispatch' | 'receipt'; invalid?: string; held?: boolean; reached?: () => void };
export async function fixture(options: { storage?: Storage; state?: State; selected?: boolean } = {}) {
  const writes = new Set<string>();
  const state = options.state ?? { executions: new Map(), admitted: [], finished: [], generations: new Map(), projections: [] }, signals = new Map<string, AbortSignal>();
  const models = createModels(), faux = fauxProvider(); faux.setResponses([fauxAssistantMessage('unexpected parent')]); models.setProvider(faux.provider);
  const backing = options.storage ?? new MemoryStorage();
  const storage = new Proxy(backing, { get(target, key) { if (key === 'close') return async () => undefined; const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; } });
  const crash = async (boundary: State['crash'], signal?: AbortSignal) => {
    if (state.crash !== boundary) return;
    state.reached?.(); await new Promise<void>(resolve => { if (signal?.aborted) resolve(); else signal?.addEventListener('abort', () => resolve(), { once: true }); }); throw new Error('process_stopped');
  };
  const host = {
    admission: {
      async prepare(_context: unknown, identity: { taskId: string; callId: string }, input: ExecuteInput) { return { ok: true, value: { identityKey: JSON.stringify(identity), identity, input, commandDigest: JSON.stringify(input), normalizedCommand: { ...input, affectedTargets: [{ targetRef: input.targetRef, write: input.call.kind === 'operation' && writes.has(input.call.name) }] } } }; },
      async admit(bound: { signal?: AbortSignal }, intent: any) {
        const previous = state.executions.get(intent.identityKey);
        if (previous) return { ok: true, value: { executionId: previous.executionId, identityKey: intent.identityKey, status: 'existing', targetRef: intent.input.targetRef } };
        signals.set(intent.input.call.name, bound.signal!);
        await crash('before-allocation', bound.signal);
        const executionId = 'exec-' + state.executions.size;
        const execution: LedgerExecution = { executionId, identityKey: intent.identityKey, commandDigest: intent.commandDigest, targetRef: intent.input.targetRef, incarnation: 'one', linkState: 'linked', progress: { stage: 'admitted', elapsedMs: 0, lastObservedAt: '', uiThread: 'idle' } };
        state.executions.set(intent.identityKey, execution); await crash('allocation', bound.signal);
        if (intent.input.call.expectedGeneration !== undefined || intent.input.call.afterReceipt !== undefined) throw new Error('workflow_generation_in_identity');
        state.admitted.push(intent.identity.callId);
        const generation = (state.generations.get(intent.input.targetRef) ?? 0) + (writes.has(intent.input.call.name) ? 1 : 0); state.generations.set(intent.input.targetRef, generation);
        execution.receipt = { receiptId: executionId + ':receipt', outcome: 'succeeded', generation, artifacts: [{ artifactId: executionId, version: 1 }], report: {} };
        await crash('dispatch', bound.signal);
        return { ok: true, value: { executionId, identityKey: intent.identityKey, status: 'admitted', targetRef: intent.input.targetRef } };
      },
    },
    executions: {
      async byIdentity(_bound: unknown, key: string) { return { ok: true, value: state.executions.get(key) }; },
      async reconcile(_bound: unknown, ids: string[]) { return { ok: true, value: Object.fromEntries([...state.executions.values()].filter(value => ids.includes(value.executionId) && value.receipt).map(value => [value.executionId, value.receipt])) }; },
      async wait(bound: { signal?: AbortSignal }) { state.reached?.(); await new Promise<void>(resolve => { if (bound.signal?.aborted) resolve(); else bound.signal?.addEventListener('abort', () => resolve(), { once: true }); }); throw new Error('stopped'); },
      async cancel() { return { ok: true, value: {} }; },
    },
    artifacts: { async authorize(_bound: unknown, ref: { artifactId: string }) { return ref.artifactId === 'unrelated' ? { ok: false, error: { code: 'unauthorized', message: 'unrelated' } } : { ok: true, value: undefined }; } },
  } as unknown as HostApi;
  const services: WorkflowDomainServices = {
    async validate(frozen, node) { if (state.invalid && state.invalid !== 'unrelated') throw new Error(state.invalid); if (node.contract.id !== node.id || frozen.bindingRevision !== 1) throw new Error('stale_contract'); },
    async prepare(_frozen, node) { if (node.effects === 'writes_host') writes.add(node.id); return { input: { targetRef: node.target, call: { kind: 'operation', name: node.id, version: '1' } }, cacheParts: { node: node.id } }; },
    async adaptive() { throw new Error('adaptive'); },
    async finish(_frozen, node, ids, _parts, signal) {
      state.finished.push(node.id); await crash('receipt', signal);
      if (state.held) { state.reached?.(); await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true })); throw new Error('stopped'); }
      return { executionIds: ids, artifacts: [{ artifactId: state.invalid === 'unrelated' ? 'unrelated' : ids[0]!, version: 1 }], outputs: { value: node.id } };
    }, bind() {}, project(value) { state.projections.push(structuredClone(value)); }, async checkAdaptive() { return false; },
  };
  host.designWorkflows = services;
  const registry = createRegistry(); registry.install(defineExtension({ name: 'aimo-core' })); registry.install(createExtension(host));
  const reports: unknown[] = [];
  const harness = await Harness.open(storage, { models, registry, settings: { model: { provider: faux.provider.id, modelId: faux.getModel().id } }, onReport: value => reports.push(value) }, context);
  const existing = (await storage.scanConversations({}, 100, undefined, context)).items.find(value => Number(value.id) > 1);
  const conversation = existing ? (await harness.conversation(existing.id, context))! : await harness.createConversation({ ownership: { kind: 'ownerless' }, init: async (tx, id) => { await configure(tx, id, { extensions: registry.snapshot().installed().filter(extension => options.selected !== false || extension.name !== 'design-workflows') }); } }, context);
  const runtime = new WorkflowTaskRuntime(harness, host, () => conversation.id);
  return { harness, storage, conversation, state, reports, host, services, runtime };
}
