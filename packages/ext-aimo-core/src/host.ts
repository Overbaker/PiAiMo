// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostContext } from '@aimo/host-api';
import type { PromptSection, ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable';
import { IdentityDoc } from './documents.js';

type InvocationContext = Parameters<PromptSection['render']>[1];
type ServiceResult<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } };

export async function hostContext(api: ToolExecutionApi, context: InvocationContext): Promise<ServiceResult<HostContext>> {
  const identity = await api.snapshot(IdentityDoc, api.conversationId, context);
  if (!identity || !identity.tenant || !identity.principalId || !identity.projectId || !identity.conversationId) {
    return { ok: false, error: { code: 'unauthorized', message: 'Committed conversation identity is required.' } };
  }
  return { ok: true, value: { ...identity, durableConversationId: String(api.conversationId), signal: context.abortSignal } as HostContext };
}

export function toolResult<T>(result: ServiceResult<T>): ToolExecutionResult {
  const value = result.ok ? result.value : result.error;
  return {
    output: [{ type: 'text', text: JSON.stringify(value) }],
    ...(result.ok ? {} : {
      isError: true,
      diagnostics: [{ severity: 'error' as const, code: result.error.code, message: result.error.message }],
    }),
  };
}
