// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasTaskArea, Run } from '@aimo/contracts/web';
import { taskInputView } from '../src/design-canvas/task-input.js';

const run = (runId: string, phase: Run['phase'], intent = `Intent of ${runId}`) => ({ runId, conversationId: 'c', phase, outcome: phase === 'terminal' ? 'succeeded' : null, frozenInput: { intent }, cancelSummary: { requested: false }, executionSummaries: [], workerTasks: [] }) as unknown as Run;
const area = (runRefs: string[], runId?: string) => ({ runRefs, draft: { intent: '', references: [], ...(runId ? { taskInput: { runId, placementId: `card-${runId}` } } : {}) } }) as unknown as CanvasTaskArea;

test('the dock hint says continue only for the finished latest task and branch otherwise', () => {
  const runs = [run('a', 'terminal'), run('b', 'terminal'), run('live', 'running')];
  assert.equal(taskInputView(area(['a', 'b'], 'b'), runs)?.hint, '将延续当前对话（云端受理时最终判定）');
  assert.equal(taskInputView(area(['a', 'b'], 'a'), runs)?.hint, '将从此处分支（云端受理时最终判定）', 'a mid-chain task branches');
  assert.equal(taskInputView(area(['a', 'live'], 'live'), runs)?.hint, '将从此处分支（云端受理时最终判定）', 'a running task branches');
  assert.equal(taskInputView(area(['a']), runs), undefined);
  assert.deepEqual(taskInputView(area(['a'], 'gone'), runs), { runId: 'gone', label: '所选任务', state: 'idle', status: '未加载', hint: '发送时由云端判定延续或分支' }, 'an unloaded task stays visible and removable');
});

test('the pill label prefers the plan goal and is truncated to 40 characters', () => {
  const long = run('a', 'terminal', 'x'.repeat(60));
  assert.equal(taskInputView(area(['a'], 'a'), [long])!.label.length, 40);
  const planned = { ...long, taskPlan: { goal: '高层塔楼体量', steps: [] } } as unknown as Run;
  assert.equal(taskInputView(area(['a'], 'a'), [planned])!.label, '高层塔楼体量');
  assert.ok(taskInputView(area(['a'], 'a'), [long])!.status.length > 0);
});
