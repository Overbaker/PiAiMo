// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { TaskTraceContext } from '@aimo/contracts';
import type { PiDiagnostic, RunMetrics } from './workflow-metrics.js';

export type TaskStage = 'prepare' | 'compile' | 'queue' | 'rpc' | 'host' | 'projection' | 'upload' | 'image_delivery' | 'verification';
export interface TaskStageSpan {
  kind: 'task_stage'; id: string; parentId: string; requestId?: string; toolCallId?: string;
  stage: TaskStage; startedAt: string; durationMs: number;
  status: 'succeeded' | 'failed' | 'partial' | 'unknown';
  task?: TaskTraceContext;
}
export type TaskTraceEvent = (PiDiagnostic | TaskStageSpan) & { task?: TaskTraceContext };
export interface TaskTraceSource {
  modelTurns: number;
  trace?: { events: TaskTraceEvent[]; dropped: number };
}

/** Resolve explicit correlation edges only; never guess a task from the last active step. */
export function traceToolCallId(event: TaskTraceEvent, history: readonly TaskTraceEvent[]): string | undefined {
  if ('toolCallId' in event && event.toolCallId) return event.toolCallId;
  if (!('parentId' in event)) return undefined;
  let parent = event.parentId;
  const seen = new Set<string>();
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const ancestor = history.find(candidate => 'id' in candidate && candidate.id === parent);
    if (!ancestor) return parent;
    if ('toolCallId' in ancestor && ancestor.toolCallId) return ancestor.toolCallId;
    parent = 'parentId' in ancestor ? ancestor.parentId : undefined;
  }
  return undefined;
}

const finite = (n: number): boolean => Number.isFinite(n) && n >= 0;
const stageNames: TaskStage[] = ['prepare', 'compile', 'queue', 'rpc', 'host', 'projection', 'upload', 'image_delivery', 'verification'];
const reasonNames: NonNullable<TaskTraceContext['reason']>[] = ['artifact_plumbing', 'schema_repair', 'fresh_evidence', 'user_ambiguity', 'model_revision', 'infrastructure_recovery', 'unknown'];

/** Union of observed intervals. This is NOT total runtime or a sum of nested spans. */
function intervalUnion(intervals: [number, number][]): number | null {
  if (!intervals.length) return null;
  intervals.sort((a, b) => a[0] - b[0]);
  let [start, end] = intervals[0]!, total = 0;
  for (const [a, b] of intervals.slice(1)) {
    if (a > end) { total += end - start; start = a; end = b; }
    else end = Math.max(end, b);
  }
  return total + end - start;
}

function identity(event: TaskTraceEvent): string | undefined {
  if (event.kind === 'route' || event.kind === 'task_stage') return `${event.kind}:${event.id}`;
  if (event.kind === 'tool' && event.toolCallId) return `tool:${event.toolCallId}`;
  if ((event.kind === 'model' || event.kind === 'request' || event.kind === 'request_start') && event.requestId) return `${event.kind}:${event.requestId}`;
  return undefined;
}

