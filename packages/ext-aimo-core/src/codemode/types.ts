// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CallIdentity, ExecuteInput, HostContext } from '@aimo/host-api';
import type { ToolExecutionApi, ToolRegistration } from '@earendil-works/pi-durable';
import type { OperationExposure } from '../exposure/index.js';

export type InnerContext = Parameters<ToolRegistration['execute']>[2];
export type InnerEnvironment = NonNullable<ToolExecutionApi['env']>;
export interface InnerToolSet {
  exposure?: OperationExposure;
  registrations: readonly ToolRegistration[];
  hostContext(api: ToolExecutionApi, context: InnerContext): HostContext | Promise<HostContext>;
  identityKey(context: HostContext, identity: CallIdentity, input: ExecuteInput): string | Promise<string>;
}

export function callContext(parent: InnerContext, signal: AbortSignal | undefined): InnerContext {
  return {
    abortSignal: signal,
    telemetry: parent.telemetry,
    value: key => parent.value(key),
    toString: () => parent.toString(),
  };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function digest(value: unknown): Promise<string> {
  const canonical = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(canonical);
    if (item !== null && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([key, child]) => [key, canonical(child)]));
    }
    return item;
  };
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(value)) ?? 'undefined');
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
