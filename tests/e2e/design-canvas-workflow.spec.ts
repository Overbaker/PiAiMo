// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { provisionFixtureScope } from './scope-fixture.js';
import { test, expect } from '@playwright/test';
import { authenticatedMutation, canvasMenu, openScenarioProject, openTaskDrawer, submitIntent, uploadThroughBrowser, useAsInput, currentProjectId } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';
import type { Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { assertContract, type CanvasTaskArea } from '@aimo/contracts';
import { boxGlb, parameterExecutor } from './parameter-fixture.js';
import { dockReferenceNames, connectDocumentDevice, connectRelatedDocumentDevice, twoPagePdf, workspace } from './canvas-helpers.js';

const card = (page: Page, title: string) => page.locator('.design-resource-card').filter({ hasText: title });
async function nameDialog(page: Page, value: string): Promise<void> {
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill(value);
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
}
async function newWorkflow(page: Page, title: string): Promise<void> {
  await canvasMenu(page, '新建工作流…'); await nameDialog(page, title);
  await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText(title);
}
async function enterWorkflow(target: ReturnType<typeof card>): Promise<void> {
  await target.locator('header').dblclick();
}
async function backToRoot(page: Page): Promise<void> {
  const crumbs = page.getByRole('navigation', { name: '画布层级' }).locator('.breadcrumb-item-btn');
  await crumbs.first().click();
  await expect(crumbs).toHaveCount(0);
}
async function openSettledTaskDrawer(page: Page) {
  const drawer = await openTaskDrawer(page);
  await drawer.evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished)));
  return drawer;
}
async function startTask(page: Page, intent: string) {
  await expect(page.getByRole('button', { name: '说', exact: true })).toBeVisible();
  const response = page.waitForResponse(value => value.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(value.url()));
  await submitIntent(page, intent);
  return await (await response).json();
}

