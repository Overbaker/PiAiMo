// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostContext, HostResult, MemoryResult } from '@aimo/host-api';
import { defineDoc, type ToolExecutionApi, type PromptSection, type JsonObject } from '@earendil-works/pi-durable';

export const Identity = defineDoc<Omit<HostContext, 'signal' | 'questionIdentity'> & JsonObject>({ checkpointWhen: () => false,
  kind: 'aimo.identity', version: 1, scope: 'conversation', history: 'latest', fork: 'initial',
  initial: () => ({ tenant: '', principalId: '', projectId: '', conversationId: '' }),
});
export async function bind(api: Pick<ToolExecutionApi, 'snapshot' | 'conversationId'>, context: Parameters<PromptSection['render']>[1]): Promise<HostResult<HostContext>> {
  const identity = await api.snapshot(Identity, api.conversationId, context);
  return identity?.tenant && identity.principalId && identity.projectId && identity.conversationId
    ? { ok: true, value: { ...identity, signal: context.abortSignal } }
    : { ok: false, error: { code: 'unauthorized', message: 'Committed conversation identity is required.' } };
}
export const result = (value: MemoryResult<unknown>) => ({
  output: [{ type: 'text' as const, text: JSON.stringify(value.ok ? value.value ?? null : value.error) }],
  ...(value.ok ? {} : { isError: true, diagnostics: [{ severity: 'error' as const, ...value.error }] }),
});
