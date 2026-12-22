// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { AimoExecuteInputSchema, type HostApi, type OperationCatalogBinding } from '@aimo/host-api';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { hostContext, toolResult } from '../host.js';

export function executeTool(host: HostApi): ToolRegistration {
  return defineTool({
    name: 'aimo_execute', description: 'Admit an operation, code call or sequence for an explicit host target.',
    replay: 'safe',
    parameters: AimoExecuteInputSchema,
    async execute(args, api, context) {
      const bound = await hostContext(api, context);
      if (!bound.ok) return toolResult(bound);
      const catalogBinding = await api.memo<OperationCatalogBinding>('aimo.operation_catalog', context);
      const prepared = await host.admission.prepare(bound.value, { taskId: String(api.taskId), callId: api.callId }, args, catalogBinding);
      return toolResult(prepared.ok ? await host.admission.admit(bound.value, prepared.value) : prepared);
    },
  });
}