test('authors steps and keyboard relationships and reuses an exact published subworkflow without running it', async ({ page }) => {
  await workspace(page, 'Author workflow');
  const create = (title: string) => newWorkflow(page, title);
  await create('体量研究');
  for (const title of ['生成体量', '评估方案']) {
    await page.getByRole('button', { name: '＋ 设计动作', exact: true }).click();
    await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill(title);
    await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
    await expect(page.locator('.design-resource-card').filter({ hasText: title })).toBeVisible();
  }
  await page.locator('.design-resource-card').filter({ hasText: '生成体量' }).locator('header').click();
  await page.getByLabel('关联步骤', { exact: true }).selectOption({ label: '评估方案' });
  await page.getByRole('button', { name: '建立关系', exact: true }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await page.getByRole('button', { name: '保存为版本', exact: true }).click();
  await expect(page.getByText('已保存版本 v1', { exact: true })).toBeVisible();
  await create('整体方案');
  await page.getByLabel('已发布子流程', { exact: true }).selectOption({ label: '体量研究 · v1' });
  await page.getByRole('button', { name: '加入子流程', exact: true }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(1);
  await enterWorkflow(page.locator('.design-resource-card').first());
  await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText('· v1');
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await expect(page.getByRole('button', { name: '＋ 设计动作', exact: true })).toHaveCount(0);
  await expect(page.locator('.design-task-row')).toHaveCount(0);
});

test('module library pins an older version and exposes its public interface without execution', async ({ page }) => {
  let sourceLoads = 0; const errors: string[] = [];
  page.on('request', request => { if (new URL(request.url()).pathname === '/source-editor.js') sourceLoads++; });
  page.on('pageerror', error => errors.push(error.message));
  await openScenarioProject(page, 'Module composition');
  const source = await uploadThroughBrowser(page, 'Main.cs', 'text/plain', Buffer.from('public class Main {}'));
  const helper = await uploadThroughBrowser(page, 'Helpers.cs', 'text/plain', Buffer.from('public class Helpers {}'));
  const projectId = await currentProjectId(page);
  const manifest = { kind: 'code_package', title: '立面模块', entry: 'Main.cs', files: [{ path: 'Main.cs', artifactRef: { artifactId: source.artifactId, version: source.version } }, { path: 'Helpers.cs', artifactRef: { artifactId: helper.artifactId, version: helper.version } }], ports: [{ portId: 'height', direction: 'input', required: true, schema: { dataType: 'number', collection: 'single', schemaVersion: 'v1', unit: 'm' } }, { portId: 'geometry', direction: 'output', schema: { dataType: 'geometry', collection: 'single', schemaVersion: 'v1', unit: 'm' } }], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, effects: 'writes_host' };
  const created = await authenticatedMutation(page, `/api/v1/projects/${projectId}/design-modules`, 'POST', { manifest });
  expect(created.ok(), await created.text()).toBeTruthy();
  const module = (await created.json()).module;
  const revised = await authenticatedMutation(page, `/api/v1/design-modules/${module.moduleId}`, 'PATCH', { expectedRevision: 0, manifest: { ...manifest, title: '立面模块新版', ports: [] } });
  expect(revised.ok()).toBeTruthy();
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
  await newWorkflow(page, '模块编排');
  await page.getByRole('button', { name: '模块库', exact: true }).click();
  await page.getByLabel('模块版本', { exact: true }).selectOption(JSON.stringify([module.moduleId, 1]));
  // Devices are account-wide, so earlier suites may leave executors paired; either way nothing runs here.
  await expect(page.getByRole('region', { name: '模块库', exact: true })).toContainText(/可加入编排；(当前没有可用执行器|运行前需确认执行文档和环境)/);
  expect(sourceLoads).toBe(0);
  await page.getByText('来源文件 · 2', { exact: true }).click();
  await expect(page.locator('.monaco-editor')).toBeVisible();
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('public class Main');
  await expect(page.getByRole('region', { name: '模块源码', exact: true })).toContainText('只读 · 模块 v1 · 文件 v1');
  await page.locator('.monaco-editor .view-lines').click(); await page.keyboard.press('End'); await page.keyboard.insertText('SHOULD_NOT_CHANGE');
  await expect(page.locator('.monaco-editor .view-lines')).not.toContainText('SHOULD_NOT_CHANGE');
  await page.getByLabel('源码文件', { exact: true }).selectOption('Helpers.cs');
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('public class Helpers');
  await page.getByLabel('源码文件', { exact: true }).selectOption('Main.cs');
  await expect(page.locator('.monaco-editor .view-lines')).toContainText('public class Main');
  await page.getByText('来源文件 · 2', { exact: true }).click();
  await expect(page.locator('.monaco-editor')).toHaveCount(0);
  expect(sourceLoads).toBe(1); expect(errors).toEqual([]);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: '复制模块版本链接', exact: true }).click();
  const moduleLink = await page.evaluate(() => navigator.clipboard.readText());
  expect(JSON.parse(new URL(moduleLink).searchParams.get('canvasResource')!).version).toBe(1);
  await page.getByRole('button', { name: '加入模块', exact: true }).click();
  await page.getByRole('button', { name: '模块库', exact: true }).click();
  await page.locator('.design-resource-card').filter({ hasText: '立面模块' }).locator('header').click();
  await page.getByText('流程公开输入输出', { exact: true }).click();
  await page.getByRole('checkbox', { name: '输出 geometry', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: '输出 geometry', exact: true })).toBeChecked();
  await page.getByRole('button', { name: '保存为版本', exact: true }).click();
  await expect(page.getByText('已保存版本 v1', { exact: true })).toBeVisible();
  const listing = await (await page.request.get(`/api/v1/projects/${projectId}/design-workflows`)).json();
  const version = await (await page.request.get(`/api/v1/design-workflows/${listing.workflows[0].workflowId}/versions/1`)).json();
  expect(version.nodes[0].moduleRef).toEqual({ moduleId: module.moduleId, version: 1 });
  expect(version.publicPorts.map((port: { target: { portId: string } }) => port.target.portId)).toEqual(['height', 'geometry']);
  expect(version.publicPorts[0].schema.unit).toBe('m');
  await page.goto(moduleLink);
  const moduleDetails = page.getByRole('region', { name: '链接模块版本', exact: true });
  await expect(moduleDetails).toContainText('立面模块 · v1');
  await expect(moduleDetails).not.toContainText('立面模块新版');
  await expect(moduleDetails.getByRole('button', { name: '加入模块', exact: true })).toHaveCount(0);
  await moduleDetails.getByText('来源文件 · 2', { exact: true }).click();
  await expect(moduleDetails.locator('.monaco-editor .view-lines')).toContainText('public class Main');
  await page.getByRole('button', { name: '关闭模块详情', exact: true }).click();
  await expect(moduleDetails).toHaveCount(0);
  await page.goto(moduleLink); await expect(moduleDetails).toContainText('立面模块 · v1');
  const rootLink = new URL(moduleLink); rootLink.searchParams.delete('canvasResource');
  await page.evaluate(url => { history.pushState(null, '', url); window.dispatchEvent(new PopStateEvent('popstate')); }, rootLink.href);
  await expect(moduleDetails).toHaveCount(0);
  await expect(page.locator('.design-task-row')).toHaveCount(0);
});

