// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect, type Page, type Route } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { CanvasTaskArea, ConversationWorkingSet, DesignBindingSnapshot, DesignWorkflowRun, DesignWorkflowRunSubmit, DesignWorkflowSnapshot } from '@aimo/contracts';
import { assertContract } from '@aimo/contracts';
import { openAttentionFolds, openTaskLog, authenticatedMutation, canvasMenu, cardMenu, currentProjectId, submitIntent } from './workflow-helpers.js';
import { workspace } from './canvas-helpers.js';

/*
 * "Freeze and run" from the canvas. Freezing, subworkflow versions, the board, the task area and the run are real
 * service state. The browser test server has no paired Windows host, so a document binding cannot be frozen and a
 * workflow run cannot be admitted for real: the working-set read (one authorized Rhino document), the binding
 * freeze and the run admission are answered by contract-validated doubles, and the admission double returns a real
 * run of this area's discussion so the task card, run refresh and workflow-run store are the product's own.
 */
const card = (page: Page, title: string) => page.locator('.design-resource-card').filter({ hasText: title });
const panel = (page: Page) => page.getByRole('dialog', { name: /冻结并运行/ });
const layers = (page: Page) => page.getByRole('navigation', { name: '画布层级' });
const rhinoRole = { roleId: 'model', title: '编辑 Rhino 模型', targetKind: 'Rhino', scope: 'RhinoDocument', use: 'edit', requiredOperations: [] };
const heightSchema = { dataType: 'number', collection: 'single', schemaVersion: '1', unit: 'mm' };

async function newWorkflow(page: Page, title: string): Promise<string> {
  const projectId = await currentProjectId(page);
  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill(title);
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await expect(layers(page)).toContainText(title);
  const workflows = (await (await page.request.get(`/api/v1/projects/${projectId}/design-workflows`)).json()).workflows as Array<{ workflowId: string; title: string }>;
  return workflows.find(value => value.title === title)!.workflowId;
}
async function patchDraft(page: Page, workflowId: string, expectedRevision: number, draft: Record<string, unknown>): Promise<void> {
  const patched = await authenticatedMutation(page, `/api/v1/design-workflows/${workflowId}`, 'PATCH', { expectedRevision, relations: [], publicPorts: [], ...draft });
  expect(patched.ok(), await patched.text()).toBeTruthy();
}
async function toRoot(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByRole('region', { name: '分层设计画布' })).toBeVisible();
  const crumbs = layers(page).locator('.breadcrumb-item-btn');
  if (await crumbs.count()) await crumbs.first().click();
}

