// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h, cloneElement, Children, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuthSession, CanvasTaskArea, CanvasVisualAction, DesignResource, Run, TaskAction } from '@aimo/contracts/web';
import { runState, runStatus } from '../src/design-canvas/run-status.js';
import { WorkflowRunCardLine } from '../src/design-canvas/workflow-run-panel.js';
import { TaskCardLog, TaskCardBody, TaskCardStatus, continueFailedTask } from '../src/design-canvas/task-card.js';
import { TaskActionView, shouldSubmitInlineAnswer } from '../src/design-canvas/task-actions.js';
import { DialogueDock } from '../src/design-canvas/dialogue-dock.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { TooltipProvider } from '../src/ui/tooltip.js';
import { DocumentBadge, DocumentVersionList, documentStatuses, documentTypeIcons } from '../src/design-canvas/document-status.js';
import { actionErrorCopy, errorCopy } from '../src/design-canvas/error-copy.js';
import { symbols } from '../src/ui/material-symbols.js';
import { ApiClient, ApiFailure } from '../src/api.js';
import { executionModeOf, withExecutionMode } from '../src/design-canvas/approval-mode.js';

const question = { questionId: 'q', kind: 'text' as const, prompt: '需要多高？', required: true };
const action: TaskAction = { actionId: 'a', runId: 'r', revision: 0, kind: 'input', status: 'open', title: '设计问题', reason: question.prompt, questions: [question], targets: [], artifactRefs: [] };
const run = (extra: Partial<Run> = {}): Run => ({ runId: 'r', conversationId: 'c', phase: 'terminal', outcome: 'failed', acceptedAt: '2026-10-01T00:00:00Z', revision: 1, eventCursor: 1, frozenInput: { intent: '建模' }, executionSummaries: [], artifactRefs: [], frozenInputRefs: [], cancelSummary: { requested: false, modelStopped: true, executions: [] }, ...extra } as Run);
const area = { areaId: 'area', draft: { intent: '', references: [], preference: 'python', approvalMode: 'yolo' }, placements: [], discussionRefs: ['c'], runRefs: ['r'] } as unknown as CanvasTaskArea;
function controller(mode: 'ask' | 'yolo' = 'ask') {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  const value = new DesignCanvasController(api, 'p', 'b');
  // S2 owns these methods; this isolated stream supplies its promised interface in the fixture.
  Object.assign(value, { projectApprovalMode: () => mode, setProjectApprovalMode: async (next: 'ask' | 'yolo') => { mode = next; } });
  value.state.areas = [area];
  return value;
}

function cardHtml(props: Parameters<typeof TaskCardBody>[0]) {
  const element = TaskCardBody(props);
  return renderToStaticMarkup(cloneElement(element, {}, ...Children.toArray(element.props.children).filter(child => !isValidElement(child) || child.type !== WorkflowRunCardLine)));
}

test('E3 the project setting overrides stale draft approval and draft edits never write approvalMode', () => {
  assert.equal(executionModeOf(area.draft, 'ask'), 'python');
  assert.equal(executionModeOf({ preference: 'python' }, 'yolo'), 'yolo');
  assert.equal('approvalMode' in withExecutionMode(area.draft, 'yolo'), false);
  const ask = renderToStaticMarkup(h(TooltipProvider, {}, h(DialogueDock, { controller: controller(), area })));
  assert.doesNotMatch(ask, /执行方式：/);
  assert.doesNotMatch(ask, /YOLO 已对整个项目开启/);
  const yolo = renderToStaticMarkup(h(TooltipProvider, {}, h(DialogueDock, { controller: controller('yolo'), area })));
  assert.doesNotMatch(yolo, /执行方式：/);
  assert.doesNotMatch(yolo, /YOLO 已对整个项目开启/);
});

test('E20 blocked terminal outcome takes priority over historical open actions and uses amber reason style', () => {
  const labels = { host: '宿主未就绪：Rhino/Grasshopper 未连接或文档未打开', capability: '缺少所需操作或插件', quota: '模型额度已用尽', auth: '模型登录已失效，需要重新登录' } as const;
  for (const [blockedBy, label] of Object.entries(labels)) {
    const value = run({ outcome: 'blocked', taskActions: [action], blockers: [{ blockedBy, code: 'blocked', message: 'detail', next: 'retry' }] as Run['blockers'], error: { code: 'blocked', message: 'detail' } as Run['error'] });
    assert.equal(runState(value), 'blocked'); assert.equal(runStatus(value).label, '待核验');
    const html = cardHtml({ controller: controller(), run: value, devices: [], decisions: [] });
    assert.match(html, /is-blocked/); assert.ok(html.includes(label)); assert.match(html, /继续/); assert.doesNotMatch(html, /task-card-error/);
  }
});

