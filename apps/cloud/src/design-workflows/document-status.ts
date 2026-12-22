// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DesignDocumentStatus } from '@aimo/contracts';

export interface DocumentStatusFacts {
  online: boolean;
  currentObserved: boolean;
  samePathOpen: boolean;
  modified?: boolean;
  untracked?: boolean;
  lastSessionModified?: boolean;
}

/** File metadata is deliberately not an input: it never decides document state. */
export function documentStatus(facts: DocumentStatusFacts): DesignDocumentStatus {
  const state = !facts.online ? 'offline'
    : facts.currentObserved && facts.untracked ? 'untracked'
    : !facts.currentObserved ? facts.samePathOpen ? 'reattach_ready' : 'closed'
    : facts.modified === undefined ? 'unknown' : facts.modified ? 'modified' : 'synced';
  return { state, ...(facts.lastSessionModified !== undefined ? { lastSessionModified: facts.lastSessionModified } : {}) };
}
