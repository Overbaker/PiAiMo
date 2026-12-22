// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Put equivalent-input runs side by side so a wording or projection change can be judged on evidence
 * rather than on how the report reads.
 *
 * Three things have to appear together or the comparison is not worth making:
 *   - the eight `cooperationEconomy` figures (what a turn actually cost);
 *   - the candidate `validation` distribution (what the compile check said);
 *   - the completion / execution / visual gates (whether the work was any good).
 *
 * A change that improves the first two while a gate drops is a regression, and the conclusion field
 * says so. Reads production SQLite directly; runs no model and touches no host.
 *
 * usage: node --import tsx scripts/compare-cooperation-runs.ts <runId…|--recent N> [--data DIR] [--json]
 */
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { cooperationEconomy, isGenerationTool } from '../apps/cloud/src/workflow-metrics.js';
import type { RunMetrics } from '../apps/cloud/src/workflow-metrics.js';
import { UNEXPLAINED } from '../apps/cloud/src/subagents/policy-projection.js';
import type { OrchestrationDecision } from '../apps/cloud/src/subagents/policy-projection.js';
import type { CandidateValidation } from '../apps/cloud/src/subagents/compile-sidecar.js';

const argv = process.argv.slice(2);
const option = (name: string): string | undefined => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : undefined; };
const directory = option('--data') ?? process.env.AIMO_DATA_DIR ?? '/var/lib/aimo';
const recent = Number(option('--recent') ?? 0);
const asJson = argv.includes('--json');
const targets = argv.filter((value, index) => !value.startsWith('--') && argv[index - 1] !== '--data' && argv[index - 1] !== '--recent');

const db = new DatabaseSync(join(directory, 'aimo.sqlite'), { readOnly: true });
const rows = <T>(bucket: string): { id: string; value: T }[] =>
  db.prepare('SELECT id,data FROM records WHERE bucket=?').all(bucket).map(row => ({ id: String((row as { id: unknown }).id), value: JSON.parse(String((row as { data: unknown }).data)) as T }));

type RunRow = { run: { runId: string; acceptedAt?: string; phase: string; outcome?: string; models?: { provider: string; model: string }[]; workflowBlockers?: { state?: string }[]; frozenInput?: { intent?: string; workerConfig?: unknown } }; metrics: RunMetrics };
const runs = rows<RunRow>('run').map(row => row.value)
  .filter(row => row.run.acceptedAt)
  .sort((a, b) => Date.parse(b.run.acceptedAt!) - Date.parse(a.run.acceptedAt!));
const selected = targets.length
  ? targets.map(target => runs.find(row => row.run.runId.startsWith(target)) ?? (() => { throw new Error('No run matching ' + target); })())
  : runs.slice(0, recent > 0 ? recent : 2);
if (selected.length < 1) { console.error('No matching run in ' + directory); process.exit(1); }

const decisions = rows<OrchestrationDecision>('worker_orchestration_decision').map(row => row.value);
const candidateCalls = rows<{ validation?: CandidateValidation }>('worker_candidate_call');
const workerTasks = rows<{ scope?: { runId?: string } }>('worker_task');
const executions = rows<{ submit: { runId: string; executionId: string }; snapshot: { outcome: string; resultCompleteness: string } }>('execution').map(row => row.value);
const obligations = rows<{ runId: string; state: string; corrections?: number }>('visual_obligation').map(row => row.value);

/** The gates, read from what was recorded — never from the model's own account of how it went. */
function gates(runId: string, run: RunRow['run']) {
  const own = executions.filter(value => value.submit.runId === runId);
  const visual = obligations.filter(value => value.runId === runId);
  // `run.workflowBlockers` is the authority: `WorkflowFailures.sync` recomputes it from the executions
  // on every save. The `workflow_blocker` bucket keeps historical rows that are never cleared, so a run
  // whose execution later succeeded still has stale `requires_reconciliation` rows sitting in it —
  // reading those turns a clean run into a false regression.
  const open = (run.workflowBlockers ?? []).filter(value => (value as { state?: string }).state !== 'resolved');
  return {
    completion: { phase: run.phase, outcome: run.outcome ?? null, openBlockers: open.length,
      passed: run.phase === 'terminal' && run.outcome === 'succeeded' && open.length === 0 },
    execution: { total: own.length, failed: own.filter(e => e.snapshot.outcome !== 'succeeded').length,
      incomplete: own.filter(e => e.snapshot.resultCompleteness !== 'complete').length,
      passed: own.every(e => e.snapshot.outcome === 'succeeded' && e.snapshot.resultCompleteness === 'complete') },
    // No visual obligation at all is "not applicable", never "passed": a run that never declared one
    // has not cleared a gate, it simply never faced it.
    visual: { declared: visual.length, corrections: visual.reduce((sum, v) => sum + (v.corrections ?? 0), 0),
      unresolved: visual.filter(v => !['passed', 'waived'].includes(v.state)).length,
      passed: visual.length === 0 ? null : visual.every(v => ['passed', 'waived'].includes(v.state)) },
  };
}

