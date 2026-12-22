// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect, type Page } from '@playwright/test';
import { routeRegistry, type Conversation, type ProductEvent, type Run } from '@aimo/contracts/web';
import { openTaskLog, deviceButton, emptyPanePoint } from './workflow-helpers.js';

const at = '2026-10-07T12:00:00.000Z';
const hash = 'sha256:' + 'a'.repeat(64);

async function mockWorkbench(page: Page, runtime: Conversation['runtime'], extensions = ['aimo-core'], frozen = false) {
  const run: Run = { runId: 'run.mock', conversationId: 'conversation.mock', phase: 'running', outcome: null, acceptedAt: at, revision: 1, eventCursor: 2, frozenInput: { clientRequestId: 'request.mock', intent: 'Host progress', boardId: 'board.mock', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, frozenInputRefs: [], executionSummaries: [], artifactRefs: [], cancelSummary: { requested: false, modelStopped: false, executions: [] }, skillBundleHash: hash };
  const conversation: Conversation = { conversationId: 'conversation.mock', projectId: 'project.mock', title: 'Mock design', createdAt: at, updatedAt: at, messages: [], currentRun: run, eventCursor: 2, runtime, frozen, extensions };
  const snapshot = { snapshotId: 'snapshot.mock', contentHash: hash, changes: { added: [], removed: [], replaced: [] } };
  const frames: ProductEvent[] = [
    { schemaVersion: 'aimo/events/v1', eventId: 'snapshot.event', conversationId: conversation.conversationId, sequence: 1, type: 'snapshot.refreshed', occurredAt: at, payload: snapshot },
    { schemaVersion: 'aimo/events/v1', eventId: 'progress.event', conversationId: conversation.conversationId, executionId: 'execution.mock', sequence: 2, type: 'execution.progress', occurredAt: at, payload: { executionId: 'execution.mock', stage: 'running', elapsedMs: 42000, lastObservedAt: at, uiThread: 'busy' } },
  ];
  const mutations: Array<{ operation: string; body: unknown }> = [];
  let refreshFails = true;
  const workflow = { workflowId: 'workflow.mock', projectId: 'project.mock', title: 'Stored workflow', draftRevision: 0, publishedVersions: [], createdAt: at, updatedAt: at };
  const area = { areaId: 'area.mock', projectId: 'project.mock', boardId: 'board.mock', revision: 0, boardRevision: 0, title: 'Mock area', workflowRefs: [], discussionRefs: [conversation.conversationId], runRefs: [run.runId], adoptedRefs: [], placements: [{ placementId: 'task.mock', resourceRef: { kind: 'task', resourceId: run.runId }, position: { x: 500, y: 80 }, width: 340, height: 180, collapsed: false, locked: false }, { placementId: 'placement.mock', resourceRef: { kind: 'workflow', resourceId: workflow.workflowId }, position: { x: 100, y: 100 }, width: 340, height: 180, collapsed: false, locked: false }], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: at, updatedAt: at };
  const project = { projectId: 'project.mock', name: 'Mock project', defaultBoardId: 'board.mock', createdAt: at, updatedAt: at };
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url());
    const operation = routeRegistry.find(candidate => candidate.method === request.method() && new RegExp('^' + candidate.path.replace(/\{[^}]+\}/g, '[^/]+') + '$').test(url.pathname))?.operationId;
    if (request.method() !== 'GET') mutations.push({ operation: operation ?? url.pathname, body: request.postDataJSON() });
    if (operation === 'conversationEvents') {
      const after = Number(url.searchParams.get('after') ?? 0);
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: frames.filter(frame => frame.sequence > after).map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') || ': connected\n\n' }); return;
    }
    if (operation === 'refreshConversationSnapshot') {
      if (refreshFails) { await route.fulfill({ status: 503, json: { error: { code: 'host_unavailable', category: 'execution', message: 'Refresh failed; previous snapshot retained', retryPolicy: 'reconcile_first', traceId: 'mock.refresh' } } }); return; }
      const result = { ...snapshot, snapshotId: 'snapshot.new' };
      frames.push({ schemaVersion: 'aimo/events/v1', eventId: 'snapshot.new.event', conversationId: conversation.conversationId, sequence: frames.length + 1, type: 'snapshot.refreshed', occurredAt: '2026-10-07T12:01:00.000Z', payload: result });
      await route.fulfill({ json: result }); return;
    }
    const values: Record<string, unknown> = {
      getSession: { principal: { principalId: 'designer.mock', accountName: 'designer', displayName: 'Designer', projectIds: ['project.mock'], permissions: ['project.read', 'project.write'] }, csrfToken: 'mock-csrf-token', expiresAt: '2099-01-01T00:00:00.000Z' },
      listProjects: { projects: [project] }, getProject: project,
      getBoard: { boardId: 'board.mock', projectId: 'project.mock', name: 'Board', revision: 0, cards: [], annotations: [], updatedAt: at },
      listCanvasTaskAreas: { areas: [area] }, listArtifacts: { artifacts: [] }, getDesignResourceGraph: { resources: [], relations: [] },
      listDesignWorkflows: { workflows: [workflow] }, getDesignWorkflow: { workflow, draft: { workflowId: workflow.workflowId, projectId: 'project.mock', title: workflow.title, nodes: [], relations: [], publicPorts: [], revision: 0, updatedAt: at } },
      getConversation: conversation, getRun: run, getWorkingSet: { conversationId: conversation.conversationId, revision: 0, routingMode: 'auto', entries: [], updatedAt: at },
      getConversationWorkerTasks: { tasks: [{ id: 41, kind: 'aimo.worker', runId: run.runId, purpose: 'Geometry package', abortRequested: false, state: { status: 'running', phase: 'wait' } }], results: {} },
      getWorkerModels: { enabled: true, models: [{ provider: 'faux', id: 'worker' }], defaultModel: 'faux/worker' },
      listDevices: { devices: [] }, cancelExecution: { executionId: 'execution.mock', cancelState: 'requested' },
    };
    if (operation && operation in values) { await route.fulfill({ status: operation === 'cancelExecution' ? 202 : 200, json: values[operation] }); return; }
    await route.fulfill({ status: 404, json: { error: { code: 'mock_unavailable', category: 'capability', message: 'Mock endpoint unavailable', retryPolicy: 'never', traceId: 'mock.unavailable' } } });
  });
  await page.goto('/#project=project.mock&board=board.mock');
  await expect(page.locator('.design-project-name')).toHaveText('Mock project');
  await expect(page.locator('.stitch-transition-overlay')).toHaveCount(0);
  return { mutations, allowRefresh: () => { refreshFails = false; }, select: (selected: string[], freeze = false) => {
    conversation.extensions = selected; conversation.frozen = freeze;
    frames.push({ schemaVersion: 'aimo/events/v1', eventId: 'runtime.event.' + frames.length, conversationId: conversation.conversationId, sequence: frames.length + 1, type: 'conversation.runtime', occurredAt: at, payload: { conversationId: conversation.conversationId, runtime: 'durable-1', frozen: freeze, extensions: selected } });
  } };
}