test('instance parameter drafts survive inspection switches and save without changing the module', async ({ page }) => {
  await openScenarioProject(page, 'Parameter variants');
  const source = await uploadThroughBrowser(page, 'Height.cs', 'text/plain', Buffer.from('var height = {{aimo:height}};'));
  const program = await uploadThroughBrowser(page, 'Height.json', 'application/json', Buffer.from(JSON.stringify({ schemaVersion: 'aimo/parameter-program/v1', title: 'Height', execution: { kind: 'code', lane: 'CSharpCode', templateRef: { artifactId: source.artifactId, version: source.version } }, parameters: [{ name: 'height', label: '高度', type: 'number', default: 10, minimum: 1, maximum: 100, step: 1, unit: 'm' }], values: { height: 10 }, inputBindings: [] })));
  const projectId = await currentProjectId(page);
  const programRef = { artifactId: program.artifactId, version: program.version };
  const moduleResponse = await authenticatedMutation(page, `/api/v1/projects/${projectId}/design-modules`, 'POST', { manifest: { kind: 'parameter_program', title: 'Height', entry: 'Height.json', files: [{ path: 'Height.json', artifactRef: programRef }], programRef, ports: [], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, effects: 'writes_host' } });
  expect(moduleResponse.ok(), await moduleResponse.text()).toBeTruthy();
  const module = (await moduleResponse.json()).module;
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
  await newWorkflow(page, '高度方案');
  const listing = await (await page.request.get(`/api/v1/projects/${projectId}/design-workflows`)).json(), workflowId = listing.workflows[0].workflowId;
  const created = await authenticatedMutation(page, `/api/v1/design-workflows/${workflowId}`, 'PATCH', { expectedRevision: 0, title: '高度方案', nodes: ['A', 'B'].map(instanceId => ({ instanceId, title: `方案 ${instanceId}`, kind: 'module', moduleRef: { moduleId: module.moduleId, version: 1 }, ports: [] })), relations: [], publicPorts: [] });
  expect(created.ok()).toBeTruthy();
  await backToRoot(page);
  await enterWorkflow(card(page, '高度方案'));
  const inspect = async (title: string) => { await page.locator('.design-resource-card').filter({ hasText: title }).locator('header').click(); await expect(page.getByLabel('高度', { exact: true })).toBeVisible(); };
  await inspect('方案 A'); await page.getByLabel('高度', { exact: true }).fill('25');
  await canvasMenu(page, '折叠任务区');
  await expect(page.getByLabel('已折叠任务区')).toBeVisible();
  await page.getByLabel('已折叠任务区').getByRole('button', { name: '展开任务区', exact: true }).click();
  await expect(page.getByLabel('高度', { exact: true })).toHaveValue('25');
  await inspect('方案 B'); await expect(page.getByLabel('高度', { exact: true })).toHaveValue('10');
  await inspect('方案 A'); await expect(page.getByLabel('高度', { exact: true })).toHaveValue('25');
  const originalArea = await page.getByLabel('当前任务区').inputValue();
  await canvasMenu(page, '新建任务区…'); await nameDialog(page, '另一任务区');
  await expect(page.getByLabel('当前任务区')).not.toHaveValue(originalArea);
  await page.getByLabel('当前任务区').selectOption(originalArea);
  await enterWorkflow(card(page, '高度方案'));
  await inspect('方案 A'); await expect(page.getByLabel('高度', { exact: true })).toHaveValue('25');
  await page.getByLabel('高度', { exact: true }).fill('101');
  await expect(page.getByRole('button', { name: '保存实例参数', exact: true })).toBeDisabled();
  await page.getByLabel('高度', { exact: true }).fill('25');
  await page.getByRole('button', { name: '保存实例参数', exact: true }).click();
  await expect(page.getByText('参数已保存到此流程实例', { exact: true })).toBeVisible();
  const saved = await (await page.request.get(`/api/v1/design-workflows/${workflowId}`)).json();
  expect(saved.draft.nodes.map((node: { parameters: unknown }) => node.parameters)).toEqual([{ height: 25 }, { height: 10 }]);
  expect((await (await page.request.get(`/api/v1/design-modules/${module.moduleId}`)).json()).module.revision).toBe(0);
  await expect(page.locator('.design-task-row')).toHaveCount(0);
});

