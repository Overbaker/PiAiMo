// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { RouteSpan, RunMetrics } from './workflow-metrics.js';

/**
 * Old-versus-new request and routing comparison over recorded run metrics (task-alignment 7.4). It reads only what a
 * run already records — request fingerprints (hashes and byte counts, never prompt text), model usage, route spans
 * and timings — and puts model cost and host round trips side by side, so fewer device observations can never be
 * reported as an improvement while prompt bytes or uncached tokens moved the other way.
 */
export interface RouteProfile {
  requests: { observed: number; expected: number | null; dropped: number; complete: boolean; headerHashes: number; headerChanges: number;
    promptBytes: { total: number; mean: number; max: number }; prefixReuseRatio: number | null; prefixBreaks: Record<string, number> };
  tokens: { uncachedInput: number; cachedInput: number; output: number; cachedRatio: number | null };
  routing: { surfaceRefreshes: number; surfaceReused: number; deviceObservations: number; byReuse: Record<string, number>; refreshReasons: Record<string, number> };
  criticalPath: { modelMs: number; toolMs: number; discoveryMs: number; executionWaitMs: number; modelTurns: number };
  traceComplete: boolean;
}

const round = (value: number, digits = 4) => Math.round(value * 10 ** digits) / 10 ** digits;
const bump = (counts: Record<string, number>, key: string) => { counts[key] = (counts[key] ?? 0) + 1; };
/** Refresh reasons are fixed vocabularies (tool name + cause); bound their length anyway. */
const reasonKey = (reason: string | undefined) => (reason ?? 'unspecified').slice(0, 96);

export function routeProfile(metrics: RunMetrics): RouteProfile {
  const requests = metrics.requests ?? [], events = metrics.trace?.events ?? [];
  const bytes = requests.map(request => request.inputBytes), prefix = requests.reduce((sum, request) => sum + request.commonPrefixBytes, 0);
  const prefixBreaks: Record<string, number> = {};
  for (const request of requests) if (request.firstChangedType !== undefined) bump(prefixBreaks, request.firstChangedType);
  const spans = events.filter((event): event is RouteSpan => event.kind === 'route');
  const surfaces = spans.filter(span => span.phase === 'surface'), discoveries = spans.filter(span => span.phase === 'discovery');
  const byReuse: Record<string, number> = {}, refreshReasons: Record<string, number> = {};
  for (const span of discoveries) bump(byReuse, span.reuse ?? 'unknown');
  for (const span of surfaces) bump(refreshReasons, reasonKey(span.reason) + (span.reuse === 'surface' ? ' [reused]' : ''));
  const tokens = metrics.tokens ?? { input: 0, output: 0, reasoning: 0, cacheRead: 0 }, cached = tokens.cacheRead ?? 0;
  const sum = (kind: 'model' | 'tool') => Math.round(events.reduce((total, event) => total + (event.kind === kind ? event.durationMs : 0), 0));
  const coverage = metrics.requestCoverage;
  return {
    requests: { observed: requests.length, expected: coverage?.expected ?? null, dropped: coverage?.dropped ?? 0,
      complete: !!coverage && coverage.dropped === 0 && coverage.unsupported === 0 && coverage.failed === 0 && coverage.observed >= coverage.expected,
      headerHashes: new Set(requests.map(request => request.headerHash)).size, headerChanges: requests.filter(request => request.headerChanged).length,
      promptBytes: { total: bytes.reduce((a, b) => a + b, 0), mean: bytes.length ? Math.round(bytes.reduce((a, b) => a + b, 0) / bytes.length) : 0, max: bytes.length ? Math.max(...bytes) : 0 },
      prefixReuseRatio: bytes.length && bytes.reduce((a, b) => a + b, 0) > 0 ? round(prefix / bytes.reduce((a, b) => a + b, 0)) : null, prefixBreaks },
    tokens: { uncachedInput: tokens.input, cachedInput: cached, output: tokens.output, cachedRatio: tokens.input + cached > 0 ? round(cached / (tokens.input + cached)) : null },
    routing: { surfaceRefreshes: surfaces.length, surfaceReused: surfaces.filter(span => span.reuse === 'surface').length, deviceObservations: discoveries.filter(span => span.reuse !== 'coalesced').length, byReuse, refreshReasons },
    criticalPath: { modelMs: sum('model'), toolMs: sum('tool'), discoveryMs: Math.round(metrics.timings?.discovery?.totalMs ?? 0), executionWaitMs: Math.round(metrics.timings?.executionWait?.totalMs ?? 0), modelTurns: metrics.modelTurns },
    traceComplete: (metrics.trace?.dropped ?? 0) === 0,
  };
}

export interface RouteComparison {
  baseline: RouteProfile; candidate: RouteProfile;
  delta: { requests: number; promptBytes: number; uncachedInput: number; cachedInput: number; deviceObservations: number; surfaceRefreshes: number; modelMs: number; toolMs: number; discoveryMs: number };
  /** Request headers (model, instructions, tool definitions, cache key) differ between the runs: a semantic prompt change. */
  headerChanged: boolean;
  /** Conditions under which the comparison cannot support a conclusion, stated rather than averaged away. */
  caveats: string[];
  conclusion: 'fewer_round_trips_same_model_cost' | 'fewer_round_trips_higher_model_cost' | 'no_round_trip_reduction' | 'inconclusive';
}

export function compareRoutes(baseline: RunMetrics, candidate: RunMetrics): RouteComparison {
  const a = routeProfile(baseline), b = routeProfile(candidate);
  const caveats: string[] = [];
  if (!a.requests.complete || !b.requests.complete) caveats.push('request fingerprint coverage is incomplete');
  if (!a.traceComplete || !b.traceComplete) caveats.push('trace ring dropped events; route counts are lower bounds');
  const headerSet = (metrics: RunMetrics) => [...new Set((metrics.requests ?? []).map(request => request.headerHash))].sort().join();
  const headerChanged = headerSet(baseline) !== headerSet(candidate);
  if (headerChanged) caveats.push('request headers differ (instructions, tools, model or cache key): prompt semantics changed');
  const delta = {
    requests: b.requests.observed - a.requests.observed, promptBytes: b.requests.promptBytes.total - a.requests.promptBytes.total,
    uncachedInput: b.tokens.uncachedInput - a.tokens.uncachedInput, cachedInput: b.tokens.cachedInput - a.tokens.cachedInput,
    deviceObservations: b.routing.deviceObservations - a.routing.deviceObservations, surfaceRefreshes: b.routing.surfaceRefreshes - a.routing.surfaceRefreshes,
    modelMs: b.criticalPath.modelMs - a.criticalPath.modelMs, toolMs: b.criticalPath.toolMs - a.criticalPath.toolMs, discoveryMs: b.criticalPath.discoveryMs - a.criticalPath.discoveryMs,
  };
  const conclusion: RouteComparison['conclusion'] = caveats.some(caveat => caveat.includes('incomplete')) ? 'inconclusive'
    : delta.deviceObservations >= 0 ? 'no_round_trip_reduction'
    : delta.uncachedInput > 0 || delta.promptBytes > 0 ? 'fewer_round_trips_higher_model_cost' : 'fewer_round_trips_same_model_cost';
  return { baseline: a, candidate: b, delta, headerChanged, caveats, conclusion };
}