/** Read-only projection for old and new ledgers; never manufactures historical semantic evidence. */
export function summarizeTaskTrace(source: TaskTraceSource | RunMetrics) {
  const trace = source.trace as TaskTraceSource['trace'];
  const events = trace?.events ?? [];
  const counts = { modelRequests: 0, modelResponses: 0, modelToolCalls: 0, backendDiscoverySpans: 0,
    catalogReuseSpans: 0, remoteDiscoverySpans: 0, executionWaitSpans: 0, artifactReadCalls: 0, composedStageSpans: 0, backendRpcSpans: 0, hostStageSpans: 0 };
  const reasons = Object.fromEntries(reasonNames.map(name => [name, 0])) as Record<NonNullable<TaskTraceContext['reason']>, number>;
  const stageDurationMs = Object.fromEntries(stageNames.map(name => [name, 0])) as Record<TaskStage, number>;
  const stageOutcomes = Object.fromEntries(stageNames.map(name => [name, { succeeded: 0, failed: 0, partial: 0, unknown: 0 }])) as Record<TaskStage, Record<TaskStageSpan['status'], number>>;
  const layerDurationMs = { model: 0, tool: 0, discovery: 0, executionWait: 0 };
  const seen = new Set<string>(), duplicateIds = new Set<string>();
  const intervals: [number, number][] = [];
  const linkedSteps = new Set<string>(), executions = new Set<string>(), artifacts = new Set<string>();
  let duplicateEvents = 0, invalidTimings = 0, toolsWithStep = 0, toolsWithReason = 0, modelsWithEffort = 0;
  for (const event of events) {
    const key = identity(event);
    if (key && seen.has(key)) { duplicateEvents++; duplicateIds.add(key); continue; }
    if (key) seen.add(key);
    if ('durationMs' in event) {
      const start = 'startedAt' in event && event.startedAt ? Date.parse(event.startedAt) : NaN;
      if (Number.isFinite(start) && finite(event.durationMs)) intervals.push([start, start + event.durationMs]);
      else invalidTimings++;
    }
    if (event.task?.stepId) linkedSteps.add(event.task.stepId);
    if (event.task?.executionId) executions.add(event.task.executionId);
    for (const ref of event.task?.evidenceRefs ?? []) artifacts.add(`${ref.artifactId}:${ref.version}`);
    if (event.kind === 'request_start') counts.modelRequests++;
    if (event.kind === 'model') {
      counts.modelResponses++; if (finite(event.durationMs)) layerDurationMs.model += event.durationMs;
      if (event.task?.effort) modelsWithEffort++;
    }
    if (event.kind === 'tool') {
      counts.modelToolCalls++; if (finite(event.durationMs)) layerDurationMs.tool += event.durationMs;
      if (event.name === 'aimo_read_artifact') counts.artifactReadCalls++;
      if (event.task?.stepId) toolsWithStep++;
      const reason = event.task?.reason;
      if (reason && reasonNames.includes(reason) && reason !== 'unknown') { reasons[reason]++; toolsWithReason++; }
      else reasons.unknown++;
    }
    if (event.kind === 'route') {
      if (event.executionId) executions.add(event.executionId);
      if (event.phase === 'discovery') {
        counts.backendDiscoverySpans++;
        if (event.reuse === 'catalog') counts.catalogReuseSpans++;
        if (event.reuse === 'remote') counts.remoteDiscoverySpans++;
        if (finite(event.durationMs)) layerDurationMs.discovery += event.durationMs;
      }
      if (event.phase === 'executionWait') {
        counts.executionWaitSpans++;
        if (finite(event.durationMs)) layerDurationMs.executionWait += event.durationMs;
      }
    }
    if (event.kind === 'task_stage') {
      counts.composedStageSpans++;
      if (event.stage === 'host') counts.hostStageSpans++;
      if (event.stage === 'rpc') counts.backendRpcSpans++;
      if (stageNames.includes(event.stage) && finite(event.durationMs)) stageDurationMs[event.stage] += event.durationMs;
      if (stageNames.includes(event.stage) && Object.hasOwn(stageOutcomes[event.stage], event.status)) stageOutcomes[event.stage][event.status]++;
    }
  }
  const available = !!trace && events.length > 0;
  const dropped = trace?.dropped ?? null;
  const expected = source.modelTurns;
  const sampling = !available ? 'unavailable' : dropped || counts.modelResponses < expected || duplicateEvents || invalidTimings ? 'partial' : 'observed';
  return {
    schemaVersion: 'aimo/task-trace-summary/v1',
    coverage: { sampling, expectedModelTurns: expected, observedModelResponses: counts.modelResponses, droppedEvents: dropped,
      duplicateEvents, duplicateIds: [...duplicateIds], invalidTimings, toolsWithStep, toolsWithoutStep: counts.modelToolCalls - toolsWithStep,
      toolsWithReason, toolsWithUnknownReason: counts.modelToolCalls - toolsWithReason, modelsWithEffort,
      semantic: !available ? 'unavailable' : counts.modelToolCalls > 0 && toolsWithStep === counts.modelToolCalls && toolsWithReason === counts.modelToolCalls ? 'observed' : 'partial' },
    countBasis: 'retained_trace_events', counts, reasons, stageOutcomes, links: { stepIds: [...linkedSteps], executionIds: [...executions], artifactKeys: [...artifacts] },
    timing: { endToEndMs: null, observedSpanUnionMs: intervalUnion(intervals), layerDurationMs, stageDurationMs,
      basis: 'Retained observations only; layer and stage durations can overlap. Supply independently measured accepted-to-delivered wall time for benchmarks.' },
    interpretation: 'Artifact reads are counted, not assumed waste. Missing historical stages, effects, effort and image-delivery receipts remain unknown.',
  };
}

/** Persist through the caller's normal observation sink; failures must not change work outcomes. */
export async function observeTaskStage<T>(
  span: Omit<TaskStageSpan, 'kind' | 'startedAt' | 'durationMs' | 'status'>,
  observe: (event: TaskStageSpan) => void,
  action: () => Promise<T>,
  outcome: (value: T) => TaskStageSpan['status'] = () => 'succeeded',
): Promise<T> {
  const startedAt = new Date().toISOString(), start = performance.now();
  let status: TaskStageSpan['status'] = 'failed';
  try { const result = await action(); try { status = outcome(result); } catch { status = 'unknown'; } return result; }
  finally {
    try { observe({ ...span, kind: 'task_stage', startedAt, durationMs: performance.now() - start, status }); }
    catch { /* Observability cannot replace the authoritative result or error. */ }
  }
}