test('canvas document purposes are shared deliberately, versioned and never grant device access', async ({ page }) => {
  await workspace(page, 'Document purposes');
  const create = (title: string) => newWorkflow(page, title);
  await create('立面方案');
  for (const title of ['生成体量', '分析体量']) {
    await page.getByRole('button', { name: '＋ 设计动作', exact: true }).click();
    await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill(title);
    await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
    await expect(page.locator('.design-resource-card').filter({ hasText: title })).toBeVisible();
  }
  const inspect = async (title: string) => {
    await page.locator('.design-resource-card').filter({ hasText: title }).locator('header').click();
    await page.getByText('步骤文档用途', { exact: true }).click();
  };
  await inspect('生成体量');
  await page.getByLabel('步骤使用的文档', { exact: true }).selectOption({ label: '编辑 Rhino 模型' });
  await expect(page.locator('.design-document-purpose')).toHaveText('编辑 Rhino 模型');
  const roleId = await page.getByLabel('步骤使用的文档', { exact: true }).inputValue();
  expect(roleId).not.toMatch(/^new:/);
  await inspect('分析体量');
  await page.getByLabel('步骤使用的文档', { exact: true }).selectOption(roleId);
  await expect(page.locator('.design-document-purpose')).toHaveCount(2);
  await page.getByRole('button', { name: '重命名用途', exact: true }).click();
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('立面模型');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.locator('.design-document-purpose')).toHaveText(['立面模型', '立面模型']);
  await page.getByRole('button', { name: '保存为版本', exact: true }).click();
  await expect(page.getByText('已保存版本 v1', { exact: true })).toBeVisible();
  await page.getByLabel('步骤使用的文档', { exact: true }).selectOption('');
  await expect(page.locator('.design-document-purpose')).toHaveCount(1);
  await inspect('生成体量');
  await page.getByLabel('步骤使用的文档', { exact: true }).selectOption('');
  await page.getByRole('button', { name: '移除未使用用途（1）', exact: true }).click();
  await expect(page.getByRole('button', { name: '移除未使用用途（1）', exact: true })).toHaveCount(0);
  await create('方案组合');
  await page.getByLabel('已发布子流程', { exact: true }).selectOption({ label: '立面方案 · v1' });
  await page.getByRole('button', { name: '加入子流程', exact: true }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(1);
  await enterWorkflow(page.locator('.design-resource-card').first());
  await expect(page.locator('.design-document-purpose')).toHaveText(['立面模型', '立面模型']);
  await expect(page.getByText('步骤文档用途', { exact: true })).toHaveCount(0);
  // Editing step document purposes never widens the task's document scope.
  const areaId = await page.getByLabel('当前任务区').inputValue(), area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  for (const conversationId of area.discussionRefs as string[]) expect((await (await page.request.get(`/api/v1/conversations/${conversationId}/working-set`)).json()).entries).toEqual([]);
  await expect(page.locator('.design-task-row')).toHaveCount(0);
});