test('a step without a document role is reported on its exact nested instance and located in its layer', async ({ page }) => {
  test.setTimeout(90_000);
  await workspace(page, 'Workflow freeze validation');
  const projectId = await currentProjectId(page);
  // A published child workflow whose step X has no document role, used as instance "sub" of the main flow.
  const child = await authenticatedMutation(page, `/api/v1/projects/${projectId}/design-workflows`, 'POST', { title: '子流程', clientRequestId: randomUUID() });
  expect(child.ok(), await child.text()).toBeTruthy();
  const childId = (await child.json()).workflow.workflowId as string;
  await patchDraft(page, childId, 0, { title: '子流程', nodes: [{ instanceId: 'x', kind: 'action', title: '步骤 X', ports: [] }] });
  const published = await authenticatedMutation(page, `/api/v1/design-workflows/${childId}/versions`, 'POST', { expectedRevision: 1 });
  expect(published.ok(), await published.text()).toBeTruthy();

  const workflowId = await newWorkflow(page, '外立面流程');
  await patchDraft(page, workflowId, 0, { title: '外立面流程', documentRoles: [rhinoRole], nodes: [
    { instanceId: 'a', kind: 'action', title: '步骤 A', ports: [], documentRoleId: 'model' },
    { instanceId: 'sub', kind: 'subworkflow', title: '子流程实例', ports: [], workflowRef: { workflowId: childId, version: 1 } },
  ] });
  await toRoot(page);
  await card(page, '外立面流程').locator('header').dblclick();
  await expect(layers(page)).toContainText('外立面流程');

  // The workflow layer's entry freezes the saved draft (a real snapshot) and checks it before any run request.
  const frozen = page.waitForResponse(response => response.request().method() === 'POST' && /\/design-workflows\/[^/]+\/snapshots$/.test(response.url()));
  await page.getByRole('button', { name: '冻结并运行', exact: true }).click();
  expect((await frozen).status()).toBe(200);
  await expect(panel(page)).toContainText('已冻结草稿第 1 版');
  const checks = panel(page).getByRole('region', { name: '运行前检查' });
  await expect(checks).toContainText('「子流程实例 › 步骤 X」未指定文档用途');
  await expect(checks).not.toContainText('步骤 A」');
  await expect(panel(page).getByRole('button', { name: '提交运行', exact: true })).toBeDisabled();

  // Locating opens the nested layer of that exact instance and selects the step there.
  let submits = 0;
  page.on('request', request => { if (request.method() === 'POST' && /\/design-workflow-runs$/.test(new URL(request.url()).pathname)) submits++; });
  await checks.getByRole('button', { name: '定位到 子流程实例 › 步骤 X', exact: true }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(layers(page)).toContainText('子流程实例');
  await expect(page.locator('.react-flow__node.selected')).toContainText('步骤 X');
  expect(submits, 'checking and locating never submit a run').toBe(0);
});

test('freeze and run submits once across a double click and an uncertain answer, and the run card appears', async ({ page }) => {
  test.setTimeout(120_000);
  await workspace(page, 'Workflow freeze and run');
  const projectId = await currentProjectId(page);
  // A real task gives the area its discussion; a second real run of that discussion is what the admission double returns.
  const first = page.waitForResponse(value => value.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(value.url()));
  await submitIntent(page, '[E2E:no-file] 准备任务区');
  await first;
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea;
  const conversationId = area.discussionRefs[0]!;
  let created: Awaited<ReturnType<typeof authenticatedMutation>> | undefined;
  for (let attempt = 0; attempt < 5 && created?.status() !== 202; attempt++) {
    const board = await (await page.request.get(`/api/v1/boards/${area.boardId}`)).json();
    created = await authenticatedMutation(page, `/api/v1/conversations/${conversationId}/runs`, 'POST', { clientRequestId: randomUUID(), intent: '[E2E:no-file] 流程运行受理', boardId: area.boardId, expectedBoardRevision: board.revision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  }
  expect(created!.status(), await created!.text()).toBe(202);
  const runId = (await created!.json()).runId as string;

  const workflowId = await newWorkflow(page, '外立面流程');
  await patchDraft(page, workflowId, 0, { title: '外立面流程', documentRoles: [rhinoRole],
    nodes: [{ instanceId: 'a', kind: 'action', title: '步骤 A', documentRoleId: 'model', ports: [{ portId: 'height', direction: 'input', schema: heightSchema, required: true }] }],
    publicPorts: [{ portId: 'height', title: '层高', direction: 'input', target: { nodeId: 'a', portId: 'height' }, schema: heightSchema, required: true }] });

  // Doubles: one authorized Rhino document in the area's working set, its binding, and the admission.
  const target = { kind: 'host_selector', deviceId: 'device-e2e', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '00000000-0000-4000-8000-000000000002', targetGeneration: 1 };
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(`**/api/v1/conversations/${conversationId}/working-set`, async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const real = await (await route.fetch()).json() as ConversationWorkingSet;
    return json(route, assertContract('ConversationWorkingSet', { ...real, entries: [...real.entries, { entryId: 'entry-rhino', provenance: 'user', role: 'edit', label: '立面模型.3dm', target }] }));
  });
  const bindingBodies: unknown[] = [];
  let snapshot: DesignWorkflowSnapshot | undefined;
  await page.route(/\/api\/v1\/design-workflow-snapshots\/[^/]+\/bindings$/, route => {
    bindingBodies.push(route.request().postDataJSON());
    const snapshotId = new URL(route.request().url()).pathname.split('/')[4]!;
    return json(route, assertContract<DesignBindingSnapshot>('DesignBindingSnapshot', { bindingId: 'binding-e2e', snapshotId, projectId, conversationId, principalId: 'browser-test-designer', workingSetRevision: (route.request().postDataJSON() as { expectedWorkingSetRevision: number }).expectedWorkingSetRevision, bindings: [], createdAt: new Date().toISOString() }));
  });
  const submitBodies: DesignWorkflowRunSubmit[] = [];
  let accepted = false;
  const workflowRun = (): DesignWorkflowRun => assertContract<DesignWorkflowRun>('DesignWorkflowRun', { workflowRunId: runId, projectId, runId, snapshot, inputRefs: [], bindings: [], nodeExecutions: [], createdAt: '2026-09-24T03:00:00.000Z', bindingSnapshotId: 'binding-e2e' });
  await page.route(/\/api\/v1\/design-workflow-runs(?:\/.*)?$/, async route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1\/design-workflow-runs\/?/, '');
    if (!path && route.request().method() === 'POST') {
      submitBodies.push(route.request().postDataJSON() as DesignWorkflowRunSubmit);
      // Admission takes a while, long enough for a second click to arrive while it is pending.
      await new Promise(resolve => setTimeout(resolve, 1500));
      // The first answer is lost (gateway error): the page cannot know whether the run was accepted.
      if (submitBodies.length === 1) return route.fulfill({ status: 502, contentType: 'text/html', body: '<html>bad gateway</html>' });
      accepted = true;
      return json(route, workflowRun());
    }
    const [id, view] = path.split('/');
    if (id !== runId || !accepted) return route.continue();
    if (!view) return json(route, workflowRun());
    const base = { instancePath: ['a'] };
    if (view === 'availability') return json(route, { workflowRunId: runId, archived: true, viewable: true, runnable: true, reasons: [], nodes: [{ ...base, archived: true, viewable: true, runnable: true, reasons: [] }] });
    if (view === 'projection') return json(route, { workflowRunId: runId, snapshotId: snapshot!.snapshotId, mode: 'accepted', affectedInstancePaths: [], nodes: [{ ...base, affected: false, stale: false, reasons: [], evidenceState: 'unverified', sourceExecutionIds: [], artifacts: [], reuse: 'not_applicable' }] });
    if (view === 'controls') return json(route, assertContract('DesignWorkflowRunControls', { workflowRunId: runId, runPhase: 'running', runOutcome: null, scheduling: { order: 'durable_dag', workPackageId: 'wp-e2e', activeInstancePath: ['a'], delegation: 'none', workerExecutionIds: [], writers: [] }, cancel: { state: 'none', requested: false, modelStopped: false, executions: [] }, workerUsage: null, nodes: [{ ...base, effects: 'writes_host', stepStatus: 'running', executionIds: [] }], adoption: [] }));
    return route.continue();
  });

  // Root canvas: the workflow card's menu freezes the saved draft into a real snapshot.
  await toRoot(page);
  const frozen = page.waitForResponse(response => response.request().method() === 'POST' && /\/design-workflows\/[^/]+\/snapshots$/.test(response.url()));
  await cardMenu(page, card(page, '外立面流程'), '冻结并运行…');
  snapshot = assertContract<DesignWorkflowSnapshot>('DesignWorkflowSnapshot', await (await frozen).json());
  await expect(panel(page)).toContainText('已冻结草稿第 1 版');
  await expect(panel(page).getByRole('region', { name: '文档绑定' })).toContainText('将使用：立面模型.3dm');

  // The required typed input is collected before anything is sent.
  const submit = panel(page).getByRole('button', { name: '提交运行', exact: true });
  await expect(panel(page).getByRole('list', { name: '暂不能提交' })).toContainText('输入「层高」：必填');
  await expect(submit).toBeDisabled();
  await panel(page).getByLabel('层高', { exact: true }).fill('3200');
  await expect(submit).toBeEnabled();

  // A double click while admission is pending sends one request.
  await submit.dblclick();
  await expect(panel(page).getByRole('button', { name: '正在提交运行…', exact: true })).toBeDisabled();
  await expect(panel(page)).toContainText('结果尚未确认；再次提交会用同一请求核对，不会重复受理');
  expect(submitBodies).toHaveLength(1);
  expect(submitBodies[0]).toMatchObject({ snapshotId: snapshot.snapshotId, bindingId: 'binding-e2e', boardId: area.boardId, inputs: [{ portId: 'height', schema: heightSchema, value: 3200 }] });
  expect(bindingBodies).toHaveLength(1);
  expect(bindingBodies[0]).toMatchObject({ conversationId, selections: [{ instancePath: [], roleId: 'model', entryId: 'entry-rhino' }] });

  // The retry re-sends exactly the same request identity; the input is locked to what was sent.
  await expect(panel(page).getByLabel('层高', { exact: true })).toBeDisabled();
  await panel(page).getByRole('button', { name: '核对并提交', exact: true }).click();
  await expect(panel(page)).toContainText('服务已受理运行', { timeout: 15_000 });
  expect(submitBodies).toHaveLength(2);
  expect(submitBodies[1]).toEqual(submitBodies[0]);
  expect(bindingBodies, 'a retry does not bind again').toHaveLength(1);
  await panel(page).getByRole('button', { name: '完成', exact: true }).click();

  // The accepted run joins the area once, as the existing task card with the workflow-run line.
  await expect.poll(async () => ((await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()) as CanvasTaskArea).runRefs.filter(id => id === runId).length).toBe(1);
  const runCard = card(page, '流程运行受理');
  // Either turn may have folded into an attention strip once both finished; open folds before reading the card.
  await expect.poll(async () => { await openAttentionFolds(page); return runCard.count(); }).toBeGreaterThan(0);
  await openTaskLog(runCard);
  await expect(runCard.getByRole('group', { name: '工作流运行' })).toContainText('工作流 · 第 1 次运行');
  expect(submitBodies).toHaveLength(2);
});

