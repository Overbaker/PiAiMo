// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DesignBasisSnapshot, RunIntent, RunLineage } from '@aimo/contracts';
import type { RunRecord } from '../records.js';
import { designDigest, designEvaluationFingerprint } from './model.js';

/** Exact study inputs except random request identity. Delivery is never coalesced. */
export function designAcquisitionKey(input: RunIntent, basis: DesignBasisSnapshot | undefined, lineage?: RunLineage): string | undefined {
  if (input.designVerification?.mode !== 'study' || !basis) return undefined;
  const { clientRequestId: _requestId, designBasis: _serverSnapshot, ...request } = input;
  return designDigest({ request, lineage, basis: { projectId: basis.scope.projectId, directionId: basis.scope.directionId, coverage: basis.coverage,
    fingerprints: basis.criteria.map(criterion => designEvaluationFingerprint(basis.scope, criterion)).sort() } });
}

/** Existing accepted run is the acquisition record; no second execution or verification ledger. */
export function activeDesignAcquisition(records: readonly RunRecord[], scope: { projectId: string; principalId: string; conversationId: string }, key: string | undefined): RunRecord | undefined {
  if (!key) return undefined;
  return records.find(record => record.projectId === scope.projectId && record.principalId === scope.principalId
    && record.run.conversationId === scope.conversationId && record.designAcquisitionKey === key
    && ['accepted', 'running', 'waiting_input'].includes(record.run.phase) && !record.run.cancelSummary.requested);
}
