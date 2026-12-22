// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuthSession, Board, CanvasTaskArea, CanvasVisualAction, Run, TaskAction } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { freezeRunIntent } from '../src/board-model.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { answerContinues, deferredAnswerIntent, executionModeLabels, executionModeOf, executionModes, withExecutionMode } from '../src/design-canvas/approval-mode.js';
import { runState } from '../src/design-canvas/run-status.js';
import { TaskActionView } from '../src/design-canvas/task-actions.js';

const board = { boardId: 'board', projectId: 'project', revision: 0, cards: [], annotations: [], relations: [] } as unknown as Board;
const choice = { questionId: 'spacing', kind: 'choice' as const, prompt: '百叶间距？', required: true, options: [{ optionId: 's150', label: '150 mm' }, { optionId: 's200', label: '200 mm' }], defaultOptionId: 's150', assumedOptionId: 's150' };
const action = (blocking?: false): TaskAction => ({ actionId: 'input-1', runId: 'r1', revision: 0, kind: 'input', status: 'open', title: '设计问题（已按暂定答案继续）', reason: '百叶间距？', questions: [choice], artifactRefs: [], targets: [], ...(blocking === false ? { blocking } : {}) });
const run = (phase: Run['phase'], actions: TaskAction[] = []) => ({ runId: 'r1', conversationId: 'c1', phase, outcome: phase === 'terminal' ? 'succeeded' : null, acceptedAt: '2026-09-30T00:00:00Z', revision: 1, eventCursor: 1, frozenInput: { intent: 'x' }, frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: true, executions: [] }, taskActions: actions }) as unknown as Run;

test('the execution-mode selector offers YOLO as a fifth option and keeps approval in the project per E3', () => {
  assert.deepEqual(executionModes, ['auto', 'operation', 'csharp', 'python', 'yolo']);
  assert.equal(executionModeLabels.yolo, 'YOLO（自动确认）');
  const draft = { intent: '', references: [], preference: 'csharp' as const };
  assert.deepEqual(withExecutionMode(draft, 'yolo'), { ...draft, preference: 'auto' });
  for (const mode of ['auto', 'operation', 'csharp', 'python'] as const) assert.deepEqual(withExecutionMode({ ...draft, approvalMode: 'yolo' as const }, mode), { ...draft, preference: mode });
  assert.equal(executionModeOf({ preference: 'auto', approvalMode: 'ask' }, 'yolo'), 'yolo');
  assert.equal(executionModeOf({ preference: 'python', approvalMode: 'yolo' }, 'ask'), 'python');
  assert.equal(executionModeOf({}), 'auto', 'an old draft without either field shows automatic');
});

test('freezeRunIntent carries approvalMode only when given', () => {
  const base = { clientRequestId: 'req', intent: 'x', board, selectedCardIds: new Set<string>(), preference: 'auto' as const };
  assert.equal('approvalMode' in freezeRunIntent(base), false);
  assert.equal(freezeRunIntent({ ...base, approvalMode: 'yolo' }).approvalMode, 'yolo');
});

