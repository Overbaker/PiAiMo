// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { AimoCheckpointInputSchema, type HostApi, type JsonValue } from '@aimo/host-api';
import { defineDoc, defineTool, type EntryId, type JsonObject, type ToolRegistration } from '@earendil-works/pi-durable';
import { hostContext, toolResult } from '../host.js';

export const CheckpointDoc = defineDoc<{ batches: Record<string, { payload: string; entryId: EntryId }> } & JsonObject>({ checkpointWhen: () => false,
  kind: 'aimo.checkpoints', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ batches: {} }),
});
function stable(value: unknown): string { return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item); }

export function checkpointTool(host: HostApi): ToolRegistration {
  return defineTool({ name: 'aimo_checkpoint', description: 'Publish a verified partial batch of receipt-backed artifacts while independent work continues. Never completes the task. Reuse batchId for equal retries.', replay: 'safe', parameters: AimoCheckpointInputSchema,
    async execute(args, api, context) {
      const bound = await hostContext(api, context);
      if (!bound.ok) return toolResult(bound);
      if (!host.delivery.checkpoint) return toolResult({ ok: false, error: { code: 'scope_forbidden', message: 'Checkpoint service unavailable.' } });
      return toolResult(await host.delivery.checkpoint(bound.value, args, async (delivery, guard) => {
        await api.commit(async tx => {
          const doc = await tx.doc(CheckpointDoc, api.conversationId);
          const payload = stable(args), previous = doc.batches[delivery.deliveryId];
          if (previous) { if (previous.payload !== payload) throw new Error('Checkpoint batch identity conflicts with its committed payload.'); return; }
          const entry = await tx.appendEntry(api.conversationId, { kind: 'aimo.checkpoint',
            data: JSON.parse(JSON.stringify({ ...delivery, taskId: String(api.taskId), summary: args.summary, deliverables: args.deliverables })) as JsonValue });
          doc.batches[delivery.deliveryId] = { payload, entryId: entry.id };
        }, guard as typeof context | undefined ?? context);
      }));
    },
  });
}
