// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { HostApi } from '@aimo/host-api';
import type { HarnessOptions } from '@earendil-works/pi-durable';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import { RuntimeIdentity } from './documents.js';

export function hostRuntimeEnvironment(host: () => HostApi<ExecutionEnv>): NonNullable<HarnessOptions['env']> {
  return async (target, context) => {
    const identity = await target.read.snapshot(RuntimeIdentity, target.conversationId, context);
    if (!identity?.principalId || !identity.tenant || !identity.projectId || !identity.conversationId) {
      throw new Error('Environment requires a committed conversation identity.');
    }
    const result = await host().environment({ ...identity, durableConversationId: String(target.conversationId), signal: context.abortSignal } as import('@aimo/host-api').HostContext);
    if (!result.ok) throw new Error(result.error.message);
    if (result.value.id !== identity.conversationId) throw new Error('Environment identity must match its conversation.');
    return result.value;
  };
}

export async function readRuntimeCode(environment: import('@earendil-works/pi-durable/env').ExecutionEnv, path: string): Promise<string> {
  const result = await environment.readTextFile(path, BACKGROUND_CONTEXT);
  if (!result.ok) throw result.error;
  return result.value;
}