test('task area rename and collapse preserve references, drafts and an in-flight task while inspecting another workflow', async ({ page }) => {
  await workspace(page, 'Area organization', true);
  const areaId = await page.getByLabel('当前任务区').inputValue();
  await useAsInput(page, page.locator('.design-resource-card').first());
  await expect(await dockReferenceNames(page)).toHaveCount(1);
  const accepted = await startTask(page, '[E2E:preview-hold] 保留方案 A 的执行范围');
  const runId = accepted.receipt.runId;
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).phase).toBe('waiting_input');
  const frozen = (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).frozenInput;
  // Sent references are frozen and cleared; add a separate unsent reference to preserve.
  await expect(page.locator('.aimo-dock-ref-count')).toHaveCount(0);
  await useAsInput(page, page.locator('.design-resource-card').filter({ hasText: '场地参考.png' }));
  await newWorkflow(page, '查看方案 B');
  await expect(page.getByLabel('当前任务区')).toHaveValue(areaId);
  await expect(page.locator('.design-task-row')).toContainText('保留方案 A 的执行范围');
  await backToRoot(page);
  await canvasMenu(page, '重命名当前任务区…'); await nameDialog(page, '总图方案 A');
  await expect(page.locator('.design-task-panel h2')).toHaveText('总图方案 A');
  await canvasMenu(page, '折叠任务区');
  // A saved fold cannot hide a live turn (D15).
  await expect.poll(async () => (await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()).collapsed).toBe(true);
  await expect(page.getByLabel('已折叠任务区')).toHaveCount(0);
  await canvasMenu(page, '显示全部卡片');
  await expect(page.locator('.design-resource-card.kind-task').filter({ hasText: '保留方案 A 的执行范围' })).toBeVisible();
  await expect(page.locator('.design-task-row')).toContainText('保留方案 A 的执行范围');
  const intent = page.getByLabel('设计意图', { exact: true });
  await intent.fill('折叠时保留的下一次调整');
  await intent.blur();
  await expect(intent).toHaveValue('折叠时保留的下一次调整'); // Per-turn text is stored locally (D3); switch/reload below verifies persistence.
  await canvasMenu(page, '新建任务区…'); await nameDialog(page, '方案 B');
  await expect(page.getByLabel('当前任务区')).not.toHaveValue(areaId);
  await intent.fill('方案 B 草稿');
  await page.getByLabel('当前任务区').selectOption(areaId);
  await expect(intent).toHaveValue('折叠时保留的下一次调整');
  await expect(await dockReferenceNames(page)).toHaveCount(1);
  await page.reload();
  await expect(page.getByLabel('已折叠任务区')).toHaveCount(0);
  await expect(intent).toHaveValue('折叠时保留的下一次调整');
  expect((await (await page.request.get(`/api/v1/runs/${runId}`)).json()).frozenInput).toEqual(frozen);
  await authenticatedMutation(page, `/api/v1/runs/${runId}/cancel`, 'POST', { clientRequestId: randomUUID() });
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).outcome).toBe('cancelled');
  await expect(page.getByLabel('已折叠任务区')).toBeVisible();
  await page.getByLabel('已折叠任务区').getByRole('button', { name: '展开任务区', exact: true }).click();
  await expect(page.locator('.design-resource-card').first()).toBeVisible();
  await canvasMenu(page, '折叠任务区');
  await expect(page.getByLabel('已折叠任务区')).toBeVisible();
  await newWorkflow(page, '折叠后新流程');
  await expect(page.getByLabel('已折叠任务区')).toHaveCount(0);
  expect((await (await page.request.get(`/api/v1/runs/${runId}`)).json()).frozenInput).toEqual(frozen);
  await openTaskDrawer(page);
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).phase).toBe('terminal');
  await expect(page.locator('.conversation-panel')).toBeHidden();
});