test('P19 Durable screens follow selection, including stored cards and removal while an editor is open', async ({ page }) => {
  const mock = await mockWorkbench(page, 'durable-1');
  await deviceButton(page).click();
  await expect(page.getByRole('dialog', { name: '我的设备' }).getByRole('button', { name: '刷新宿主', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.design-resource-card').filter({ hasText: 'Stored workflow' })).toHaveCount(0);
  const task = page.locator('.design-resource-card.kind-task').filter({ hasText: 'Host progress' });
  await openTaskLog(task);
  const workers = task.getByTestId('durable-worker-tasks');
  await expect(workers).toHaveCount(0);
  const point = await emptyPanePoint(page); expect(point).toBeTruthy(); await page.mouse.click(point!.x, point!.y, { button: 'right' });
  await expect(page.getByRole('menuitem', { name: '新建工作流…' })).toHaveCount(0); await page.keyboard.press('Escape');
  mock.select(['aimo-core', 'design-workflows', 'workers']);
  const card = page.locator('.design-resource-card').filter({ hasText: 'Stored workflow' });
  await expect(card).toBeVisible(); await expect(workers).toContainText('Geometry package');
  await card.locator('header').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: '冻结并运行…' })).toBeVisible(); await page.keyboard.press('Escape');
  await card.locator('header').dblclick(); await expect(page.getByLabel('编辑流程', { exact: true })).toBeVisible();
  mock.select(['aimo-core']);
  await expect(page.getByLabel('编辑流程', { exact: true })).toHaveCount(0);
  await expect(card).toHaveCount(0); await expect(workers).toHaveCount(0);
  expect(mock.mutations).toEqual([]);
});

test('refresh failure preserves snapshot time, success updates it, and execution cancel keeps progress', async ({ page }) => {
  const mock = await mockWorkbench(page, 'durable-1');
  await deviceButton(page).click();
  const controls = page.getByRole('dialog', { name: '我的设备' });
  await expect(controls).toContainText(at);
  const progress = page.locator('.task-execution-controls');
  await expect(progress).toContainText('42 s');
  await expect(page.getByRole('region', { name: '设计对话' })).not.toContainText(/刷新宿主|宿主快照更新时间|42 s/);
  await controls.getByRole('button', { name: '刷新宿主', exact: true }).click(); await expect(controls.getByRole('alert')).toContainText('Refresh failed'); await expect(controls).toContainText(at);
  mock.allowRefresh(); await controls.getByRole('button', { name: '刷新宿主', exact: true }).click();
  await expect(controls).toContainText('2026-10-07T12:01:00.000Z'); await expect(controls.getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await progress.getByRole('button', { name: '取消执行', exact: true }).click();
  await expect(progress.getByRole('button', { name: '已请求取消', exact: true })).toBeDisabled(); await expect(progress).toContainText('42 s');
  await expect(page.locator('.design-resource-card.kind-task .task-status-chip')).toContainText('进行中');
  expect(mock.mutations.map(value => value.operation)).toEqual(['refreshConversationSnapshot', 'refreshConversationSnapshot', 'cancelExecution']);
  expect(mock.mutations.at(-1)?.body).toEqual({ clientRequestId: expect.any(String) });
});

test('frozen conversations disable mutation controls and shortcuts while retaining their canvas', async ({ page }) => {
  const mock = await mockWorkbench(page, 'durable-1', ['aimo-core', 'design-workflows'], true);
  await expect(page.getByRole('status').filter({ hasText: '只读会话' })).toBeVisible();
  await expect(page.getByLabel('设计意图', { exact: true })).toBeDisabled();
  // FrozenWorkspace disables this entry; snapshot refresh is covered in mutable conversations.
  await expect(deviceButton(page)).toBeDisabled();
  await expect(page.getByRole('button', { name: '取消执行', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: /^(说|插话)$/ })).toBeDisabled();
  await expect(page.getByLabel('浏览任务区', { exact: true })).toBeEnabled();
  const card = page.locator('.design-resource-card').filter({ hasText: 'Stored workflow' }); await expect(card).toBeVisible();
  await card.click(); await page.keyboard.press('Delete'); await page.keyboard.press('Control+d');
  await expect(card).toBeVisible(); expect(mock.mutations).toEqual([]);
});
