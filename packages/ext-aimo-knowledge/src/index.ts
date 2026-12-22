// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { KnowledgeInputSchema, type HostApi } from '@aimo/host-api';
import { defineDoc, defineExtension, defineTool, type JsonObject } from '@earendil-works/pi-durable';
import { bind, result } from './identity.js';

export const manifest = { name: 'aimo-knowledge', version: '0.1.0', order: 10, dependsOn: ['aimo-core'] } as const;
export const KnowledgeRecall = defineDoc<{ recalls: Record<string, { action: string; sourceIds: string[] }> } & JsonObject>({ checkpointWhen: () => false,
  kind: 'aimo.knowledge_recall', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ recalls: {} }),
});
export const documents = [KnowledgeRecall] as const;
export function createExtension(host: HostApi) {
  return defineExtension({ name: manifest.name, tools: [defineTool({
    name: 'aimo_knowledge', description: 'Search or read authorized project knowledge, inspect index jobs, or enqueue delegated sources under the project ingest policy. Missing backend is unavailable, not empty.',
    parameters: KnowledgeInputSchema, replay: 'safe',
    async execute(input, api, context) {
      const bound = await bind(api, context);
      if (!bound.ok) return result(bound);
      if (!host.knowledge) return result({ ok: false, error: { code: 'knowledge_unavailable', message: 'Project knowledge is unavailable.' } });
      const response = await host.knowledge.request(bound.value, { taskId: String(api.taskId), callId: api.callId }, input);
      if (response.ok && (input.action === 'search' || input.action === 'read')) {
        const value = response.value as { sourceId?: string; results?: { sourceId: string }[] };
        await api.commit(async tx => {
          const doc = await tx.doc(KnowledgeRecall, api.conversationId);
          doc.recalls[api.callId] = { action: input.action, sourceIds: value.sourceId ? [value.sourceId] : value.results?.map(hit => hit.sourceId) ?? (input.action === 'read' ? [input.sourceId] : []) };
        }, context);
      }
      return result(response);
    },
  })] });
}