test('E18 both surfaces show the open question and wait duration; the compact card offers inline text submission', t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-10-04T00:02:05Z'));
  const value = run({ phase: 'waiting_input', outcome: null, taskActions: [action], inputRequest: { inputRequestId: 'i', runId: 'r', inputRevision: 0, createdAt: '2026-10-04T00:00:00Z', status: 'open', questions: [question] } });
  const c = controller(); c.state.runs = [value];
  const card = cardHtml({ controller: c, run: value, devices: [], decisions: [{ run: value, action }] });
  assert.match(card, /需要多高？/); assert.match(card, /等待你/); assert.doesNotMatch(card, /已等待/);
  const dock = renderToStaticMarkup(h(TooltipProvider, {}, h(DialogueDock, { controller: c, area, activeRun: value })));
  assert.doesNotMatch(dock, /已等待|需要多高/);
  const log = renderToStaticMarkup(h(TaskCardLog, { controller: c, run: value, devices: [], decisions: [] }));
  assert.match(log, /已等待 02:05/);
  const html = renderToStaticMarkup(h(TaskActionView, { controller: c, runId: 'r', action, compact: true }));
  assert.match(html, /<textarea/); assert.match(html, /提交回答/); assert.match(html, /在输入框回答/);
});

test('E19 incomplete plans and visual reviews show exactly one specific next action', () => {
  for (const [code, label] of [['plan_incomplete', '继续'], ['visual_review_required', '去修正']]) {
    const html = cardHtml({ controller: controller(), run: run({ error: { code, message: '未完成原因' } as Run['error'] }), devices: [], decisions: [] });
    assert.ok(html.includes(label!)); assert.match(html, /未完成原因/);
    assert.equal(html.split(label!).length - 1, 1);
  }
});

test('E19 continuation carries the exact next-step request and references the failed task', async () => {
  const { continueFailedTask } = await import('../src/design-canvas/task-card.js');
  const cases: Array<[Run, string]> = [
    [run({ error: { code: 'plan_incomplete', message: '未完成' } as Run['error'], taskPlan: { steps: [{ kind: 'action', title: '屋顶', status: 'pending' }, { kind: 'action', title: '立面', status: 'completed' }, { kind: 'group', title: '分组', status: 'pending' }] } as Run['taskPlan'] }), '继续完成未完成的步骤：屋顶；保留已有结果。'],
    [run({ error: { code: 'visual_review_required', message: '未核验' } as Run['error'] }), '按视觉核验意见修正：高度不足；修正后重新核验。'],
    [run({ error: { code: 'model_response_incomplete', message: '中断' } as Run['error'] }), '继续完成未完成部分；保留已有结果和已确认的决定。'],
    [run({ outcome: 'blocked', blockers: [{ blockedBy: 'quota', code: 'quota', message: 'quota', next: 'retry' }] }), '模型额度已用尽已解除，继续完成未完成部分。'],
  ];
  for (const [value, expected] of cases) {
    const c = controller();
    c.state.areas = [{ ...area, placements: [{ placementId: 'card-r', resourceRef: { kind: 'task', resourceId: 'r' } }] as CanvasTaskArea['placements'] }];
    c.state.runs = [value]; c.selectArea('area');
    const calls: unknown[] = [];
    c.referenceTask = async (placementId, areaId) => { calls.push([placementId, areaId]); c.active!.draft = { ...c.active!.draft, taskInput: { runId: 'r', placementId } }; };
    c.submit = async intent => { calls.push(intent); };
    c.api.request = async <T>() => ({ messages: [{ runId: 'r', visualObligation: { obligationId: 'v', state: 'revise', reviews: [{ differences: ['高度不足'] }] } }] }) as T;
    await continueFailedTask(c, value);
    assert.deepEqual(calls, [['card-r', 'area'], expected]);
  }
});