test('one Durable scope question resolves from card and panel once and rejects a stale revision', async ({ page }) => {
  await workspace(page, 'Durable scope question'); const connection = await connectDocumentDevice(page, 3);
  try {
    const first = await startTask(page, '[E2E:scope-action] ' + JSON.stringify({ targets: [connection.targets[1]] }));
    const drawer = await openSettledTaskDrawer(page);
    const panelAction = drawer.locator('.design-task-actions').getByRole('button', { name: 'accept', exact: true });
    const cardAction = page.locator('.design-resource-card.kind-task').getByRole('button', { name: 'accept', exact: true });
    await expect(panelAction).toBeVisible(); await expect(cardAction).toBeVisible();
    let decisions = 0; const bodies: any[] = [];
    await page.route('**/api/v1/runs/*/task-actions/*', async route => { decisions++; bodies.push(route.request().postDataJSON()); await new Promise(resolve => setTimeout(resolve, 150)); await route.continue(); });
    await Promise.all([panelAction.click(), cardAction.click()]);
    await expect.poll(() => decisions).toBe(1);
    await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${first.receipt.runId}`)).json()).outcome).toBe('succeeded');
    const area = await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json(), conversationId = area.discussionRefs[0];
    const scope = await (await page.request.get(`/api/v1/conversations/${conversationId}/working-set`)).json();
    expect(scope.entries).toHaveLength(1); expect(scope.entries[0].target).toEqual(connection.targets[1]); expect(scope.entries[0].role).toBe('edit');
    await page.unroute('**/api/v1/runs/*/task-actions/*');
    const prior = await (await page.request.get(`/api/v1/runs/${first.receipt.runId}`)).json();
    const rejected = await authenticatedMutation(page, `/api/v1/runs/${first.receipt.runId}/task-actions/${prior.inputRequest.inputRequestId}`, 'POST', { ...bodies[0], clientRequestId: randomUUID(), expectedRevision: 0 });
    expect(rejected.status()).toBe(409);
    expect((await (await page.request.get(`/api/v1/conversations/${conversationId}/working-set`)).json()).revision).toBe(scope.revision);
    expect(connection.executionSubmissions()).toBe(0);
  } finally { connection.socket.terminate(); }
});

test('a Durable bound scope answer cannot grant a revoked device permission', async ({ page }) => {
  await workspace(page, 'Durable revoked scope'); const connection = await connectDocumentDevice(page, 3);
  try {
    const accepted = await startTask(page, '[E2E:scope-action] ' + JSON.stringify({ targets: [connection.targets[1]] }));
    await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${accepted.receipt.runId}`)).json()).inputRequest?.status).toBe('open');
    const run = await (await page.request.get(`/api/v1/runs/${accepted.receipt.runId}`)).json();
    const session = await (await page.request.get('/api/v1/auth/session')).json();
    expect((await page.request.delete(`/api/v1/devices/${connection.deviceId}`, { headers: { 'X-CSRF-Token': session.csrfToken } })).status()).toBe(204);
    const answer = await authenticatedMutation(page, `/api/v1/runs/${run.runId}/task-actions/${run.inputRequest.inputRequestId}`, 'POST', { clientRequestId: randomUUID(), expectedRevision: run.inputRequest.inputRevision, answers: [{ questionId: 'scope', kind: 'choice', optionId: run.inputRequest.questions[0].options.find((option: any) => option.label === 'accept').optionId }] });
    expect(answer.status()).toBe(409); expect((await answer.json()).code).toBe('target_unknown');
    const scope = await (await page.request.get(`/api/v1/conversations/${run.conversationId}/working-set`)).json();
    expect(scope.entries).toEqual([]); expect(connection.executionSubmissions()).toBe(0);
    await authenticatedMutation(page, `/api/v1/runs/${run.runId}/cancel`, 'POST', { clientRequestId: randomUUID() });
  } finally { connection.socket.terminate(); }
});

