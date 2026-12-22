// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostContext, JsonValue, ReceiptRecord, StatusDocument } from '@aimo/host-api';
import { defineDoc, type JsonObject } from '@earendil-works/pi-durable';

type Stored<T> = T extends null | boolean | number | string | undefined ? T
  : T extends (infer Item)[] ? Stored<Item>[] : { [K in keyof T]: Stored<T[K]> };
const document = <T extends JsonObject>(kind: string, initial: () => T) =>
  defineDoc<T>({ checkpointWhen: () => false, kind, version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial });

export const RuntimeIdentity = document<Stored<Omit<HostContext, 'signal'>>>('aimo.identity', () => ({
  tenant: '', principalId: '', projectId: '', conversationId: '',
}));
export const RuntimeStatus = document<Stored<StatusDocument>>('aimo.status', () => ({
  state: 'idle', runningExecutions: 0, stopRevision: 0, revision: 0,
}));
export type StoredReceipt = Omit<Stored<ReceiptRecord>, 'receipt'> & { receipt: JsonValue };
export const RuntimeReceipts = document<{ receipts: Record<string, StoredReceipt> }>('aimo.receipts', () => ({ receipts: {} }));
export const RuntimeLinks = document<{ links: Record<string, { executionId: string; state: 'linked' | 'orphaned'; settled?: boolean; settlementRevision?: number; cancelState?: 'requested' | 'already_settled' }> }>(
  'aimo.execution_links', () => ({ links: {} }));

export const RuntimeModelRoles = document<{ roles: Record<string, { role: string; provider: string; id: string; configRevision: string }> }>('aimo.model_roles', () => ({ roles: {} }));