test('E19 the real controller submits previousRunId with the prefilled request', async t => {
  const { continueFailedTask } = await import('../src/design-canvas/task-card.js');
  const storage = new Map<string, string>();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  const c = controller();
  let current = { ...area, boardId: 'b', projectId: 'p', revision: 0, adoptedRefs: [], placements: [{ placementId: 'card-r', resourceRef: { kind: 'task', resourceId: 'r' } }], draft: { intent: 'unsent', references: [] } } as unknown as CanvasTaskArea;
  const value = run({ outcome: 'blocked', blockers: [{ blockedBy: 'auth', code: 'auth', message: 'expired', next: 'login' }] });
  const submitted: CanvasVisualAction[] = [];
  c.state.areas = [current]; c.state.runs = [value]; c.selectArea('area');
  c.api.request = async <T>(operation: string, options?: { body?: unknown }) => {
    if (operation === 'updateCanvasTaskArea') { current = { ...current, ...(options!.body as Partial<CanvasTaskArea>), revision: current.revision + 1 }; return current as T; }
    if (operation === 'getBoard') return { boardId: 'b', projectId: 'p', revision: 0, cards: [], annotations: [], relations: [] } as T;
    if (operation === 'getWorkingSet') return { conversationId: 'c', revision: 0, entries: [] } as T;
    if (operation === 'submitCanvasVisualAction') { submitted.push(options!.body as CanvasVisualAction); return { area: current, receipt: { runId: 'next', conversationId: 'c', phase: 'accepted', outcome: null } } as T; }
    if (operation === 'listCanvasTaskAreas') return { areas: [current] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    if (operation === 'listRuns') return { runs: [value] } as T;
    throw Error(operation);
  };
  await continueFailedTask(c, value);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0]!.intent.previousRunId, 'r');
  assert.equal(submitted[0]!.conversationId, 'c');
  assert.equal(submitted[0]!.intent.intent, '模型登录已失效，需要重新登录已解除，继续完成未完成部分。');
});

test('E3 selector writes the project before its routing preference and retains the draft on setting conflict', async () => {
  const { setExecutionMode } = await import('../src/design-canvas/approval-mode.js');
  const c = controller(); const calls: string[] = [];
  let draft = structuredClone(area.draft);
  Object.assign(c, { setProjectApprovalMode: async (mode: string) => { calls.push(mode); } });
  c.edit = async (_id, change) => { calls.push('edit'); draft = change({ ...area, draft }).draft; };
  await setExecutionMode(c, 'area', 'yolo');
  assert.deepEqual(calls, ['yolo', 'edit']); assert.equal(draft.preference, 'auto'); assert.equal('approvalMode' in draft, false);
  Object.assign(c, { setProjectApprovalMode: async () => { throw Error('conflict'); } });
  await assert.rejects(setExecutionMode(c, 'area', 'python'), /conflict/);
  assert.equal(draft.preference, 'auto'); assert.deepEqual(calls, ['yolo', 'edit']);
});

test('seeded waiting and approval properties: stale drafts never win; elapsed time is bounded and uses total minutes', async () => {
  const { formatWaiting, WaitingQuestion } = await import('../src/design-canvas/task-actions.js');
  const { failureNextStep } = await import('../src/design-canvas/task-card.js');
  let seed = 20261004; const next = () => (seed = seed * 16807 % 2147483647);
  const preferences = ['auto', 'operation', 'python', 'csharp'] as const;
  for (let i = 0; i < 256; i++) {
    const preference = preferences[next() % preferences.length]!;
    const mode = next() % 2 ? 'yolo' : 'ask';
    const draft = { preference, approvalMode: next() % 2 ? 'yolo' as const : 'ask' as const };
    assert.equal(executionModeOf(draft, mode), mode === 'yolo' ? 'yolo' : preference);
    assert.equal('approvalMode' in withExecutionMode(draft, preference), false);
    const seconds = next() % 20000 - 500;
    const now = Date.parse('2026-10-04T00:00:00Z') + seconds * 1000 + 500;
    const elapsed = Math.max(0, seconds);
    assert.equal(formatWaiting('2026-10-04T00:00:00Z', now), `已等待 ${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`);
    const outcome = (['blocked', 'failed', 'succeeded', 'cancelled'] as const)[next() % 4]!;
    const value = run({ outcome, taskActions: [action], inputRequest: { inputRequestId: 'i', runId: 'r', inputRevision: 0, createdAt: '2026-10-04T00:00:00Z', status: 'open', questions: [question] } });
    assert.notEqual(runState(value), 'waiting');
    assert.equal(renderToStaticMarkup(h(WaitingQuestion, { run: value })), '');
    assert.equal(!!failureNextStep(value), outcome === 'blocked' || outcome === 'failed');
  }
});

