// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { AimoAskInputSchema, type HostApi } from '@aimo/host-api';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { hostContext, toolResult } from '../host.js';

export function askTool(host: HostApi): ToolRegistration {
  return defineTool({
    name: 'aimo_ask', description: 'Ask structured questions through the host question service.',
    parameters: AimoAskInputSchema, replay: 'safe',
    async execute(args, api, context) {
      const bound = await hostContext(api, context);
      if (!bound.ok) return toolResult(bound);
      const bindings = Object.fromEntries(args.questions.flatMap(question => question.kind === 'scope' && question.proposalId !== undefined && question.expectedScopeRevision !== undefined
        ? [[question.id, { proposalId: question.proposalId, expectedScopeRevision: question.expectedScopeRevision }]] : []));
      return toolResult(await host.questions.ask({ ...bound.value, questionIdentity: { taskId: String(api.taskId), callId: api.callId } }, args, bindings));
    },
  });
}
