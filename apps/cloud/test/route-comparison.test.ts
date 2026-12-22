// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareRoutes, routeProfile } from '../src/route-comparison.js';
import { recordDiagnostic, type PiDiagnostic, type RunMetrics } from '../src/workflow-metrics.js';
import { Store } from '../src/store.js';

/** A run replayed through the production metrics recorder: requests, model usage, tool calls and route spans. */
function run(options: { requests: number; bytes: number; uncached: number; cached: number; discoveries: number; reusedSurfaces: number; header?: string }): RunMetrics {
  const metrics: RunMetrics = { modelTurns: 0, invalidToolCalls: 0 };
  // Recorded as they happen: a model turn is counted before its request starts, exactly as the session does.
  const events = { push: (event: PiDiagnostic) => recordDiagnostic(metrics, event) };
  for (let index = 0; index < options.requests; index++) {
    metrics.modelTurns++;
    events.push({ kind: 'request_start', requestId: 'r' + index, startedAt: '2026-09-25T00:00:00.000Z' });
    events.push({ kind: 'request', requestId: 'r' + index, headerHash: options.header ?? 'sha256:h', inputItems: index + 1, inputBytes: options.bytes, commonPrefixItems: index, commonPrefixBytes: index ? options.bytes - 100 : 0, headerChanged: false, ...(index === 2 ? { firstChangedIndex: 1, firstChangedType: 'toolResult' } : {}) });
    events.push({ kind: 'model', requestId: 'r' + index, durationMs: 1000, inputTokens: options.uncached / options.requests, cacheReadTokens: options.cached / options.requests, outputTokens: 10 });
    events.push({ kind: 'tool', requestId: 'r' + index, name: 'aimo_execute', durationMs: 200, isError: false, source: 'cloud' });
  }
  for (let index = 0; index < options.discoveries; index++) events.push({ kind: 'route', id: 'd' + index, phase: 'discovery', trigger: 'aimo_execute', startedAt: '2026-09-25T00:00:00.000Z', durationMs: 50, reuse: index ? 'catalog' : 'remote' });
  for (let index = 0; index < options.reusedSurfaces + 1; index++) events.push({ kind: 'route', id: 's' + index, phase: 'surface', trigger: 'todo', startedAt: '2026-09-25T00:00:00.000Z', durationMs: 1, ...(index ? { reuse: 'surface' as const, reason: 'after:todo:execution-observation' } : { reason: 'after:aimo_working_set:scope' }) });
  events.push({ kind: 'route', id: 'c', phase: 'discovery', trigger: 'aimo_execute', startedAt: '2026-09-25T00:00:00.000Z', durationMs: 0, reuse: 'coalesced' });
  return metrics;
}

test('7.4: the route profile separates prompt bytes, cached and uncached tokens, device observations and critical path', () => {
  const profile = routeProfile(run({ requests: 4, bytes: 1000, uncached: 400, cached: 3600, discoveries: 3, reusedSurfaces: 2 }));
  assert.deepEqual(profile.requests.promptBytes, { total: 4000, mean: 1000, max: 1000 });
  assert.equal(profile.requests.complete, true);
  assert.equal(profile.requests.prefixReuseRatio, 0.675);
  assert.deepEqual(profile.requests.prefixBreaks, { toolResult: 1 });
  assert.deepEqual(profile.tokens, { uncachedInput: 400, cachedInput: 3600, output: 40, cachedRatio: 0.9 });
  assert.deepEqual(profile.routing.byReuse, { remote: 1, catalog: 2, coalesced: 1 });
  assert.equal(profile.routing.deviceObservations, 3, 'a coalesced caller shares one RPC and is not another observation');
  assert.deepEqual(profile.routing.refreshReasons, { 'after:aimo_working_set:scope': 1, 'after:todo:execution-observation [reused]': 2 });
  assert.equal(profile.criticalPath.modelMs, 4000); assert.equal(profile.criticalPath.toolMs, 800); assert.equal(profile.criticalPath.modelTurns, 4);
  assert.doesNotMatch(JSON.stringify(profile), /prompt text|content/);
});

test('7.4: fewer round trips are never reported as a gain when model cost rose, and a prompt change is named', () => {
  const baseline = run({ requests: 4, bytes: 1000, uncached: 400, cached: 3600, discoveries: 6, reusedSurfaces: 0 });
  assert.equal(compareRoutes(baseline, run({ requests: 4, bytes: 1000, uncached: 400, cached: 3600, discoveries: 3, reusedSurfaces: 3 })).conclusion, 'fewer_round_trips_same_model_cost');
  const costlier = compareRoutes(baseline, run({ requests: 4, bytes: 1200, uncached: 900, cached: 3100, discoveries: 3, reusedSurfaces: 3 }));
  assert.equal(costlier.conclusion, 'fewer_round_trips_higher_model_cost');
  assert.deepEqual([costlier.delta.deviceObservations, costlier.delta.uncachedInput, costlier.delta.promptBytes], [-3, 500, 800]);
  assert.equal(compareRoutes(baseline, baseline).conclusion, 'no_round_trip_reduction');
  const changed = compareRoutes(baseline, run({ requests: 4, bytes: 1000, uncached: 400, cached: 3600, discoveries: 3, reusedSurfaces: 3, header: 'sha256:other' }));
  assert.equal(changed.headerChanged, true); assert.match(changed.caveats.join(), /prompt semantics changed/);
  const partial = run({ requests: 2, bytes: 1000, uncached: 1, cached: 1, discoveries: 1, reusedSurfaces: 0 }); partial.requestCoverage!.failed = 1;
  assert.equal(compareRoutes(baseline, partial).conclusion, 'inconclusive');
});

test('7.4: the comparison script reads two recorded runs read-only and prints the conclusion', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-route-compare-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const store = new Store(directory, true);
  store.put('run', 'baseline-run', { run: { runId: 'baseline-run' }, metrics: run({ requests: 3, bytes: 500, uncached: 300, cached: 300, discoveries: 5, reusedSurfaces: 0 }) });
  store.put('run', 'candidate-run', { run: { runId: 'candidate-run' }, metrics: run({ requests: 3, bytes: 500, uncached: 300, cached: 300, discoveries: 2, reusedSurfaces: 3 }) });
  store.close();
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const output = execFileSync(process.execPath, ['--import', 'tsx', join(root, 'scripts/compare-route-requests.ts'), 'baseline', 'candidate', '--data', directory, '--json'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const report = JSON.parse(output) as { conclusion: string; delta: { deviceObservations: number } };
  assert.equal(report.conclusion, 'fewer_round_trips_same_model_cost');
  assert.equal(report.delta.deviceObservations, -3);
});
