// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CallIdentity, ExecutionIntent, HostContext } from './services.js';
export interface ExecutionIdentity extends CallIdentity { tenant: string; projectId: string; conversationId: string }
export interface DurablePair { pairId: string; linkSeq: number }
export interface LedgerLink {
  executionId: string;
  linkState: 'pending' | 'linked' | 'orphaned';
  executionExists?: boolean;
  targetRef?: string;
}
export interface ExecutionIdentityRecord extends LedgerLink {
  identityKey: string;
  identity: ExecutionIdentity;
  commandDigest: string;
  createdAt: number;
  linkSeq?: number;
}
export interface DurableLink {
  executionId: string;
  linkState: 'linked' | 'orphaned';
  identityKey?: string;
  commandDigest?: string;
  identity?: ExecutionIdentity;
  targetRef?: string;
}
export interface DurableLinkBridge {
  commitIntent(context: HostContext, intent: ExecutionIntent): Promise<void>;
  receiptCommitted?(receiptId: string): Promise<boolean>;
  read(): Promise<{ pair: DurablePair; links: DurableLink[] }>;
  ensureLinkAndTracker(record: ExecutionIdentityRecord, pair: DurablePair): Promise<void>;
  orphan(executionId: string): Promise<void>;
  synchronizePair(pair: DurablePair): Promise<void>;
}
