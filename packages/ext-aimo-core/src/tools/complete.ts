// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { AimoCompleteInputSchema, Type, nextStatus, type HostApi, type JsonValue } from '@aimo/host-api';
import { DeliveryDeclarationSchema, type CoreCanvasPort } from './canvas.js';
import { defineDoc, defineTool, type EntryId, type JsonObject, type ToolRegistration } from '@earendil-works/pi-durable';
import { aimoDocuments } from '../documents.js';
import { hostContext, toolResult } from '../host.js';

export const DeliveryDoc = defineDoc<{ deliveries: Record<string, { deliveryId: string; entryId: EntryId }> } & JsonObject>({ checkpointWhen: () => false,
  kind: 'aimo.deliveries', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({ deliveries: {} }),
});

export function completeTool(host: HostApi, canvas?: CoreCanvasPort): ToolRegistration {
  return defineTool({
    name: 'aimo_complete', description: 'Check receipt-backed deliverables through the host delivery service.',
    parameters: Type.Object({ ...AimoCompleteInputSchema.properties, ...DeliveryDeclarationSchema }, { additionalProperties: false }),
    async execute(args, api, context) {
      const bound = await hostContext(api, context);
      if (!bound.ok) return toolResult(bound);
      let summary = args.summary;
      if (canvas) {
        const prepared = await canvas.invoke(bound.value, { taskId: String(api.taskId), callId: api.callId }, 'prepare_delivery', { summary, ...(args.deliverable ? { deliverable: args.deliverable } : {}), ...(args.expected !== undefined ? { expected: args.expected } : {}) });
        if (!prepared.ok) return toolResult(prepared);
        summary = String(prepared.value);
      }
      return toolResult(await host.delivery.complete(bound.value, { summary, deliverables: args.deliverables }, async (delivery, commitContext) => {
        await api.commit(async tx => {
          const deliveries = await tx.doc(DeliveryDoc, api.conversationId);
          const previous = deliveries.deliveries[delivery.deliveryId];
          if (previous) return;
          const status = await tx.doc(aimoDocuments['aimo.status'], api.conversationId);
          if (status.state !== 'answering' || status.runningExecutions !== 0) {
            throw new Error('Delivery requires an answering conversation with no running executions.');
          }
          const entry = await tx.appendEntry(api.conversationId, {
            kind: 'aimo.delivery', data: JSON.parse(JSON.stringify({ ...delivery, summary, deliverables: args.deliverables })) as JsonValue,
          });
          deliveries.deliveries[delivery.deliveryId] = { deliveryId: delivery.deliveryId, entryId: entry.id };
          status.state = nextStatus(status.state, 'delivery_committed');
          status.revision++;
        }, commitContext as typeof context | undefined ?? context);
      }));
    },
  });
}
