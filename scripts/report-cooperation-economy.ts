// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Recompute the cooperation economy of persisted runs, offline.
 *
 * Reads the SQLite volume directly and calls the same pure function the service calls, so an
 * offline report and a live one cannot drift. Prints no prompt, instruction or payload text.
 *
 *   npx tsx scripts/report-cooperation-economy.ts --recent 6
 *   npx tsx scripts/report-cooperation-economy.ts <runId-or-prefix> [--data /var/lib/aimo] [--json]
 */
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { cooperationEconomy, isGenerationTool } from '../apps/cloud/src/workflow-metrics.js';
import type { RunMetrics } from '../apps/cloud/src/workflow-metrics.js';
import { UNEXPLAINED } from '../apps/cloud/src/subagents/policy-projection.js';

const argv = process.argv.slice(2);
const option = (name: string): string | undefined => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : undefined; };
const directory = option('--data') ?? process.env.AIMO_DATA_DIR ?? '/var/lib/aimo';
const recent = Number(option('--recent') ?? 0);
const asJson = argv.includes('--json');
const targets = argv.filter((value, index) => !value.startsWith('--') && argv[index - 1] !== '--data' && argv[index - 1] !== '--recent');

const db = new DatabaseSync(join(directory, 'aimo.sqlite'), { readOnly: true });
const rows = db.prepare("SELECT id, data FROM records WHERE bucket = 'run'").all() as { id: string; data: string }[];
const decisions = (db.prepare("SELECT data FROM records WHERE bucket = 'worker_orchestration_decision'").all() as { data: string }[])
  .map(row => JSON.parse(row.data) as { runId: string; toolName: string; mode: string });

interface Run { run: { runId: string; acceptedAt?: string; phase?: string; outcome?: string }; metrics: RunMetrics }
const parsed = rows.map(row => { try { return JSON.parse(row.data) as Run; } catch { return undefined; } })
  .filter((value): value is Run => !!value?.run?.acceptedAt)
  .sort((a, b) => Date.parse(b.run.acceptedAt!) - Date.parse(a.run.acceptedAt!));
const selected = targets.length ? parsed.filter(value => targets.some(target => value.run.runId.startsWith(target)))
  : parsed.slice(0, recent > 0 ? recent : 6);
if (!selected.length) { console.error('No matching run in ' + directory); process.exit(1); }

const minutes = (ms: number) => (ms / 60000).toFixed(1) + 'm';
const report = selected.map(record => {
  // Only generations the parent made while a worker was actually available carry `(unexplained)`;
  // a bare `unknown` means nobody could have taken the work and is not held against the parent.
  const unexplained = decisions.filter(value => value.runId === record.run.runId && value.mode === 'direct' && value.reason === UNEXPLAINED && isGenerationTool(value.toolName)).length;
  return { runId: record.run.runId, acceptedAt: record.run.acceptedAt, phase: record.run.phase, outcome: record.run.outcome,
    economy: cooperationEconomy(record.metrics, { directGenerationsWithoutReason: unexplained }) };
});
if (asJson) { console.log(JSON.stringify(report, null, 2)); process.exit(0); }

for (const { runId, acceptedAt, phase, outcome, economy } of report) {
  const chain = (list: { name: string; turns: number }[]) => list.length ? list.map(value => `${value.name}×${value.turns}`).join(', ') : '—';
  console.log(`=== ${runId.slice(0, 8)}  ${acceptedAt?.slice(0, 16)}  ${phase}${outcome ? '/' + outcome : ''}${economy.partial ? '  [PARTIAL trace]' : ''}`);
  console.log(`  turns with a tool call ${economy.toolBearingRequests} | single-call ${economy.singleCallRequests} (${(economy.singleCallShare * 100).toFixed(0)}%)`);
  console.log(`  batchable chains: ${chain(economy.batchableChains)} | longest ${economy.longestBatchableChain} | turns in chains ${economy.batchableChainTurns}`);
  console.log(`  ordered host-write chains (not counted): ${chain(economy.sequentialChains)}`);
  console.log(`  model time  decision ${minutes(economy.decisionModelMs)} | generation ${minutes(economy.generationModelMs)} | final text ${minutes(economy.finalTextModelMs)}`);
  console.log(`  delegation  ${minutes(economy.delegationModelMs)} of decision time | instruction ${economy.delegationOutputTokens} tok | polling turns ${economy.pollingTurns}`);
  console.log(`  direct generations with no recorded reason: ${economy.directGenerationsWithoutReason}`);
}
const total = report.reduce((sum, value) => sum + value.economy.toolBearingRequests, 0);
const single = report.reduce((sum, value) => sum + value.economy.singleCallRequests, 0);
console.log(`--- ${report.length} runs: ${single}/${total} tool-bearing turns carried exactly one call (${total ? (100 * single / total).toFixed(0) : 0}%)`);
