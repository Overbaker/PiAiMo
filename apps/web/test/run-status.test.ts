// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasTaskArea, Run, TaskAction, TaskStep } from '@aimo/contracts/web';
import { activeRunOf, cacheHitRatio, formatElapsed, lockNotice, openDecisions, runStatus, zoomLevel, type ZoomLevel } from '../src/design-canvas/run-status.js';

const step = (stepId: string, status: TaskStep['status'], kind: TaskStep['kind'] = 'execution'): TaskStep => ({ stepId, title: `步骤 ${stepId}`, activity: '', kind, proposedStatus: 'pending', status, dependencies: [], artifactRefs: [], messageIds: [], toolCallIds: [] });
const action = (actionId: string, artifactId?: string, status: TaskAction['status'] = 'open'): TaskAction => ({ actionId, runId: 'r1', revision: 1, kind: 'input', status, title: '确认', reason: '', questions: [{ questionId: 'q', kind: 'choice', prompt: '继续？', required: true, options: [{ optionId: 'yes', label: '继续' }] }] as unknown as TaskAction['questions'], artifactRefs: artifactId ? [{ artifactId, version: 1 }] as TaskAction['artifactRefs'] : [], targets: [] });
const run = (runId: string, patch: Partial<Run> = {}): Run => ({ runId, conversationId: 'c', phase: 'running', outcome: null, acceptedAt: '2026-09-23T00:00:00.000Z', revision: 1, eventCursor: 0, frozenInput: { intent: '做一个屋顶' }, frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false }, ...patch } as unknown as Run);
const area = (runRefs: string[], placements: Array<{ placementId: string; kind: string; resourceId: string; version?: number }>): CanvasTaskArea => ({ areaId: 'a', runRefs, placements: placements.map(value => ({ placementId: value.placementId, resourceRef: { kind: value.kind, resourceId: value.resourceId, ...(value.version ? { version: value.version } : {}) } })) } as unknown as CanvasTaskArea);

test('run status counts executable steps and reads idle without a run', () => {
  assert.deepEqual(runStatus(undefined), { state: 'idle', label: '排队', runningPackages: 0 });
  const status = runStatus(run('r1', { taskPlan: { steps: [step('g', 'running', 'group'), step('1', 'completed'), step('2', 'completed'), step('3', 'running'), step('4', 'pending'), step('5', 'skipped')] } as Run['taskPlan'] }));
  assert.equal(status.state, 'running');
  assert.deepEqual(status.step, { index: 3, count: 4, title: '步骤 3', stepId: '3' });
  assert.equal(runStatus(run('r1', { phase: 'terminal', outcome: 'succeeded', taskPlan: { steps: [step('1', 'completed')] } as Run['taskPlan'] })).step?.index, 1);
  assert.equal(runStatus(run('r1', { taskActions: [action('x')] })).state, 'waiting');
});

test('the active run is the latest live run, else the latest run', () => {
  const runs = [run('a'), run('b', { phase: 'terminal', outcome: 'failed' })];
  assert.equal(activeRunOf(area(['a', 'b'], []), runs)?.runId, 'a');
  assert.equal(activeRunOf(area(['b'], []), runs)?.runId, 'b');
  assert.equal(activeRunOf(area([], []), runs), undefined);
});

test('each open decision of each run is counted once and lands on exactly one card', () => {
  const shared = action('d1', 'art');
  const runs = [run('r1', { taskActions: [shared, action('d2'), action('d3', undefined, 'resolved')] }), run('r2', { taskActions: [shared] })];
  const placed = area(['r1', 'r2'], [{ placementId: 'task-1', kind: 'task', resourceId: 'r1' }, { placementId: 'art-card', kind: 'artifact', resourceId: 'art', version: 1 }]);
  const decisions = openDecisions(placed, runs);
  assert.deepEqual(decisions.map(value => [value.run.runId, value.action.actionId, value.placementId]), [['r1', 'd1', 'art-card'], ['r1', 'd2', 'task-1'], ['r2', 'd1', 'art-card']]);
  assert.equal(new Set(decisions.map(value => `${value.run.runId}:${value.action.actionId}`)).size, decisions.length);
  const budget = { ...action('budget-pause'), runId: 'r2' };
  assert.equal(openDecisions(area(['r1', 'r2'], []), [run('r1', { taskActions: [action('budget-pause')] }), run('r2', { taskActions: [budget] })]).length, 2, 'the same decision id in two runs is two decisions');
  assert.deepEqual(openDecisions(area(['r1'], []), runs).map(value => value.placementId), [undefined, undefined], 'unplaced decisions still count');
  assert.deepEqual(openDecisions(undefined, runs), []);
});