test('E19 switching areas during reference save refuses to send the continuation', async () => {
  const { continueFailedTask } = await import('../src/design-canvas/task-card.js');
  const c = controller();
  c.state.areas = [{ ...area, placements: [{ placementId: 'card-r', resourceRef: { kind: 'task', resourceId: 'r' } }] as CanvasTaskArea['placements'] }, { ...area, areaId: 'other' }];
  c.selectArea('area'); let sent = false;
  c.referenceTask = async () => { c.selectArea('other'); };
  c.submit = async () => { sent = true; };
  await assert.rejects(continueFailedTask(c, run({ outcome: 'blocked' })), /本轮引用已改变/);
  assert.equal(sent, false);
});


test('E19 terminal completion_unverified exposes the specific next action from the public refusal', () => {
  for (const [code, label] of [['plan_incomplete', '继续'], ['visual_review_required', '去修正'], ['blocker_unverified', '继续'], ['host_delivery_required', '继续']]) {
    const html = cardHtml({ controller: controller(), run: run({ completionRefusalCode: code, error: { code: 'completion_unverified', message: 'Completion refused' } as Run['error'] }), devices: [], decisions: [] });
    assert.ok(html.includes(label!));
  }
});

test('E24 an interrupted model response can be continued; a continued task points at its successor', () => {
  const failed = run({ error: { code: 'model_response_incomplete', message: '模型响应中断' } as Run['error'] });
  assert.ok(cardHtml({ controller: controller(), run: failed, devices: [], decisions: [] }).includes('继续'));
  const fork = controller(); fork.state.runs = [failed, run({ runId: 'fork', frozenInput: { intent: '换个方案', previousRunId: 'r' } as Run['frozenInput'], lineage: { sourceRunId: 'r', sourceConversationId: 'c', mode: 'fork', boundaryEntryId: 'b' } } as Partial<Run>)];
  assert.ok(cardHtml({ controller: fork, run: failed, devices: [], decisions: [] }).includes('继续'));
  const c = controller(); c.state.runs = [failed, run({ runId: 'next', continuationOfRunId: 'r', frozenInput: { intent: '继续', previousRunId: 'r' } as Run['frozenInput'] })];
  const html = cardHtml({ controller: c, run: failed, devices: [], decisions: [] });
  assert.ok(html.includes('已在后续任务中继续')); assert.doesNotMatch(html, /<button[^>]*>继续<\/button>/);
});