function harness(t: { after(fn: () => void): void }, draft: CanvasTaskArea['draft'], placements: CanvasTaskArea['placements'] = []) {
  const values = new Map<string, string>(), descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  const state = { area: { areaId: 'a', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: ['c1'], runRefs: placements.length ? ['r1'] : [], adoptedRefs: [], placements, viewport: { x: 0, y: 0, zoom: 1 }, draft, collapsed: false, createdAt: '2026-09-30T00:00:00Z', updatedAt: '2026-09-30T00:00:00Z' } as CanvasTaskArea };
  const submitted: CanvasVisualAction[] = [];
  api.request = async <T>(operation: string, options?: { body?: unknown }) => {
    if (operation === 'getBoard') return board as T;
    if (operation === 'updateCanvasTaskArea') { state.area = { ...state.area, ...(options!.body as Partial<CanvasTaskArea>), revision: state.area.revision + 1 }; return state.area as T; }
    if (operation === 'getWorkingSet') return { conversationId: 'c1', revision: 0, entries: [] } as T;
    if (operation === 'submitCanvasVisualAction') { submitted.push(structuredClone(options!.body as CanvasVisualAction)); state.area = { ...state.area, revision: state.area.revision + 1 }; return { area: state.area, receipt: { runId: 'r2', conversationId: 'c1', phase: 'accepted', outcome: null, acceptedAt: '2026-09-30T00:00:00Z' } } as T; }
    if (operation === 'listCanvasTaskAreas') return { areas: [state.area] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    if (operation === 'listRuns' || operation === 'getRun') return (operation === 'getRun' ? run('terminal') : { runs: [] }) as T;
    throw Error('unexpected ' + operation);
  };
  const controller = new DesignCanvasController(api, 'project', 'board');
  controller.state.areas = [state.area]; controller.selectArea('a');
  return { controller, submitted, state };
}

test('the project mode overrides legacy drafts and survives sends without writing draft approvalMode', async t => {
  const yolo = harness(t, { intent: '', references: [], preference: 'auto', approvalMode: 'ask' });
  yolo.controller.state.projectSettings = { approvalMode: 'yolo', revision: 3 };
  await yolo.controller.submit('按假设继续设计百叶');
  assert.equal(yolo.submitted[0]!.intent.approvalMode, 'yolo'); assert.equal(yolo.submitted[0]!.intent.preference, 'auto');
  await yolo.controller.edit('a', area => ({ ...area, draft: withExecutionMode(area.draft, 'auto') }));
  assert.equal(yolo.submitted[0]!.intent.approvalMode, 'yolo');
  assert.equal(yolo.state.area.draft.approvalMode, undefined);
  await yolo.controller.submit('继续');
  assert.equal(yolo.submitted[1]!.intent.approvalMode, 'yolo');
  const old = harness(t, { intent: '', references: [], preference: 'operation', approvalMode: 'yolo' });
  await old.controller.submit('继续');
  assert.equal(old.submitted[0]!.intent.approvalMode, 'ask'); assert.equal(old.submitted[0]!.intent.preference, 'operation');
});

test('editing routing removes a historical per-area approval override and preserves the design draft', async t => {
  const { controller, state } = harness(t, { intent: '未发送的设计', references: [], preference: 'auto', approvalMode: 'yolo' });
  await controller.edit('a', area => ({ ...area, draft: withExecutionMode(area.draft, 'python') }));
  assert.equal(state.area.draft.intent, '未发送的设计');
  assert.equal(state.area.draft.preference, 'python');
  assert.equal('approvalMode' in state.area.draft, false);
});

test('a non-blocking question leaves the task running; a blocking one waits; a finished run is completed', () => {
  assert.equal(runState(run('running', [action(false)])), 'running');
  assert.equal(runState(run('running', [action()])), 'waiting');
  assert.equal(runState(run('terminal', [action(false)])), 'completed');
  assert.equal(answerContinues(run('running'), action(false)), false);
  assert.equal(answerContinues(run('terminal'), action(false)), true);
  assert.equal(answerContinues(run('terminal'), action()), false);
});

test('D17 continuation intent names the question and the chosen answer', () => {
  assert.equal(deferredAnswerIntent([choice], [{ questionId: 'spacing', kind: 'choice', optionId: 's200' }]), '设计问题「百叶间距？」的答案：200 mm；按此调整前序结果');
  assert.equal(deferredAnswerIntent([{ questionId: 'n', kind: 'text', prompt: '材质？', required: false }], [{ questionId: 'n', kind: 'text', text: '铝' }]), '设计问题「材质？」的答案：铝；按此调整前序结果');
});

test('the card labels the assumed option while running and offers 按此答案继续 after the run ended', t => {
  const { controller } = harness(t, { intent: '', references: [] });
  controller.state.runs = [run('running', [action(false)])];
  const running = renderToStaticMarkup(h(TaskActionView, { controller, runId: 'r1', action: action(false) }));
  assert.match(running, /任务仍在执行，已按暂定答案继续/); assert.match(running, /150 mm（已暂定）/); assert.match(running, /已暂定：150 mm/);
  assert.doesNotMatch(running, /按此答案继续/);
  controller.state.runs = [run('terminal', [action(false)])];
  const ended = renderToStaticMarkup(h(TaskActionView, { controller, runId: 'r1', action: action(false) }));
  assert.match(ended, /按此答案继续/); assert.match(ended, /任务已结束/);
  const blocking = renderToStaticMarkup(h(TaskActionView, { controller, runId: 'r1', action: action() }));
  assert.doesNotMatch(blocking, /已暂定|按此答案继续/);
});

test('按此答案继续 starts a continuation of that task card with the answer as its intent', async t => {
  const { controller, submitted, state } = harness(t, { intent: '', references: [] }, [{ placementId: 'card-r1', resourceRef: { kind: 'task', resourceId: 'r1' }, position: { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false }]);
  controller.state.runs = [run('terminal', [action(false)])];
  await controller.continueWithAnswer('r1', action(false), [{ questionId: 'spacing', kind: 'choice', optionId: 's200' }]);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0]!.intent.previousRunId, 'r1');
  assert.equal(submitted[0]!.intent.intent, '设计问题「百叶间距？」的答案：200 mm；按此调整前序结果');
  assert.deepEqual(submitted[0]!.conversationId, 'c1');
  assert.ok(state.area.revision >= 1);
  await assert.rejects(controller.continueWithAnswer('missing', action(false), [{ questionId: 'spacing', kind: 'choice', optionId: 's200' }]), /不在画布上/);
});
