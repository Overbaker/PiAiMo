// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Read-only ledger projection. Usage: node --import tsx scripts/audit-task-trace.ts DB RUN_ID... */
import { DatabaseSync } from 'node:sqlite';
import { summarizeTaskTrace } from '../apps/cloud/src/task-trace.js';
import type { RunMetrics } from '../apps/cloud/src/workflow-metrics.js';

const [databasePath, ...runIds] = process.argv.slice(2);
if (!databasePath || !runIds.length || runIds.length > 32) throw new Error('Provide a SQLite database and 1–32 exact run IDs.');
const database = new DatabaseSync(databasePath, { readOnly: true });
try {
  const query = database.prepare("SELECT data FROM records WHERE bucket = 'run' AND id = ?");
  const summaries = runIds.map(runId => {
    const row = query.get(runId);
    if (!row || typeof row.data !== 'string') throw new Error('Run not found: ' + runId);
    const record = JSON.parse(row.data) as { run: { runId: string; acceptedAt: string; phase: string; outcome?: string }; metrics?: RunMetrics };
    if (record.run.runId !== runId || !record.metrics) throw new Error('Run identity or metrics unavailable: ' + runId);
    return { runId, acceptedAt: record.run.acceptedAt, phase: record.run.phase, outcome: record.run.outcome ?? null, ...summarizeTaskTrace(record.metrics) };
  });
  process.stdout.write(JSON.stringify({ readOnly: true, generatedAt: new Date().toISOString(), summaries }, null, 2) + '\n');
} finally { database.close(); }
