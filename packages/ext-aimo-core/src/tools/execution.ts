// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { AimoExecutionInputSchema, type HostApi } from '@aimo/host-api';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { hostContext, toolResult } from '../host.js';

export function executionTool(host: HostApi): ToolRegistration {
  return defineTool({
    name: 'aimo_execution', description: 'Query, wait for, reconcile or explicitly cancel host executions. Stage `admitted` means the cloud has not sent the execution to the device yet; `dispatched` or `running` means the host has it. A wait returns early when the only unsettled executions are still unsent.',
    replay: 'safe',
    parameters: AimoExecutionInputSchema,
    async execute(args, api, context) {
      const bound = await hostContext(api, context);
      if (!bound.ok) return toolResult(bound);
      switch (args.action) {
        case 'status': return toolResult(await host.executions.status(bound.value, args.executionIds));
        case 'wait': return toolResult(await host.executions.wait(bound.value, args.executionIds, args.mode));
        case 'reconcile': return toolResult(await host.executions.reconcile(bound.value, args.executionIds));
        case 'cancel': return toolResult(await host.executions.cancel(bound.value, args.executionIds));
      }
    },
  });
}
