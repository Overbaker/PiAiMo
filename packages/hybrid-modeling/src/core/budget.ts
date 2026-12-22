// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { requireThat } from './contracts.js';
import { fingerprint } from './hash.js';
import { nonempty, snapshot } from './validation.js';

/**
 * Separate accounts for the kinds of work a convergence loop consumes. There is deliberately no token account:
 * model work is bounded by attempts and wall time, consistent with the product-wide removal of token caps.
 */
export const ACCOUNTS = ['solverIterations', 'computeMs', 'modelCalls', 'generationSubmissions', 'hostEdits'] as const;
export type Account = typeof ACCOUNTS[number];
export type Usage = Record<Account, number>;
export interface BudgetLimits extends Usage {
  /** Consecutive rounds whose best verified score improves by less than minImprovement before stopping. */
  noProgressRounds: number; minImprovement: number;
  /** Stop as soon as a verified candidate reaches this score (lower is better). */
  targetScore: number;
}
export type StopReason = 'target_met' | 'no_progress' | `exhausted:${Account}` | 'cancelled';
export interface BudgetState {
  key: string; limitsHash: string; limits: BudgetLimits; used: Usage; rounds: number; staleRounds: number;
  best: { candidate: string; score: number; round: number; unmet: string[] } | null;
  lastUnmet: string[]; stopped: StopReason | null; version: number;
}
/** Durable, scoped storage; `put` is compare-and-swap on version so concurrent dispatchers cannot both refresh. */
export interface BudgetPort { get(key: string): BudgetState | undefined; put(state: BudgetState, expectedVersion: number | null): boolean; }
export class MemoryBudgets implements BudgetPort {
  private rows = new Map<string, BudgetState>();
  get(key: string) { const r = this.rows.get(key); return r ? snapshot(r) : undefined; }
  put(state: BudgetState, expected: number | null) {
    const current = this.rows.get(state.key);
    if ((current?.version ?? null) !== expected) return false;
    this.rows.set(state.key, snapshot(state)); return true;
  }
}
const zero = (): Usage => ({ solverIterations: 0, computeMs: 0, modelCalls: 0, generationSubmissions: 0, hostEdits: 0 });
function validateLimits(l: BudgetLimits): void {
  for (const a of ACCOUNTS) requireThat(Number.isFinite(l[a]) && l[a] >= 0, 'invalid_budget_limit', a);
  requireThat(Number.isInteger(l.noProgressRounds) && l.noProgressRounds >= 1 && Number.isFinite(l.minImprovement) && l.minImprovement >= 0 && Number.isFinite(l.targetScore), 'invalid_budget_rules');
}

/**
 * One total budget per task identity. Re-opening the same key (a repeated dispatch, a retried worker, a restart)
 * returns the existing ledger; it never refreshes usage. A different limit set under the same key is rejected, so a
 * larger budget must be an explicit new key that remains distinguishable in evidence.
 */
export class ConvergenceBudget {
  constructor(private readonly store: BudgetPort) {}
  open(key: string, limits: BudgetLimits): BudgetState {
    requireThat(nonempty(key), 'missing_budget_key'); validateLimits(limits);
    const limitsHash = fingerprint(limits), existing = this.store.get(key);
    if (existing) { requireThat(existing.limitsHash === limitsHash, 'budget_conflict'); return existing; }
    const state: BudgetState = { key, limitsHash, limits: snapshot(limits), used: zero(), rounds: 0, staleRounds: 0, best: null, lastUnmet: [], stopped: null, version: 1 };
    if (!this.store.put(state, null)) return this.open(key, limits);
    return snapshot(state);
  }
  get(key: string): BudgetState { const s = this.store.get(key); requireThat(s, 'budget_not_found'); return s; }
  /** Pre-dispatch admission. Returns false (and records the stop) instead of dispatching work that would overrun. */
  admit(key: string, estimate: Partial<Usage>): boolean {
    const state = this.get(key); if (state.stopped) return false;
    for (const a of ACCOUNTS) if (state.used[a] + (estimate[a] ?? 0) > state.limits[a]) { this.update(key, s => ({ ...s, stopped: `exhausted:${a}` })); return false; }
    return true;
  }
  /** Records actual usage, including usage past a limit (for example a remote job that could not be stopped). */
  charge(key: string, usage: Partial<Usage>): BudgetState {
    for (const a of ACCOUNTS) requireThat((usage[a] ?? 0) >= 0 && Number.isFinite(usage[a] ?? 0), 'invalid_usage', a);
    return this.update(key, s => {
      const used = { ...s.used }; for (const a of ACCOUNTS) used[a] += usage[a] ?? 0;
      const exhausted = ACCOUNTS.find(a => used[a] > s.limits[a]);
      return { ...s, used, stopped: s.stopped ?? (exhausted ? `exhausted:${exhausted}` : null) };
    });
  }
  cancel(key: string): BudgetState { return this.update(key, s => ({ ...s, stopped: s.stopped ?? 'cancelled' })); }
  /** One loop round. Only independently verified candidates can become the retained best result. */
  round(key: string, result: { candidate: string; score: number; verified: boolean; unmet: string[] }): BudgetState {
    requireThat(nonempty(result.candidate) && Number.isFinite(result.score) && Array.isArray(result.unmet), 'invalid_round');
    return this.update(key, s => {
      const improved = result.verified && (s.best === null || s.best.score - result.score > s.limits.minImprovement);
      const best = result.verified && (s.best === null || result.score < s.best.score) ? { candidate: result.candidate, score: result.score, round: s.rounds + 1, unmet: [...result.unmet] } : s.best;
      const staleRounds = improved ? 0 : s.staleRounds + 1;
      const stopped = s.stopped ?? (best && best.score <= s.limits.targetScore && best.unmet.length === 0 ? 'target_met' : staleRounds >= s.limits.noProgressRounds ? 'no_progress' : null);
      return { ...s, rounds: s.rounds + 1, best, staleRounds, lastUnmet: [...result.unmet], stopped };
    });
  }
  private update(key: string, change: (s: BudgetState) => BudgetState): BudgetState {
    for (let attempt = 0; attempt < 16; attempt++) {
      const current = this.get(key), next = { ...change(current), version: current.version + 1 };
      if (this.store.put(next, current.version)) return snapshot(next);
    }
    requireThat(false, 'budget_contention');
  }
}

export interface RoundOutcome { candidate: string; score: number; verified: boolean; unmet: string[]; usage: Partial<Usage>; }
export interface ConvergenceReport {
  stopped: StopReason; rounds: number; used: Usage; best: BudgetState['best'];
  /** Unmet items of the retained best result (or of the last round when nothing verified). Never hidden on stop. */
  unmet: string[]; converged: boolean;
}
/** Runs rounds until a stop rule fires. The caller's step performs isolated work; it never writes host documents. */
export async function runConvergence(budget: ConvergenceBudget, key: string, estimate: Partial<Usage>,
  step: (round: number, best: BudgetState['best'], signal: AbortSignal) => Promise<RoundOutcome>, signal: AbortSignal): Promise<ConvergenceReport> {
  for (;;) {
    if (signal.aborted) budget.cancel(key);
    let state = budget.get(key);
    if (!state.stopped && !budget.admit(key, estimate)) state = budget.get(key);
    if (state.stopped) {
      return snapshot({ stopped: state.stopped, rounds: state.rounds, used: state.used, best: state.best, unmet: state.best?.unmet ?? state.lastUnmet, converged: state.stopped === 'target_met' });
    }
    const outcome = await step(state.rounds + 1, state.best, signal);
    budget.charge(key, outcome.usage);
    budget.round(key, outcome);
  }
}
