// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createRegistry, Harness, MemoryStorage, type Extension, type JsonObject, type ConversationInit, type Storage } from '@earendil-works/pi-durable';
import { Identity } from '../src/identity.js';
export const ctx = BACKGROUND_CONTEXT;
export const identity = { tenant: 'project', principalId: 'owner', projectId: 'project', conversationId: 'conversation' };
export async function open(extensions: Extension[], selected = extensions, init?: ConversationInit, storage: Storage = new MemoryStorage()) {
  const registry = createRegistry();
  for (const extension of extensions) registry.install(extension);
  const faux = fauxProvider({ models: [{ id: 'parent', input: ['text'], reasoning: false }, { id: 'capture', input: ['text'], reasoning: false }] });
  const models = createModels(); models.setProvider(faux.provider);
  const harness = await Harness.open(storage, { registry, models, settings: { compaction: { enabled: false }, retry: { enabled: false } } }, ctx);
  const root = await harness.root(ctx, { agent: { extensions: selected, model: { provider: faux.provider.id, modelId: 'parent' } },
    init: async (tx, id) => { Object.assign(await tx.doc(Identity, id), identity); await init?.(tx, id); } });
  let ordinal = 0;
  return { harness, root, faux, registry, models,
    async call(name: string, args: JsonObject) {
      const id = 'call-' + ++ordinal;
      faux.setResponses([fauxAssistantMessage(fauxToolCall(name, args, { id }), { stopReason: 'toolUse' }), fauxAssistantMessage('done')]);
      const submission = await root.submit({ type: 'input', content: 'Run ' + name }, ctx);
      assert.equal((await submission.wait(ctx)).status, 'done');
      const messages = (await root.context(ctx)).messages;
      const result = messages.find(message => message.role === 'toolResult' && message.toolCallId === id);
      assert.ok(result?.role === 'toolResult'); return result;
    },
    close: () => harness.close(ctx),
  };
}
