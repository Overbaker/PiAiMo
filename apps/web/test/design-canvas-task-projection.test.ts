// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Run, TaskPlan, TaskStep } from '@aimo/contracts/web';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { projectTasks } from '../src/design-canvas/task-projection.js';
import { TaskStepList } from '../src/design-canvas/task-details.js';

const baseRun = (phase: Run['phase'], outcome: Run['outcome'] = null): Run => ({ runId: 'run', conversationId: 'conversation', phase, outcome, acceptedAt: '2026-09-21T00:00:00Z', revision: 0, eventCursor: 0, frozenInput: { clientRequestId: 'request', intent: 'Model prose says everything is complete', boardId: 'board', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: false, executions: [] }, skillBundleHash: 'sha256:' + 'a'.repeat(64) });
const step = (stepId: string, status: TaskStep['status']): TaskStep => ({ stepId, title: stepId, activity: '', proposedStatus: status === 'completed' ? 'completed' : status === 'running' ? 'in_progress' : 'pending', status, dependencies: [], artifactRefs: [], messageIds: [], toolCallIds: [] });
const plan = (steps: TaskStep[]): TaskPlan => ({ schemaVersion: 'aimo/task-plan/v1', planId: 'plan', runId: 'run', revision: 1, goal: 'Design', steps, updatedAt: '2026-09-21T00:00:00Z' });

test('authoritative plan states override completion prose and stay visibly distinct', () => {
  const run = { ...baseRun('running'), taskPlan: plan([step('pending', 'pending'), step('running', 'running'), { ...step('verify', 'verifying'), verificationNote: '等待视觉核验' }, step('unknown', 'unknown'), step('cancelled', 'cancelled'), step('done', 'completed')]) };
  const projected = projectTasks([run]);
  assert.deepEqual(projected.map(value => value.group), ['pending', 'running', 'attention', 'attention', 'attention', 'completed']);
  assert.deepEqual(projected.map(value => value.status), ['待开始', '进行中', '待核验', '结果待核查', '已取消', '已核验完成']);
  assert.equal(projected.find(value => value.key.endsWith(':verify'))?.detail, '等待视觉核验');
  assert.equal(projected.some(value => value.title.includes('prose')), false);
});

test('runs without a plan use exact terminal and recovery states without inventing steps', () => {
  assert.deepEqual(projectTasks([baseRun('terminal', 'failed')]).map(value => [value.group, value.status]), [['attention', '任务失败']]);
  assert.deepEqual(projectTasks([baseRun('terminal', 'cancelled')]).map(value => [value.group, value.status]), [['attention', '已取消']]);
  assert.deepEqual(projectTasks([baseRun('recovery_required')]).map(value => [value.group, value.status]), [['attention', '结果待核查']]);
  assert.deepEqual(projectTasks([]), []);
});

test('a failed run remains visible even when model-authored plan steps claim completion', () => {
  const failed = { ...baseRun('terminal', 'failed'), taskPlan: plan([step('claimed-done', 'completed')]) };
  assert.deepEqual(projectTasks([failed]).map(value => [value.group, value.status]), [['completed', '已核验完成'], ['attention', '任务失败']]);
  const awaiting = { ...baseRun('running'), taskPlan: plan([step('claimed-done', 'completed')]) };
  assert.deepEqual(projectTasks([awaiting]).map(value => [value.group, value.status]), [['completed', '已核验完成'], ['attention', '等待最终核验']]);
});

test('selected task panel lists the live plan steps instead of repeated detail toggles', () => {
  const run = { ...baseRun('running'), taskPlan: plan([step('读取边界', 'completed'), step('确定模块', 'running'), step('生成平面', 'pending'), step('跳过', 'skipped')]) };
  const html = renderToStaticMarkup(h(TaskStepList, { run }));
  assert.match(html, /任务进度 · 1\/3/);
  assert.deepEqual([...html.matchAll(/data-task-status="([a-z_]+)"/g)].map(match => match[1]), ['completed', 'running', 'pending']);
  assert.match(html, /确定模块.*进行中/);
  assert.equal(renderToStaticMarkup(h(TaskStepList, { run: baseRun('running') })), '');
});

test('a user-cancelled run reads 已由你取消 and never surfaces the aborted model turn as a failure', () => {
  // Run 6fe772a3: cancelled by the user, yet the run carried model_response_incomplete from the aborted turn.
  const error = { code: 'model_response_incomplete', category: 'execution', message: '模型响应异常终止，任务尚未完成。请检查服务状态后重试。' } as unknown as NonNullable<Run['error']>;
  const cancelled = { ...baseRun('terminal', 'cancelled'), cancelSummary: { requested: true, modelStopped: true, executions: [] }, error };
  for (const run of [cancelled, { ...cancelled, taskPlan: plan([step('done', 'completed'), step('left', 'pending')]) }]) {
    const outcome = projectTasks([run]).find(value => !value.step)!;
    assert.equal(outcome.status, '已由你取消');
    assert.equal(outcome.detail, undefined);
    assert.equal(JSON.stringify(projectTasks([run]).map(value => [value.status, value.detail])).includes('模型响应异常终止'), false);
  }
  const failed = projectTasks([{ ...baseRun('terminal', 'failed'), error }])[0]!;
  assert.deepEqual([failed.status, failed.detail], ['任务失败', error.message]);
  assert.equal(projectTasks([baseRun('terminal', 'cancelled')])[0]!.status, '已取消');
});

test('a provider failure recorded before the user cancelled stays a secondary detail under 已由你取消', () => {
  const error = { code: 'provider_unavailable', category: 'transport', message: '模型服务暂不可用。' } as unknown as NonNullable<Run['error']>;
  const run = { ...baseRun('terminal', 'cancelled'), cancelSummary: { requested: true, modelStopped: true, executions: [] }, error };
  for (const value of [run, { ...run, taskPlan: plan([step('left', 'pending')]) }]) {
    const outcome = projectTasks([value]).find(task => !task.step)!;
    assert.deepEqual([outcome.status, outcome.detail], ['已由你取消', '取消前已出现：模型服务暂不可用。']);
  }
});
