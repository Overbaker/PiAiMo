// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ConversationWorkingSet, ScopeDecisionSource } from '@aimo/contracts';
import type { HostContext, ScopeChange } from '@aimo/host-api';
import { consultGate, type DecisionPort } from '../subagents/decision-gates.js';

export interface ScopeReviewTarget {
  displayName: string;
  targetKind: string;
  documentKind: string;
  observed: boolean;
  created: boolean;
}
export interface ScopeReviewState {
  latestRequest: string;
  changes: (ScopeReviewTarget & Pick<ScopeChange, 'op' | 'role'>)[];
  currentScope: (Pick<ScopeReviewTarget, 'displayName' | 'targetKind' | 'documentKind'> & { role: ScopeChange['role'] })[];
}
export type ScopeReviewer = (context: HostContext, input: {
  changes: ScopeChange[]; current: ConversationWorkingSet;
}) => Promise<ScopeDecisionSource | undefined>;

const text = (value: unknown, limit = 120): string => typeof value === 'string' ? value
  .replace(/(?:https?:\/\/|[A-Za-z]:[\\/]|\/)[^\s"'<>]+/g, '[path]')
  .replace(/\b(?:target:|host-handle:|handle:)[^\s"'<>]+/g, '[target]')
  .slice(0, limit) : '';
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const target = (value: unknown) => {
  const row = record(value);
  return { displayName: text(row.displayName), targetKind: text(row.targetKind), documentKind: text(row.documentKind),
    role: text(row.role) };
};

export function minimizeScopeReviewState(value: Record<string, unknown>): ScopeReviewState {
  return { latestRequest: text(value.latestRequest, 2048),
    changes: (Array.isArray(value.changes) ? value.changes : []).slice(0, 50).map(value => {
      const row = record(value);
      return { ...target(row), op: row.op === 'remove' ? 'remove' : 'add',
        observed: row.observed === true, created: row.created === true } as ScopeReviewState['changes'][number];
    }),
    currentScope: (Array.isArray(value.currentScope) ? value.currentScope : []).slice(0, 50).map(value => target(value) as ScopeReviewState['currentScope'][number]),
  };
}

export async function reviewScope(port: DecisionPort | undefined, state: ScopeReviewState): Promise<ScopeDecisionSource | undefined> {
  if (state.changes.length > 50 || state.currentScope.length > 50
    || state.changes.some(change => change.op === 'add' && !change.observed && !change.created)) return undefined;
  const outcome = await consultGate(port, 'scope_review', { ...minimizeScopeReviewState({ ...state }) }, ['approve', 'ask_person'], 'ask_person');
  return !outcome.fallback && outcome.option === 'approve' && outcome.confidence !== null && outcome.model
    ? { source: 'auto_review', model: outcome.model, confidence: outcome.confidence, latencyMs: outcome.latencyMs }
    : undefined;
}