test('cache hit ratio is unavailable until the worker has read input', () => {
  assert.equal(cacheHitRatio({ input: 0, output: 5, cacheRead: 0, cacheWrite: 0, cost: null }), undefined);
  assert.equal(cacheHitRatio({ input: 250, output: 5, cacheRead: 750, cacheWrite: 0, cost: null }), .75);
  assert.equal(formatElapsed(65_000), '1:05');
  assert.equal(formatElapsed(3_725_000), '1:02:05');
  assert.equal(formatElapsed(-10), '0:00');
});

test('zoom level uses fixed thresholds with hysteresis and never flickers on a boundary', () => {
  assert.equal(zoomLevel(.3), 'overview'); assert.equal(zoomLevel(.35), 'preview'); assert.equal(zoomLevel(.8), 'detail');
  assert.equal(zoomLevel(.355, 'overview'), 'overview'); assert.equal(zoomLevel(.36, 'overview'), 'preview');
  assert.equal(zoomLevel(.345, 'preview'), 'preview'); assert.equal(zoomLevel(.339, 'preview'), 'overview');
  assert.equal(zoomLevel(.805, 'preview'), 'preview'); assert.equal(zoomLevel(.795, 'detail'), 'detail');
  assert.equal(zoomLevel(.2, 'detail'), 'overview'); assert.equal(zoomLevel(2, 'overview'), 'detail');
  // Property: for any zoom sequence, the level differs from the raw level only within the hysteresis band.
  let level: ZoomLevel | undefined; let seed = 7;
  for (let index = 0; index < 2000; index++) {
    seed = seed * 16807 % 2147483647; const zoom = .02 + (seed / 2147483647) * 1.2;
    level = zoomLevel(zoom, level);
    const raw = zoomLevel(zoom), near = [.35, .8].some(bound => Math.abs(zoom - bound) <= .01 + 1e-9);
    if (!near) assert.equal(level, raw, `zoom ${zoom}`);
  }
});

test('the service cache ratio wins, and a lock notice appears only when narrowing was overridden', () => {
  const usage = { input: 250, output: 5, cacheRead: 750, cacheWrite: 0, cost: null };
  assert.equal(cacheHitRatio(usage, .5), .5);
  assert.equal(cacheHitRatio(usage, null), undefined, 'the service says no input yet');
  assert.equal(cacheHitRatio(usage, undefined), .75, 'older runs fall back to raw usage');
  assert.equal(cacheHitRatio({ input: 0, output: 0, cacheRead: 50, cacheWrite: 50, cost: null }), .5, 'cache writes count as input read');
  assert.equal(lockNotice(run('r', { workerAcceptance: { narrowingOverridden: false, models: [] } } as Partial<Run>)), undefined);
  assert.match(lockNotice(run('r', { workerAcceptance: { narrowingOverridden: true, models: [{ provider: 'p', id: 'm-locked' }] } } as Partial<Run>))!, /m-locked/);
});

test('a run the user cancelled is labelled 已由你取消; other cancelled or stopped runs keep their label', () => {
  const byUser = runStatus(run('r', { phase: 'terminal', outcome: 'cancelled', cancelSummary: { requested: true } } as Partial<Run>));
  assert.deepEqual([byUser.state, byUser.label], ['cancelled', '已结束']);
  assert.equal(runStatus(run('r', { phase: 'terminal', outcome: 'cancelled' })).label, '已结束');
  assert.equal(runStatus(run('r', { phase: 'terminal', outcome: 'abandoned', cancelSummary: { requested: true } } as Partial<Run>)).label, '已结束');
  assert.equal(runStatus(run('r', { phase: 'cancelling', cancelSummary: { requested: true } } as Partial<Run>)).label, '进行中');
});