test('inspecting a completed task never changes which active run is cancelled', async ({ page }) => {
  await workspace(page, 'Exact cancellation');
  const start = (intent: string) => startTask(page, intent);
  const completed = await start('[E2E:no-file] 已完成历史任务');
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${completed.receipt.runId}`)).json()).phase).toBe('terminal');
  const active = await start('[E2E:preview-hold] 当前活动任务');
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${active.receipt.runId}`)).json()).phase).toBe('waiting_input');
  await openTaskDrawer(page);
  const historicalRow = page.locator('.design-task-row').filter({ hasText: '已完成历史任务' });
  await historicalRow.getByText('成果与说明', { exact: true }).click();
  await historicalRow.getByText(/^原始对话 ·/).click();
  await expect(historicalRow.locator('.design-raw-conversation')).toContainText('已完成历史任务');
  const activeRow = page.locator('.design-task-row').filter({ hasText: '当前活动任务' });
  await activeRow.getByRole('button', { name: '取消任务', exact: true }).click();
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${active.receipt.runId}`)).json()).outcome).toBe('cancelled');
  expect((await (await page.request.get(`/api/v1/runs/${completed.receipt.runId}`)).json()).outcome).toBe('succeeded');
});

test('unknown native write is queried by execution identity and resumed without a second dispatch', async ({ page }) => {
  await openScenarioProject(page, 'Unknown reconciliation');
  const template = await uploadThroughBrowser(page, 'Recover.cs', 'text/plain', Buffer.from('var height = {{aimo:height}};'));
  const program = await uploadThroughBrowser(page, 'Recover.json', 'application/vnd.aimo.parameter-program+json', Buffer.from(JSON.stringify({ schemaVersion: 'aimo/parameter-program/v1', title: 'Recover', execution: { kind: 'operation', name: 'program_test', version: '1.0', baseParameters: {} }, parameters: [{ name: 'height', label: 'Height', type: 'number', default: 12 }], values: { height: 12 }, inputBindings: [] })));
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
  await expect(page.getByRole('region', { name: '分层设计画布' })).toBeVisible();
  const connection = await connectDocumentDevice(page, 1, true, '设计电脑', [], 'mutating');
  try {
    await provisionFixtureScope(page, connection.scopeTargets);
    const areaId = await page.getByLabel('当前任务区').inputValue();
    await expect.poll(async () => (await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()).discussionRefs.length).toBe(1);
    let area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
    const board = await (await page.request.get(`/api/v1/boards/${area.boardId}`)).json(), conversationId = area.discussionRefs[0];
    await expect.poll(async () => (await (await page.request.get(`/api/v1/conversations/${conversationId}/working-set`)).json()).entries[0]?.role).toBe('edit');
    const clientRequestId = randomUUID(), scope = await (await page.request.get(`/api/v1/conversations/${conversationId}/working-set`)).json();
    const response = await authenticatedMutation(page, `/api/v1/task-areas/${areaId}/actions`, 'POST', { clientRequestId, conversationId, expectedAreaRevision: area.revision, expectedWorkingSetRevision: scope.revision, intent: { clientRequestId, intent: '[E2E:unknown-write] Run saved recovery program', boardId: area.boardId, expectedBoardRevision: board.revision, inputArtifactRefs: [], selectionRefs: [], annotations: [], selectedTarget: connection.target, programArtifactRef: { artifactId: program.artifactId, version: program.version } } });
    expect(response.status()).toBe(200); const { receipt } = await response.json();
    await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${receipt.runId}`)).json()).phase).toBe('waiting_input');
    const task = page.locator('.design-resource-card.kind-task').filter({ hasText: 'Run saved recovery program' });
    await task.getByRole('button', { name: '核查原执行', exact: true }).click();
    await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${receipt.runId}`)).json()).phase).toBe('terminal');
    expect((await (await page.request.get(`/api/v1/runs/${receipt.runId}`)).json()).outcome).toBe('succeeded');
    expect(connection.executionSubmissions()).toBe(1); expect(connection.reconciliationQueries()).toBe(1);
    await expect(page.locator('.conversation-panel')).toBeHidden();
    expect(template.version).toBe(1);
  } finally { connection.socket.terminate(); }
});
