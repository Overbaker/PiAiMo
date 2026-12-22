// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { HostApi } from '@aimo/host-api';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createRegistry, Harness, MemoryStorage, type ConversationDocToken, type Extension, type HarnessOptions, type JsonObject } from '@earendil-works/pi-durable';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { createAimoCore, IdentityDoc, PromptContextDoc, aimoDocuments, ScopeDoc } from '../src/index.js';

export const identity = { tenant: 'tenant', principalId: 'parent', projectId: 'project', conversationId: 'conversation' };
export const ctx = BACKGROUND_CONTEXT;
const unused = async (): Promise<never> => { throw new Error('Unexpected host service call'); };

export function fakeHost(): HostApi {
  return {
    admission: { prepare: unused, admit: unused },
    executions: {
      status: unused, wait: unused, reconcile: unused, cancel: unused, get: unused, byIdentity: unused,
      unresolved: unused, pendingLinks: unused, markLinked: unused, acknowledgeReceipt: unused,
    },
    artifacts: { read: unused, authorize: unused, store: unused },
    snapshot: { build: unused, read: unused, refresh: unused, pages: unused },
    scope: { read: unused, propose: unused, apply: unused },
    questions: { ask: unused, answer: unused },
    delivery: { complete: unused }, environment: unused, progress: { subscribe: unused },
  };
}

export async function withDirectory<T>(use: (path: string) => Promise<T>): Promise<T> {
  const path = await mkdtemp(new URL('../.test-', import.meta.url).pathname);
  try { return await use(path); } finally { await rm(path, { recursive: true, force: true }); }
}

export async function openCore(host = fakeHost(), env?: HarnessOptions['env'], installOrder?: Extension[]) {
  const core = createAimoCore(host, { codingTools: CodingTools.tools! });
  const registry = createRegistry();
  for (const extension of installOrder ?? [CodingTools, core]) registry.install(extension);
  const faux = fauxProvider({ models: [{ id: 'parent', reasoning: false, input: ['text', 'image'] }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const harness = await Harness.open(new MemoryStorage(), {
    models, registry, env, settings: { compaction: { enabled: false }, retry: { enabled: false } },
  }, ctx);
  const root = await harness.root(ctx, {
    agent: { extensions: [core, CodingTools], model: { provider: faux.getModel().provider, modelId: 'parent' } },
    init: async (tx, conversationId) => {
      Object.assign(await tx.doc(IdentityDoc, conversationId), identity);
      await tx.doc(PromptContextDoc, conversationId);
      await tx.doc(ScopeDoc, conversationId);
      await tx.doc(aimoDocuments['aimo.pair']);
      const { 'aimo.pair': _pair, ...conversationDocuments } = aimoDocuments;
      const tokens: ConversationDocToken<JsonObject>[] = Object.values(conversationDocuments);
      for (const document of tokens) await tx.doc(document, conversationId);
    },
  });
  let ordinal = 0;
  return {
    harness, root, faux, core, registry,
    async call(name: string, args: JsonObject) {
      const id = `call-${++ordinal}`;
      faux.setResponses([fauxAssistantMessage(fauxToolCall(name, args, { id }), { stopReason: 'toolUse' }), fauxAssistantMessage('done')]);
      const submission = await root.submit({ type: 'input', content: `Run ${name}` }, ctx);
      assert.equal((await submission.wait(ctx)).status, 'done');
      const messages = (await root.context(ctx)).messages;
      const result = messages.find(message => message.role === 'toolResult' && message.toolCallId === id);
      assert.ok(result?.role === 'toolResult');
      return result;
    },
    close: () => harness.close(ctx),
  };
}
