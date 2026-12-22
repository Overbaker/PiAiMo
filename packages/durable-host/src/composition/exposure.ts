// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { AgentDoc, defineDoc, type ConversationId, type Cursor, type Harness, type JsonObject, type RegistrySnapshot, type Tx } from '@earendil-works/pi-durable';
import { object, strings } from './manifest.js';

export interface OperationExposureSettings {
  readonly version: number;
  readonly deferred: readonly string[];
}
const DeferredTools = defineDoc<{ activated: string[]; selections: JsonObject }>({ checkpointWhen: () => false,
  kind: 'aimo.exposure_bindings', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ activated: [], selections: {} }),
});
const deferredNames = (registry: RegistrySnapshot) => registry.tools()
  .filter(({ extension, tool }) => extension.name === 'aimo-core' && tool.name.startsWith('aimo_deferred_')).map(({ tool }) => tool.name);

export function parseOperationExposure(value: unknown): OperationExposureSettings {
  const exposure = object(value, 'Operation exposure');
  if (!Number.isSafeInteger(exposure.version) || Number(exposure.version) < 1) throw new Error('exposure.version must be a positive safe integer');
  const deferred = strings(exposure.deferred, 'exposure.deferred');
  if (deferred.some(id => !/^.+\/.+\/.+\/.+@.+$/.test(id))) throw new Error('exposure.deferred must contain stable operation ids');
  return { version: Number(exposure.version), deferred };
}

export async function initializeDeferredTools(tx: Tx, id: ConversationId, registry: RegistrySnapshot, created = false): Promise<void> {
  const registered = deferredNames(registry);
  if (!registered.length) return;
  const bindings = await tx.doc(DeferredTools, id);
  const names = created ? registered : registered.filter(name => !bindings.activated.includes(name));
  const agent = await tx.doc(AgentDoc, id);
  if (agent.tools === undefined) agent.tools = { remove: names };
  else if (Array.isArray(agent.tools)) agent.tools = agent.tools.filter(name => !names.includes(name));
  else agent.tools.remove = [...new Set([...agent.tools.remove, ...names])];
}

export async function initializeExistingDeferredTools(harness: Pick<Harness, 'commit'>, registry: RegistrySnapshot, context: Parameters<Harness['commit']>[1]): Promise<void> {
  if (!deferredNames(registry).length) return;
  await harness.commit(async tx => {
    let cursor: Cursor | undefined;
    do {
      const page = await tx.scanConversations({}, 100, cursor);
      for (const conversation of page.items) await initializeDeferredTools(tx, conversation.id, registry);
      cursor = page.next;
    } while (cursor !== undefined);
  }, context);
}
