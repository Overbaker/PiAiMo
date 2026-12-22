// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Compare two recorded runs' request fingerprints, prompt bytes, cached/uncached input tokens, device observations
 * and call critical path (task-alignment 7.4 → harness-orchestration 6.5). Reads run metrics from SQLite read-only;
 * runs no model and touches no host. Prompt text is never recorded, so it is never printed.
 *
 * usage: node --import tsx scripts/compare-route-requests.ts <baselineRunId> <candidateRunId> [--data DIR] [--json]
 */
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { compareRoutes } from '../apps/cloud/src/route-comparison.js';
import type { RunMetrics } from '../apps/cloud/src/workflow-metrics.js';

const argv = process.argv.slice(2);
const option = (name: string): string | undefined => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : undefined; };
const directory = option('--data') ?? process.env.AIMO_DATA_DIR ?? '/var/lib/aimo';
const ids = argv.filter((value, index) => !value.startsWith('--') && argv[index - 1] !== '--data');
if (ids.length !== 2) { console.error('usage: compare-route-requests.ts <baselineRunId> <candidateRunId> [--data DIR] [--json]'); process.exit(2); }

const db = new DatabaseSync(join(directory, 'aimo.sqlite'), { readOnly: true });
type RunRow = { run: { runId: string; models?: { provider: string; model: string }[] }; metrics?: RunMetrics };
const runs = db.prepare("SELECT data FROM records WHERE bucket='run'").all().map(row => JSON.parse(String((row as { data: unknown }).data)) as RunRow);
const find = (prefix: string) => runs.find(row => row.run.runId.startsWith(prefix)) ?? (() => { throw new Error('No run matching ' + prefix); })();
const [baseline, candidate] = ids.map(find) as [RunRow, RunRow];
const comparison = compareRoutes(baseline.metrics ?? { modelTurns: 0, invalidToolCalls: 0 }, candidate.metrics ?? { modelTurns: 0, invalidToolCalls: 0 });
const report = { baseline: baseline.run.runId, candidate: candidate.run.runId, models: { baseline: baseline.run.models ?? [], candidate: candidate.run.models ?? [] }, ...comparison };

if (argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
else {
  const row = (label: string, a: unknown, b: unknown, d?: number) => console.log(label.padEnd(30), String(a).padStart(12), String(b).padStart(12), d === undefined ? '' : (d > 0 ? '+' : '') + d);
  console.log('run'.padEnd(30), report.baseline.slice(0, 12).padStart(12), report.candidate.slice(0, 12).padStart(12), 'delta');
  const { baseline: a, candidate: b, delta } = comparison;
  row('requests (observed)', a.requests.observed, b.requests.observed, delta.requests);
  row('prompt bytes (total)', a.requests.promptBytes.total, b.requests.promptBytes.total, delta.promptBytes);
  row('prefix reuse ratio', a.requests.prefixReuseRatio, b.requests.prefixReuseRatio);
  row('distinct request headers', a.requests.headerHashes, b.requests.headerHashes);
  row('uncached input tokens', a.tokens.uncachedInput, b.tokens.uncachedInput, delta.uncachedInput);
  row('cached input tokens', a.tokens.cachedInput, b.tokens.cachedInput, delta.cachedInput);
  row('device observations', a.routing.deviceObservations, b.routing.deviceObservations, delta.deviceObservations);
  row('surface refreshes (reused)', `${a.routing.surfaceRefreshes} (${a.routing.surfaceReused})`, `${b.routing.surfaceRefreshes} (${b.routing.surfaceReused})`, delta.surfaceRefreshes);
  row('model ms', a.criticalPath.modelMs, b.criticalPath.modelMs, delta.modelMs);
  row('tool ms', a.criticalPath.toolMs, b.criticalPath.toolMs, delta.toolMs);
  row('discovery ms', a.criticalPath.discoveryMs, b.criticalPath.discoveryMs, delta.discoveryMs);
  console.log('refresh reasons (candidate):', JSON.stringify(b.routing.refreshReasons));
  if (comparison.caveats.length) console.log('caveats:', comparison.caveats.join('; '));
  console.log('conclusion:', comparison.conclusion);
}