test('a version-pinned card freezes exactly its published version and a structured refusal is located on its instance', async ({ page }) => {
  test.setTimeout(90_000);
  await workspace(page, 'Workflow version run');
  // A real task gives the area its discussion, whose working set the binding reads.
  const first = page.waitForResponse(value => value.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(value.url()));
  await submitIntent(page, '[E2E:no-file] 准备任务区');
  await first;
  const workflowId = await newWorkflow(page, '立面版本流程');
  await patchDraft(page, workflowId, 0, { title: '立面版本流程', documentRoles: [rhinoRole], nodes: [
    { instanceId: 'a', kind: 'action', title: '步骤 A', ports: [], documentRoleId: 'model' },
    { instanceId: 'b', kind: 'action', title: '步骤 B', ports: [], documentRoleId: 'model' },
  ] });
  const published = await authenticatedMutation(page, `/api/v1/design-workflows/${workflowId}/versions`, 'POST', { expectedRevision: 1 });
  expect(published.ok(), await published.text()).toBeTruthy();
  // The draft moves on after publishing; the version card must still run version 1.
  await patchDraft(page, workflowId, 1, { title: '立面版本流程', documentRoles: [rhinoRole], nodes: [{ instanceId: 'c', kind: 'action', title: '草稿步骤 C', ports: [], documentRoleId: 'model' }] });
  // Pin version 1 beside the draft card.
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea;
  const board = await (await page.request.get(`/api/v1/boards/${area.boardId}`)).json();
  const draftCard = area.placements.find(value => value.resourceRef.kind === 'workflow' && value.resourceRef.resourceId === workflowId)!;
  const { areaId: _a, projectId: _p, boardId: _b, revision, boardRevision: _r, createdAt: _c, updatedAt: _u, ...fields } = area;
  const pinned = await authenticatedMutation(page, `/api/v1/task-areas/${areaId}`, 'PATCH', { ...fields, placements: [...area.placements, { ...draftCard, placementId: randomUUID(), resourceRef: { kind: 'workflow', resourceId: workflowId, version: 1 }, position: { x: draftCard.position.x, y: draftCard.position.y + 400 } }], expectedRevision: revision, expectedBoardRevision: board.revision });
  expect(pinned.status(), await pinned.text()).toBe(200);
  await toRoot(page);

  // Doubles: one authorized Rhino document and its binding (no paired host); admission refuses with structured details.
  const target = { kind: 'host_selector', deviceId: 'device-e2e', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '00000000-0000-4000-8000-000000000002', targetGeneration: 1 };
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/v1/conversations/*/working-set', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const real = await (await route.fetch()).json() as ConversationWorkingSet;
    return json(route, assertContract('ConversationWorkingSet', { ...real, entries: [...real.entries, { entryId: 'entry-rhino', provenance: 'user', role: 'edit', label: '立面模型.3dm', target }] }));
  });
  await page.route(/\/api\/v1\/design-workflow-snapshots\/[^/]+\/bindings$/, route => {
    const body = route.request().postDataJSON() as { conversationId: string; expectedWorkingSetRevision: number };
    return json(route, assertContract<DesignBindingSnapshot>('DesignBindingSnapshot', { bindingId: 'binding-e2e', snapshotId: new URL(route.request().url()).pathname.split('/')[4]!, projectId: area.projectId, conversationId: body.conversationId, principalId: 'browser-test-designer', workingSetRevision: body.expectedWorkingSetRevision, bindings: [], createdAt: new Date().toISOString() }));
  });
  const submitBodies: DesignWorkflowRunSubmit[] = [];
  await page.route(/\/api\/v1\/design-workflow-runs$/, route => {
    submitBodies.push(route.request().postDataJSON() as DesignWorkflowRunSubmit);
    // The message names no instance: only the structured details can locate it.
    return json(route, assertContract('ApiError', { code: 'workflow_role_required', category: 'conflict', message: 'Every native action needs an exact frozen document-role binding.', retryPolicy: 'never', traceId: 'trace-e2e', details: { instancePath: ['b'], scopePath: [], roleId: 'model' } }), 409);
  });

  // Details are hidden at this zoom; the pinned card is the second placement of this workflow.
  const versionCard = card(page, '立面版本流程').nth(1);
  const frozen = page.waitForResponse(response => response.request().method() === 'POST' && /\/design-workflows\/[^/]+\/versions\/1\/snapshots$/.test(response.url()));
  await cardMenu(page, versionCard, '运行版本 v1…');
  const snapshot = assertContract<DesignWorkflowSnapshot>('DesignWorkflowSnapshot', await (await frozen).json());
  expect(snapshot.sourceVersion).toBe(1);
  expect(snapshot.nodes.map(node => node.instanceId)).toEqual(['a', 'b']);
  const dialog = page.getByRole('dialog', { name: /运行已发布版本/ });
  await expect(dialog).toContainText('已冻结已发布版本 v1');
  await expect(dialog).toContainText('2 个执行步骤');
  await dialog.getByRole('button', { name: '提交运行', exact: true }).click();
  await expect(dialog.getByRole('alert', { name: '流程校验失败' })).toBeVisible();
  expect(submitBodies).toHaveLength(1);
  expect(submitBodies[0]!.snapshotId).toBe(snapshot.snapshotId);
  await expect(dialog.getByRole('button', { name: '定位到 步骤 B', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '定位到 步骤 A', exact: true })).toHaveCount(0);
});
