// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Administrator-only local report. Deliberately excludes prompts, tool arguments,
// credentials and transcript bodies; works on old and current run records.
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';

if (!process.argv[2] || ['--help', '-h'].includes(process.argv[2])) {
  process.stdout.write('Usage: node scripts/report-workflow.mjs <aimo.sqlite> [runId]\n');
  process.exit(process.argv[2] ? 0 : 64);
}
const db = new DatabaseSync(resolve(process.argv[2]), { readOnly: true });
try {
  const rows = process.argv[3]
    ? db.prepare("SELECT data FROM records WHERE bucket='run' AND id=?").all(process.argv[3])
    : db.prepare("SELECT data FROM records WHERE bucket='run'").all();
  const runs = rows.map(({ data }) => JSON.parse(data)).map(({ run, metrics, bundle }) => ({
    runId: run.runId, acceptedAt: run.acceptedAt, phase: run.phase, outcome: run.outcome,
    bundleHash: bundle?.manifest?.contentHash, metrics,
    observationCoverage: metrics?.tools ? 'sdk-and-cloud' : 'legacy-callback-only',
    executions: run.executionSummaries.map(({ executionId, outcome, resultCompleteness, error }) => ({ executionId, outcome, resultCompleteness, ...(error ? { code: error.code } : {}) })),
  }));
  process.stdout.write(JSON.stringify({ runs }, null, 2) + '\n');
} finally { db.close(); }
