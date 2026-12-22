// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Harness, createRegistry, defineExtension, MemoryStorage, configure, type Storage, type Tx, type ToolRegistration } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxProvider, fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { createExtension, IdentityDoc, ScopeDoc, StatusDoc, defaultLimits, type WorkPackage, type WorkerServices } from '../src/index.js';
import type { HostApi } from '@aimo/host-api';

export { BACKGROUND_CONTEXT as context };
export const packageOf = (id: string): WorkPackage => ({ id, purpose: 'Do ' + id, scope: [{ targetRef: 'A', role: 'reference' }], inputRefs: [], dependsOn: [], role: 'workerFast' });
export async function fixture(options: { storage?: Storage; services?: Partial<WorkerServices>; response?: Parameters<ReturnType<typeof fauxProvider>['setResponses']>[0]; tools?: ToolRegistration[] } = {}) {
  const models = createModels(), faux = fauxProvider(); faux.setResponses(options.response ?? [fauxAssistantMessage('worker result'), fauxAssistantMessage('worker result')]); models.setProvider(faux.provider);
  const storage = options.storage ?? new MemoryStorage();
  const services: WorkerServices = { limits: defaultLimits, resolve: role => ({ role, provider: faux.provider.id, id: faux.getModel().id, model: { provider: faux.provider.id, modelId: faux.getModel().id }, configRevision: 'test' }),
    runKey: () => 'run-1', authorize: async () => true, ...options.services };
  const host = { scope: { read: async () => ({ ok: true, value: { revision: 1, entries: [{ targetRef: 'A', role: 'editable' }] } }) }, artifacts: { authorize: async () => ({ ok: true, value: undefined }) } } as unknown as HostApi;
  const registry = createRegistry(); registry.install(defineExtension({ name: 'aimo-core', tools: options.tools }));
  const extension = createExtension(host, services); registry.install(extension);
  const reports: unknown[] = [];
  const harness = await Harness.open(storage, { models, registry, settings: { model: { provider: faux.provider.id, modelId: faux.getModel().id } }, onReport: e => reports.push(e) }, BACKGROUND_CONTEXT);
  const existing = (await storage.scanConversations({}, 100, undefined, BACKGROUND_CONTEXT)).items.find(value => !value.owner && Number(value.id) !== 1);
  const conversation = existing ? (await harness.conversation(existing.id, BACKGROUND_CONTEXT))! : await harness.createConversation({ ownership: { kind: 'ownerless' }, init: async (tx, id) => {
    Object.assign(await tx.doc(IdentityDoc, id), { tenant: 'tenant', principalId: 'user', projectId: 'project', conversationId: 'parent' });
    Object.assign(await tx.doc(ScopeDoc, id), { revision: 1, entries: [{ targetRef: 'A', role: 'editable' }] });
    await tx.doc(StatusDoc, id); await configure(tx, id, { extensions: registry.snapshot().installed() });
  } }, BACKGROUND_CONTEXT);
  const tool = extension.tools![0]!;
  const delegate = (packages = [packageOf('p')], callId = 'call-1', commit?: (change: (tx: Tx) => unknown | Promise<unknown>) => Promise<unknown>) => tool.execute({ packages }, {
    conversationId: conversation.id, callId, registry: registry.snapshot(),
    snapshot: harness.snapshot.bind(harness), commit: commit ?? (change => conversation.commit(change, BACKGROUND_CONTEXT)),
  } as never, BACKGROUND_CONTEXT);
  return { faux, harness, storage, conversation, delegate, services, host, reports, extension, registry };
}
