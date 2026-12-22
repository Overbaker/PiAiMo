// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Run } from '@aimo/contracts/web';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { continuationFactItem, continuationNotice, ContinuationFactsNotice } from '../src/design-canvas/continuation-facts.js';

const run = (patch: Partial<Run> = {}): Run => ({ runId: 'run-2', conversationId: 'c', phase: 'running', outcome: null, acceptedAt: '2026-09-24T09:23:00Z', revision: 1, eventCursor: 0, frozenInput: { clientRequestId: 'r', intent: '继续', boardId: 'b', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: false, executions: [] }, ...patch } as Run);
const facts: NonNullable<Run['continuationFacts']> = [
  { executionId: '571319f2-0000-4000-8000-000000000001', originRunId: '61f3d9de-0000-4000-8000-000000000001', state: 'requires_user', outcome: 'failed', code: 'RuntimeFailed' },
  { executionId: '8cda7300-0000-4000-8000-000000000002', originRunId: '61f3d9de-0000-4000-8000-000000000001', state: 'requires_reconciliation', outcome: 'unknown', code: 'execution_unresolved' },
];

test('3.13 a continuation run lists each unresolved fact with its source run, without asking for anything', () => {
  const notice = continuationNotice(run({ continuationOfRunId: '61f3d9de-0000-4000-8000-000000000001', continuationFacts: facts }))!;
  assert.equal(notice.title, '上一轮留下 2 个未解决的执行事实'); assert.equal(notice.remaining, 0);
  assert.deepEqual(notice.items.map(item => [item.label, item.source]), [['执行 571319f2 · 执行失败，副作用未确认 · RuntimeFailed', '来自上一轮 61f3d9de'], ['执行 8cda7300 · 结果未确认 · execution_unresolved', '来自上一轮 61f3d9de']]);
  const html = renderToStaticMarkup(h(ContinuationFactsNotice, { run: run({ continuationOfRunId: 'x', continuationFacts: facts }) }));
  assert.match(html, /role="note"/); assert.match(html, /上一轮留下 2 个未解决的执行事实/); assert.doesNotMatch(html, /<button/);
  assert.equal(continuationNotice(run({ continuationOfRunId: 'x', continuationFacts: [] })), undefined);
  assert.equal(renderToStaticMarkup(h(ContinuationFactsNotice, { run: run() })), '');
});

test('8: legacy continuations show their facts; only the direct predecessor is 「上一轮」; unknown states still read', () => {
  const legacy = continuationNotice(run({ continuationFacts: facts }))!;
  assert.equal(legacy.items.length, 2); assert.ok(legacy.items.every(item => item.source.startsWith('来自更早的运行')));
  const earlier = { ...facts[0]!, originRunId: 'aaaaaaaa-0000-4000-8000-000000000009' };
  const mixed = continuationNotice(run({ continuationOfRunId: facts[1]!.originRunId, continuationFacts: [earlier, facts[1]!] }))!;
  assert.deepEqual(mixed.items.map(item => item.source), ['来自更早的运行 aaaaaaaa', '来自上一轮 61f3d9de']);
  assert.equal(continuationFactItem({ ...facts[0]!, state: 'future_state' as never }).label, '执行 571319f2 · 执行事实未解决 · RuntimeFailed');
});

test('5: a bounded public view shows the total and pages the rest through the run route', () => {
  const many = Array.from({ length: 64 }, (_, index) => ({ ...facts[0]!, executionId: index.toString(16).padStart(8, '0') + '-0000-4000-8000-000000000000' }));
  const notice = continuationNotice(run({ continuationOfRunId: facts[0]!.originRunId, continuationFacts: many, continuationFactCount: 1100 }))!;
  assert.equal(notice.title, '上一轮留下 1100 个未解决的执行事实'); assert.equal(notice.items.length, 64); assert.equal(notice.remaining, 1036);
  const controller = { api: { request: async () => ({ runId: 'run-2', total: 1100, offset: 64, facts: [] }) } } as never;
  const html = renderToStaticMarkup(h(ContinuationFactsNotice, { run: run({ continuationOfRunId: 'x', continuationFacts: many, continuationFactCount: 1100 }), controller }));
  assert.match(html, /显示其余 1036 个/);
  assert.match(renderToStaticMarkup(h(ContinuationFactsNotice, { run: run({ continuationFacts: many, continuationFactCount: 1100 }) })), /另有 1036 个/);
});
