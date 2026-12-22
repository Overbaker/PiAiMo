// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { AimoReloadHostInputSchema, type HostApi } from '@aimo/host-api';
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import { hostContext, toolResult } from '../host.js';

export function reloadHostTool(host: HostApi): ToolRegistration {
  return defineTool({
    name: 'aimo_reload_host', description: 'Explicitly refresh the committed host snapshot.',
    parameters: AimoReloadHostInputSchema,
    async execute(args, api, context) {
      const bound = await hostContext(api, context);
      return toolResult(bound.ok ? await host.snapshot.refresh(bound.value, args) : bound);
    },
  });
}
