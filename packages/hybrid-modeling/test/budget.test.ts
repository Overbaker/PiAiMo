// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNTS, ConvergenceBudget, MemoryBudgets, runConvergence, type BudgetLimits } from '../src/core/index.js';

const limits = (over: Partial<BudgetLimits> = {}): BudgetLimits => ({ solverIterations: 10_000, computeMs: 60_000, modelCalls: 6, generationSubmissions: 1, hostEdits: 0,
  noProgressRounds: 3, minImprovement: 1e-3, targetScore: 0.01, ...over });
const signal = () => new AbortController().signal;

test('accounts are separate and there is no token account', () => {
  assert.deepEqual([...ACCOUNTS], ['solverIterations', 'computeMs', 'modelCalls', 'generationSubmissions', 'hostEdits']);
});

test('no progress stops the loop and keeps the best verified result with its unmet items', async () => {
  const budget = new ConvergenceBudget(new MemoryBudgets()); budget.open('roof-fit', limits());
  const scores = [0.5, 0.3, 0.2995, 0.2994, 0.2993, 0.1];
  const report = await runConvergence(budget, 'roof-fit', { solverIterations: 100 }, async round => ({
    candidate: 'c' + round, score: scores[round - 1], verified: true, unmet: ['entrance-height'], usage: { solverIterations: 100, computeMs: 5 } }), signal());
  assert.equal(report.stopped, 'no_progress'); assert.equal(report.converged, false);
  assert.equal(report.rounds, 5); assert.equal(report.best?.candidate, 'c5'); assert.deepEqual(report.unmet, ['entrance-height']);
  assert.equal(report.used.solverIterations, 500);
});

test('exhaustion stops before overrun, and repeated dispatch does not refresh the budget', async () => {
  const store = new MemoryBudgets(), budget = new ConvergenceBudget(store); budget.open('facade-program', limits({ modelCalls: 3 }));
  const step = async (round: number) => ({ candidate: 'p' + round, score: 1 / round, verified: round !== 3, unmet: round < 3 ? ['bay-rhythm'] : [], usage: { modelCalls: 1 } });
  const first = await runConvergence(budget, 'facade-program', { modelCalls: 1 }, step, signal());
  assert.equal(first.stopped, 'exhausted:modelCalls'); assert.equal(first.used.modelCalls, 3);
  assert.equal(first.best?.candidate, 'p2', 'the unverified better candidate is never retained');
  // A retried worker or restarted service re-opens the same task budget: nothing is refreshed.
  const again = new ConvergenceBudget(store);
  assert.equal(again.open('facade-program', limits({ modelCalls: 3 })).used.modelCalls, 3);
  let calls = 0; const second = await runConvergence(again, 'facade-program', { modelCalls: 1 }, async r => { calls++; return step(r); }, signal());
  assert.equal(calls, 0); assert.equal(second.stopped, 'exhausted:modelCalls');
  assert.throws(() => again.open('facade-program', limits({ modelCalls: 30 })), /budget_conflict/, 'a larger budget needs an explicit new key');
});

test('target met stops immediately; cancellation and late actual usage stay visible', async () => {
  const budget = new ConvergenceBudget(new MemoryBudgets()); budget.open('t', limits());
  const done = await runConvergence(budget, 't', {}, async () => ({ candidate: 'ok', score: 0.001, verified: true, unmet: [], usage: { computeMs: 10 } }), signal());
  assert.equal(done.stopped, 'target_met'); assert.equal(done.converged, true);
  budget.open('remote', limits({ generationSubmissions: 1 }));
  budget.charge('remote', { generationSubmissions: 2 });
  assert.equal(budget.get('remote').stopped, 'exhausted:generationSubmissions'); assert.equal(budget.get('remote').used.generationSubmissions, 2);
  const controller = new AbortController(); controller.abort(); budget.open('c', limits());
  assert.equal((await runConvergence(budget, 'c', {}, async () => { throw new Error('not called'); }, controller.signal)).stopped, 'cancelled');
});
