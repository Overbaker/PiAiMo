// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { AimoScopeInputSchema, type HostApi } from '@aimo/host-api';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { hostContext, toolResult } from '../host.js';

export function scopeTool(host: HostApi): ToolRegistration {
  return defineTool({
    name: 'aimo_scope', description: 'Read the accepted scope or propose a scope change.',
    parameters: AimoScopeInputSchema,
    async execute(args, api, context) {
      const bound = await hostContext(api, context);
      if (!bound.ok) return toolResult(bound);
      if (args.action === 'read') return toolResult(await host.scope.read(bound.value));
      const result = await host.scope.propose(bound.value, { expectedRevision: args.expectedRevision, changes: args.changes });
      return toolResult(result.ok ? { ok: true, value: { ...result.value.result, ...(result.value.result.decision === 'pending_user' ? { proposalId: result.value.proposalId, expectedScopeRevision: result.value.expectedRevision } : {}) } } : result);
    },
  });
}
