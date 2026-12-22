// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ConversationWorkingSet, ScopeDecisionSource, WorkingSetProposal } from '@aimo/contracts';
import type { HostContext, ScopeChange } from '@aimo/host-api';
import type { Store } from '../store.js';
import { conversationKey } from './conversation-gate.js';

export interface StoredScopeProposal {
  contextKey: string; principalId: string; expectedRevision: number; changes: ScopeChange[]; proposalId: string;
  state: 'pending' | 'accepted' | 'rejected'; decisionSource?: ScopeDecisionSource;
}

export function recordScopeDecision(store: Store, context: HostContext, proposalId: string, changes: ScopeChange[],
  before: ConversationWorkingSet, next: ConversationWorkingSet, decisionSource: ScopeDecisionSource): ConversationWorkingSet {
  const result = { ...next, decisionSource };
  store.put('working_set', context.conversationId, result);
  store.put('working_set_history', context.conversationId + ':' + result.revision, result);
  store.put('host_scope_proposal', proposalId, { contextKey: conversationKey(context), principalId: context.principalId,
    expectedRevision: before.revision, changes: structuredClone(changes), proposalId, state: 'accepted', decisionSource } satisfies StoredScopeProposal);
  const proposal = store.get<WorkingSetProposal>('working_set_proposal', proposalId) ?? {
    proposalId, conversationId: context.conversationId, requestedBy: context.principalId, source: 'model' as const,
    change: { expectedRevision: before.revision, entries: result.entries, routingMode: result.routingMode,
      ...(result.deliveryMode === undefined ? {} : { deliveryMode: result.deliveryMode }), reason: 'Requested host scope change' },
    status: 'accepted' as const, createdAt: result.updatedAt,
  };
  store.put('working_set_proposal', proposalId, { ...proposal, decisionSource });
  return result;
}