function report(row: RunRow) {
  const runId = row.run.runId;
  const mine = workerTasks.filter(task => task.value.scope?.runId === runId).map(task => task.id);
  const verdicts = candidateCalls.filter(call => mine.some(taskId => call.id.startsWith(taskId + ':')))
    .map(call => call.value.validation?.validation).filter((value): value is CandidateValidation['validation'] => !!value);
  const unexplained = decisions.filter(value => value.runId === runId && value.mode === 'direct'
    && value.reason === UNEXPLAINED && isGenerationTool(value.toolName)).length;
  return {
    runId, acceptedAt: row.run.acceptedAt, intent: (row.run.frozenInput?.intent ?? '').slice(0, 60),
    // Two runs are only comparable when the same models ran them; print the identity, do not assume it.
    parentModels: [...new Set((row.run.models ?? []).map(model => model.provider + '/' + model.model))],
    workerConfigured: !!row.run.frozenInput?.workerConfig,
    economy: cooperationEconomy(row.metrics, { directGenerationsWithoutReason: unexplained }),
    validation: { compiled: verdicts.filter(v => v === 'compiled').length, errors: verdicts.filter(v => v === 'errors').length, not_run: verdicts.filter(v => v === 'not_run').length },
    gates: gates(runId, row.run),
  };
}

const reports = selected.map(report);
/**
 * Baseline first (oldest), candidate last. A gate that was passing and now is not is a regression no
 * matter what the economy figures did — that ordering is the whole point of printing them together.
 */
const ordered = [...reports].sort((a, b) => Date.parse(a.acceptedAt!) - Date.parse(b.acceptedAt!));
const [baseline, candidate] = [ordered[0]!, ordered.at(-1)!];
const dropped = ordered.length < 2 ? [] : (['completion', 'execution', 'visual'] as const)
  .filter(gate => baseline.gates[gate].passed === true && candidate.gates[gate].passed !== true);
const conclusion = ordered.length < 2 ? 'single-run' : dropped.length ? 'regression' : 'no-gate-regression';
const comparable = ordered.length < 2 ? null
  : JSON.stringify(baseline.parentModels) === JSON.stringify(candidate.parentModels) && baseline.workerConfigured === candidate.workerConfigured;

if (asJson) { console.log(JSON.stringify({ conclusion, droppedGates: dropped, comparable, runs: ordered }, null, 2)); process.exit(0); }

const cell = (value: unknown) => String(value ?? '—').padStart(16);
const line = (label: string, pick: (r: typeof reports[number]) => unknown) =>
  console.log('  ' + label.padEnd(30) + ordered.map(r => cell(pick(r))).join(''));
console.log('=== 对照 ' + ordered.map(r => r.runId.slice(0, 8)).join('  vs  ') + (ordered.length > 1 ? '   (基线在左)' : ''));
for (const r of ordered) console.log(`  ${r.runId.slice(0, 8)}  ${r.acceptedAt?.slice(0, 16)}  ${r.parentModels.join(',') || '?'}  worker=${r.workerConfigured ? 'on' : 'off'}  ${r.intent}`);
console.log('\n  -- cooperationEconomy 八项 --');
line('带工具调用的请求', r => r.economy.toolBearingRequests);
line('单调用请求', r => r.economy.singleCallRequests);
  line('单调用比例 %', r => Math.round(r.economy.singleCallShare * 100));
line('可合批链数', r => r.economy.batchableChains.length);
line('最长同类链', r => r.economy.longestBatchableChain);
  line('链内回合合计', r => r.economy.batchableChainTurns);
line('决策模型时间 ms', r => r.economy.decisionModelMs);
line('生成模型时间 ms', r => r.economy.generationModelMs);
line('派发指令 token', r => r.economy.delegationOutputTokens);
line('轮询回合', r => r.economy.pollingTurns);
line('未说明的直接生成', r => r.economy.directGenerationsWithoutReason);
  line('trace 被截断', r => r.economy.partial ? 'PARTIAL' : 'no');
console.log('\n  -- 候选编译结论 --');
line('compiled', r => r.validation.compiled);
line('errors', r => r.validation.errors);
line('not_run', r => r.validation.not_run);
console.log('\n  -- 门结果 --');
line('completion', r => r.gates.completion.passed ? 'pass' : `FAIL(${r.gates.completion.outcome ?? r.gates.completion.phase})`);
line('execution 失败/未完整', r => `${r.gates.execution.failed}/${r.gates.execution.incomplete}`);
line('execution', r => r.gates.execution.passed ? 'pass' : 'FAIL');
line('visual 未解决/修正', r => `${r.gates.visual.unresolved}/${r.gates.visual.corrections}`);
line('visual', r => r.gates.visual.passed === null ? 'n/a' : r.gates.visual.passed ? 'pass' : 'FAIL');
console.log('\n  结论: ' + conclusion + (dropped.length ? '  退化的门: ' + dropped.join(', ') : ''));
if (comparable === false) console.log('  注意: 两个 run 的父模型或 worker 配置不同，指标差异不能只归给本次改动。');
if (conclusion === 'regression') process.exitCode = 1;
