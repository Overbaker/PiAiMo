// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeTaskTrace, observeTaskStage, type TaskTraceEvent, type TaskStageSpan } from '../src/task-trace.js';

const ts = (ms: number) => new Date(Date.UTC(2026, 8, 16, 0, 0, 0, ms)).toISOString();
test('one composed tool keeps backend and host stages distinct without summing nested time', () => {
  const task = { stepId: 'survey', snapshotId: 'snapshot', evidenceRefs: [{ artifactId: 'survey', version: 1 }], executionId: 'execution', reason: 'fresh_evidence' as const };
  const events: TaskTraceEvent[] = [
    { kind: 'request_start', requestId: 'request', startedAt: ts(0) },
    { kind: 'model', requestId: 'request', startedAt: ts(0), durationMs: 100, inputTokens: 10, outputTokens: 2, task: { effort: 'medium' } },
    { kind: 'tool', toolCallId: 'tool', requestId: 'request', name: 'aimo_investigate', source: 'cloud', isError: false, startedAt: ts(100), durationMs: 400, task },
    { kind: 'route', id: 'discover', parentId: 'tool', phase: 'discovery', trigger: 'aimo_investigate', startedAt: ts(110), durationMs: 50, reuse: 'catalog', task },
    { kind: 'task_stage', id: 'rpc-discover', parentId: 'discover', stage: 'rpc', startedAt: ts(110), durationMs: 50, status: 'succeeded', task },
    { kind: 'task_stage', id: 'rpc-host', parentId: 'tool', stage: 'rpc', startedAt: ts(160), durationMs: 210, status: 'succeeded', task },
    { kind: 'task_stage', id: 'host', parentId: 'tool', stage: 'host', startedAt: ts(160), durationMs: 200, status: 'succeeded', task },
    { kind: 'task_stage', id: 'project', parentId: 'tool', stage: 'projection', startedAt: ts(360), durationMs: 100, status: 'succeeded', task },
  ];
  const result = summarizeTaskTrace({ modelTurns: 1, trace: { events, dropped: 0 } });
  assert.equal(result.counts.modelToolCalls, 1); assert.equal(result.counts.backendDiscoverySpans, 1);
  assert.equal(result.counts.composedStageSpans, 4); assert.equal(result.counts.hostStageSpans, 1); assert.equal(result.counts.backendRpcSpans, 2);
  assert.equal(result.timing.observedSpanUnionMs, 500); assert.equal(result.timing.endToEndMs, null);
  assert.equal(result.timing.stageDurationMs.host, 200); assert.equal(result.coverage.semantic, 'observed');
  assert.deepEqual(result.links, { stepIds: ['survey'], executionIds: ['execution'], artifactKeys: ['survey:1'] });
  assert.equal(result.reasons.fresh_evidence, 1);
});

test('legacy 1/63 samples do not invent missing stages, image reads, effort or stable routes', () => {
  const legacy = { modelTurns: 63, invalidToolCalls: 0, requests: [{ kind: 'request' as const, headerHash: 'hash', inputItems: 1, inputBytes: 5, commonPrefixItems: 0, commonPrefixBytes: 0, headerChanged: false }] };
  const before = JSON.stringify(legacy), summary = summarizeTaskTrace(legacy);
  assert.equal(summary.coverage.sampling, 'unavailable'); assert.equal(summary.coverage.semantic, 'unavailable');
  assert.equal(summary.coverage.expectedModelTurns, 63); assert.equal(summary.coverage.droppedEvents, null);
  assert.equal(summary.timing.observedSpanUnionMs, null); assert.equal(summary.timing.endToEndMs, null);
  assert.equal(JSON.stringify(legacy), before);
});

test('artifact reading is not inferred to be plumbing, missing timings and duplicate events stay explicit', () => {
  const tool: TaskTraceEvent = { kind: 'tool', toolCallId: 'read', name: 'aimo_read_artifact', source: 'cloud', isError: false, durationMs: 10 };
  const result = summarizeTaskTrace({ modelTurns: 3, trace: { events: [tool, tool], dropped: 10 } });
  assert.equal(result.counts.modelToolCalls, 1); assert.equal(result.counts.artifactReadCalls, 1);
  assert.equal(result.coverage.duplicateEvents, 1); assert.equal(result.coverage.invalidTimings, 1);
  assert.equal(result.coverage.sampling, 'partial'); assert.equal(result.reasons.unknown, 1); assert.equal(result.reasons.artifact_plumbing, 0);
});

test('different failure layers remain separate and observed parallel intervals are not double-counted', () => {
  const events: TaskTraceEvent[] = [
    { kind: 'task_stage', id: 'capture', parentId: 'tool', stage: 'host', startedAt: ts(0), durationMs: 100, status: 'succeeded' },
    { kind: 'task_stage', id: 'delivery', parentId: 'tool', stage: 'image_delivery', startedAt: ts(50), durationMs: 100, status: 'failed' },
    { kind: 'tool', toolCallId: 'tool', name: 'capture', source: 'cloud', isError: false, durationMs: 150, startedAt: ts(0) },
  ];
  const result = summarizeTaskTrace({ modelTurns: 0, trace: { events, dropped: 0 } });
  assert.equal(result.timing.observedSpanUnionMs, 150); assert.equal(result.timing.stageDurationMs.host, 100);
  assert.equal(result.timing.stageDurationMs.image_delivery, 100); assert.equal(result.coverage.semantic, 'partial');
  assert.equal(result.stageOutcomes.host.succeeded, 1); assert.equal(result.stageOutcomes.image_delivery.failed, 1);
});

test('stage observer emits success/failure and preserves work outcome when its sink fails', async () => {
  const events: TaskStageSpan[] = [];
  const base = { id: 'prepare', parentId: 'tool', stage: 'prepare' as const };
  assert.equal(await observeTaskStage(base, e => { events.push(e); }, async () => 42), 42);
  const failure = new Error('original');
  await assert.rejects(observeTaskStage({ ...base, id: 'failed' }, e => { events.push(e); }, async () => { throw failure; }), e => e === failure);
  assert.deepEqual(events.map(e => e.status), ['succeeded', 'failed']);
  assert.ok(events.every(e => e.durationMs >= 0));
  assert.equal(await observeTaskStage(base, () => { throw new Error('sink'); }, async () => 42), 42);
  await assert.rejects(observeTaskStage(base, () => { throw new Error('sink'); }, async () => { throw failure; }), e => e === failure);
});