test('E18 inline Ctrl/Cmd+Enter submits only outside IME composition', () => {
  for (const ctrlKey of [false, true]) for (const metaKey of [false, true]) for (const isComposing of [false, true]) {
    assert.equal(shouldSubmitInlineAnswer({ key: 'Enter', ctrlKey, metaKey, nativeEvent: { isComposing } }), (ctrlKey || metaKey) && !isComposing);
    assert.equal(shouldSubmitInlineAnswer({ key: 'a', ctrlKey, metaKey, nativeEvent: { isComposing } }), false);
  }
  const source = readFileSync(new URL('../src/design-canvas/task-actions.ts', import.meta.url), 'utf8');
  assert.match(source, /onKeyDown: event => \{ if \(shouldSubmitInlineAnswer\(event\)\)/);
});

test('E3 panel uses shared modes and project hint, dock subscribes to project changes', () => {
  const panel = readFileSync(new URL('../src/design-canvas/root.ts', import.meta.url), 'utf8').split('function TaskPanel(')[1]!.split('function ExportDrawer(')[0]!;
  assert.match(panel, /executionModes.map/); assert.match(panel, /executionModeLabels\[mode\]/);
  assert.match(panel, /projectApprovalMode\(\) === 'yolo'.*rootText\.yoloIsEnabledForTheEntireProject/);
  const copy = readFileSync(new URL('../src/design-canvas/root.text.ts', import.meta.url), 'utf8');
  assert.match(copy, /yoloIsEnabledForTheEntireProject: 'YOLO 已对整个项目开启'/);
  const dock = readFileSync(new URL('../src/design-canvas/dialogue-dock.ts', import.meta.url), 'utf8');
  assert.match(dock, /useSyncExternalStore\(controller.subscribe, controller.snapshot/);
  const html = renderToStaticMarkup(h(TooltipProvider, {}, h(DialogueDock, { controller: controller('yolo'), area })));
  assert.doesNotMatch(html, /YOLO 已对整个项目开启/);
});

test('document status errors map each code to one localized line and action; unknown errors keep their message', async () => {
  const { pick } = await import('../src/i18n.js');
  const expected = {
    target_not_observed: [['原文档已关闭或重开', 'The original document was closed or reopened'], ['刷新', 'Refresh']],
    target_recovery_pending: [['等待你选择要继续的文档', 'Waiting for you to choose a document'], ['换文档', 'Other document']],
    blocker_unverified: [['任务受阻，原因未能核实', 'The task is blocked; the reason could not be verified'], ['继续', 'Continue']],
    completion_unverified: [['任务未完成核验', 'The task did not pass completion checks'], ['继续', 'Continue']],
    model_response_incomplete: [['模型响应中断，已有结果已保留', 'The model response was interrupted; results so far are kept'], ['继续', 'Continue']],
    device_offline: [['设备离线，连接后继续', 'The device is offline; continue once it reconnects'], ['刷新', 'Refresh']],
  } as const;
  for (const [code, [[zh, en], [actionZh, actionEn]]] of Object.entries(expected)) {
    const copy = errorCopy(code, 'Server error in English');
    assert.deepEqual(copy, { line: pick({ zh, en }), action: pick({ zh: actionZh, en: actionEn }) });
    assert.deepEqual(actionErrorCopy(new ApiFailure(409, { code, message: 'Server error' } as ConstructorParameters<typeof ApiFailure>[1])), copy);
  }
  assert.equal(errorCopy('future_code', 'A new error').line, pick({ zh: '（系统提示）A new error', en: 'A new error' }));
  assert.equal(errorCopy(undefined, '已有中文 error').line, '已有中文 error');
  assert.equal(errorCopy('toString', 'Server error').line, pick({ zh: '（系统提示）Server error', en: 'Server error' }));
});


test('DocumentBadge renders a type icon, state icon and label for every document state', () => {
  for (const kind of ['Rhino', 'Grasshopper'] as const) for (const state of Object.keys(documentStatuses) as Array<keyof typeof documentStatuses>) {
    const resource = { title: '设计文档', location: { deviceId: 'd', path: '/models/设计文档.3dm' }, liveDocument: { deviceId: 'd', hostInstanceId: 'h', documentId: 'doc', targetKind: kind }, documentStatus: { state } } as DesignResource;
    const html = renderToStaticMarkup(h(DocumentBadge, { resource }));
    assert.ok(html.includes(symbols[documentTypeIcons[kind]]));
    assert.ok(html.includes(symbols[documentStatuses[state].icon]));
    assert.ok(html.includes(documentStatuses[state].label));
    assert.match(html, /title="\/models\/设计文档.3dm"/);
    assert.match(html, /document-badge-name/);
  }
});

test('task cards show only their bound document when its server status is available', () => {
  const c = controller();
  const liveDocument = { deviceId: 'd', hostInstanceId: 'h', documentId: 'doc', targetKind: 'Rhino' as const };
  const resource = { resourceId: 'file', title: '绑定文档', liveDocument, documentStatus: { state: 'modified' as const } } as DesignResource;
  const value = run({ selectedTarget: { kind: 'host_selector', scope: 'RhinoDocument', ...liveDocument } });
  c.state.resources = [resource];
  assert.match(renderToStaticMarkup(h(TaskCardLog, { controller: c, run: value, devices: [], decisions: [] })), /绑定文档.*有未保存修改/);
  for (const change of [{ deviceId: 'other' }, { hostInstanceId: 'other' }, { documentId: 'other' }, { targetKind: 'Grasshopper' as const }]) {
    c.state.resources = [{ ...resource, liveDocument: { ...liveDocument, ...change } }];
    assert.doesNotMatch(renderToStaticMarkup(h(TaskCardLog, { controller: c, run: value, devices: [], decisions: [] })), /document-badge/);
  }
  c.state.resources = [{ ...resource, documentStatus: undefined }];
  assert.doesNotMatch(renderToStaticMarkup(h(TaskCardLog, { controller: c, run: value, devices: [], decisions: [] })), /document-badge/);
});

test('a refused continuation replaces the live status and puts the original error in 历史', async () => {
  const value = run({ error: { code: 'completion_unverified', message: '完成核验未通过' } as Run['error'] });
  const c = controller();
  c.state.areas = [{ ...area, placements: [{ placementId: 'card-r', resourceRef: { kind: 'task', resourceId: 'r' } }] as CanvasTaskArea['placements'] }];
  c.selectArea('area');
  c.referenceTask = async placementId => { c.active!.draft = { ...c.active!.draft, taskInput: { runId: 'r', placementId } }; };
  c.submit = async () => { throw new ApiFailure(409, { code: 'target_not_observed', message: 'Target not observed' } as ConstructorParameters<typeof ApiFailure>[1]); };
  let actionError: ReturnType<typeof actionErrorCopy> | undefined;
  await continueFailedTask(c, value).catch(error => { actionError = actionErrorCopy(error); });
  assert.equal(actionError?.line, errorCopy('target_not_observed', '').line);
  const html = renderToStaticMarkup(h(TaskCardStatus, { run: value, actionError }));
  assert.equal((html.match(/role="(?:status|alert)"/g) ?? []).length, 1);
  assert.ok(html.includes(`task-card-reason">${actionError!.line}</span></p>`)); assert.match(html, /role="alert"/);
  const [current, history] = html.split('<details');
  assert.doesNotMatch(current!, /完成核验未通过/);
  assert.match(history!, /<summary>历史<\/summary>.*完成核验未通过/);
  assert.doesNotMatch(history!, /role="alert"|task-card-error/);
  // The refusal's remedy replaces 继续, so the same refused request is not resent.
  assert.ok(current!.includes(`>${actionError!.action}</button>`)); assert.doesNotMatch(current!, /<button[^>]*>继续<\/button>/);
});

test('document history lists metadata versions with their source, folded count and task link', () => {
  const page = { resourceId: 'r', omitted: 3, versions: [
    { seq: 5, observedAt: '2026-10-05T08:00:00.000Z', size: 2_621_440, mtime: '2026-10-05T07:58:00.000Z', source: 'aimo', runId: 'run-1', executionId: 'e' },
    { seq: 4, observedAt: '2026-10-04T08:00:00.000Z', size: 2048, mtime: '2026-10-04T07:58:00.000Z', source: 'external', first: true },
  ] } as const;
  const html = renderToStaticMarkup(h(DocumentVersionList, { page: page as unknown as Parameters<typeof DocumentVersionList>[0]['page'], onReveal: () => {}, onMore: () => {} }));
  assert.match(html, /2\.5 MB · AiMo/); assert.match(html, /2 KB · 关闭期间变化（首次记录）/);
  assert.equal((html.match(/>任务<\/button>/g) ?? []).length, 1, 'only AiMo versions link to a task');
  assert.match(html, /更早的 3 条已合并/); assert.doesNotMatch(html, /sha256|更多/);
  assert.match(renderToStaticMarkup(h(DocumentVersionList, { page: { ...page, nextCursor: '4' } as never, onReveal: () => {}, onMore: () => {} })), /更多/);
});

test('a compact choice card shows why the decision is needed as well as its action', () => {
  const choice: TaskAction = { ...action, title: '补充任务信息', reason: '原执行结果待核查；不会重新派发',
    questions: [{ questionId: 'reconcile', kind: 'choice', prompt: '原执行结果待核查；不会重新派发', required: true, options: [{ optionId: 'option-1', label: '核查原执行' }] }] };
  const html = renderToStaticMarkup(h(TaskActionView, { controller: controller(), runId: 'r', action: choice, compact: true }));
  assert.match(html, /<p>原执行结果待核查；不会重新派发<\/p>/);
  assert.match(html, /核查原执行/);
});
