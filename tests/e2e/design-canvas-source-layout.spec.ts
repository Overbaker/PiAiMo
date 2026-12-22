// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { authenticatedMutation, canvasMenu, cardMenu, currentProjectId, openScenarioProject, projectArtifacts, selectCard, uploadThroughBrowser } from './workflow-helpers.js';
import { workspace } from './canvas-helpers.js';

const card = (page: Page, title: string) => page.locator('.design-resource-card').filter({ hasText: title });
const toAreaRoot = async (page: Page) => {
  const title = (await page.getByLabel('当前任务区').locator('option:checked').textContent())!;
  await page.getByRole('navigation', { name: '画布层级' }).getByRole('button', { name: title, exact: true }).click();
};

test('layout of a selection moves only its unplaced neighbours and undo restores the saved layout', async ({ page }) => {
  await workspace(page, 'Selection layout');
  const areaId = await page.getByLabel('当前任务区').inputValue();
  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('局部整理');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText('局部整理');
  const listing = await (await page.request.get(`/api/v1/projects/${await currentProjectId(page)}/design-workflows`)).json();
  const workflowId = listing.workflows.find((value: { title: string }) => value.title === '局部整理').workflowId;
  const step = (instanceId: string, title: string) => ({ instanceId, kind: 'action', title, ports: [] });
  const link = (relationId: string, source: string, target: string) => ({ relationId, kind: 'depends_on', source: { nodeId: source }, target: { nodeId: target } });
  // hub → near → far form one neighbourhood; alone has no link and must stay unplaced.
  const updated = await authenticatedMutation(page, `/api/v1/design-workflows/${workflowId}`, 'PATCH', { expectedRevision: 0, title: '局部整理', nodes: [step('hub', '中心步骤'), step('near', '相邻步骤'), step('far', '后续步骤'), step('alone', '独立步骤')], relations: [link('r1', 'hub', 'near'), link('r2', 'near', 'far')], publicPorts: [] });
  expect(updated.status()).toBe(200);
  await toAreaRoot(page);
  await cardMenu(page, card(page, '局部整理'), '进入流程');
  await expect(page.locator('.react-flow__node')).toHaveCount(4);
  const read = async () => (await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json());
  const hub = page.locator('.react-flow__node[data-id="hub"]');
  const box = await hub.locator('header').boundingBox(); expect(box).not.toBeNull();
  await page.mouse.move(box!.x + 100, box!.y + 20); await page.mouse.down(); await page.mouse.move(box!.x + 160, box!.y + 120, { steps: 6 }); await page.mouse.up();
  await expect.poll(async () => (await read()).workflowLayouts?.[0]?.nodes.length).toBe(1);
  const before = await read();
  const saved = before.workflowLayouts[0].nodes[0];
  expect(saved.instanceId).toBe('hub');
  await selectCard(card(page, '中心步骤'));
  await canvasMenu(page, '整理所选节点附近');
  await expect.poll(async () => (await read()).workflowLayouts?.[0]?.nodes.length).toBe(3);
  const arranged = await read();
  const position = (id: string) => arranged.workflowLayouts[0].nodes.find((node: { instanceId: string }) => node.instanceId === id)?.position;
  expect(arranged.workflowLayouts[0].nodes.find((node: { instanceId: string }) => node.instanceId === 'hub')).toEqual(saved);
  expect(position('alone')).toBeUndefined();
  expect(position('near').y).toBeGreaterThanOrEqual(saved.position.y + 180);
  expect(position('far').y).toBeGreaterThan(position('near').y);
  expect(arranged.runRefs).toEqual([]);
  expect(arranged.placements).toEqual(before.placements);
  await canvasMenu(page, '撤销自动布局');
  await expect.poll(async () => (await read()).workflowLayouts?.[0]?.nodes.length).toBe(1);
  expect((await read()).workflowLayouts).toEqual(before.workflowLayouts);
  expect((await read()).runRefs).toEqual([]);
});

test('Monaco loads only when a code view is requested; editing saves a new version and never runs', async ({ page }) => {
  let editorRequests = 0, runs = 0; const errors: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/source-editor.js') editorRequests++;
    if (request.method() === 'POST' && /\/(?:runs|actions|document-actions)(?:$|\?)/.test(request.url())) runs++;
  });
  page.on('pageerror', error => errors.push(error.message));
  await openScenarioProject(page, 'Source view and edit');
  const original = await uploadThroughBrowser(page, 'Facade.cs', 'text/plain', Buffer.from('var height = 12d;\n'));
  const snapshot = await (await page.request.get(`/api/v1/artifacts/${original.artifactId}?version=${original.version}`)).json();
  await cardMenu(page, card(page, 'Facade.cs').last(), '查看');
  const viewer = page.getByRole('dialog', { name: 'Facade.cs' });
  await expect(viewer).toBeVisible();
  expect(editorRequests).toBe(0);
  await viewer.getByRole('button', { name: '查看源码', exact: true }).click();
  const source = page.getByRole('dialog', { name: '源码 · Facade.cs' });
  await expect(source.locator('.monaco-editor .view-lines')).toContainText('var height = 12d;');
  expect(editorRequests).toBe(1);
  await expect(source.getByRole('status')).toHaveText('只读 · v1');
  await source.locator('.monaco-editor .view-lines').click(); await page.keyboard.press('End'); await page.keyboard.insertText('SHOULD_NOT_CHANGE');
  await expect(source.locator('.monaco-editor .view-lines')).not.toContainText('SHOULD_NOT_CHANGE');
  await expect(source.getByRole('button', { name: '保存为新版本', exact: true })).toBeHidden();
  // Native handoff: the exact version goes to a native editor; no build, terminal or run controls exist here.
  const native = source.getByRole('region', { name: '原生编辑器交接', exact: true });
  await expect(native).toContainText('C# 编辑器');
  const [download] = await Promise.all([page.waitForEvent('download'), native.getByRole('button', { name: '下载此版本到原生编辑器', exact: true }).click()]);
  expect(download.suggestedFilename()).toBe('Facade.cs');
  await expect(source.getByRole('button', { name: /运行|编译|调试|终端/ })).toHaveCount(0);
  await source.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(source.getByRole('button', { name: '保存为新版本', exact: true })).toBeDisabled();
  await source.locator('.monaco-editor .view-lines').click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText('var width = 4d;');
  await expect(source.locator('.monaco-editor .view-lines')).toContainText('var width = 4d;');
  await page.keyboard.press('Control+s');
  expect(await projectArtifacts(page)).toHaveLength(1);
  await source.getByRole('button', { name: '保存为新版本', exact: true }).click();
  await expect(source).toBeHidden(); await expect(page.locator('.monaco-editor')).toHaveCount(0);
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const artifacts = await projectArtifacts(page);
  expect(artifacts).toHaveLength(2);
  const saved = artifacts.find(value => value.artifactId !== original.artifactId || value.version !== original.version)!;
  expect(saved.name).toBe('Facade.cs'); expect(saved.kind).toBe('code');
  expect(saved.parentRefs).toEqual([{ artifactId: original.artifactId, version: original.version }]);
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  expect(area.placements.map((value: { resourceRef: { resourceId: string } }) => value.resourceRef.resourceId)).toEqual([saved.artifactId]);
  expect(area.runRefs).toEqual([]);
  expect(await (await page.request.get(`/api/v1/artifacts/${original.artifactId}?version=${original.version}`)).json()).toEqual(snapshot);
  expect(runs).toBe(0); expect(errors).toEqual([]);
});

test('module source view keeps the native editor handoff for the pinned file', async ({ page }) => {
  let editorRequests = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/source-editor.js') editorRequests++; });
  await openScenarioProject(page, 'Module source handoff');
  const main = await uploadThroughBrowser(page, 'Main.cs', 'text/plain', Buffer.from('public class Facade {}\n'));
  const manifest = { kind: 'code_package', title: '脚本模块', entry: 'src/Main.cs', files: [{ path: 'src/Main.cs', artifactRef: { artifactId: main.artifactId, version: main.version } }], ports: [], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, effects: 'writes_host' };
  const created = await authenticatedMutation(page, `/api/v1/projects/${await currentProjectId(page)}/design-modules`, 'POST', { manifest });
  expect(created.ok(), await created.text()).toBeTruthy();
  const module = (await created.json()).module;
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('脚本编排');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await page.getByRole('button', { name: '模块库', exact: true }).click();
  await page.getByLabel('模块版本', { exact: true }).selectOption(JSON.stringify([module.moduleId, 1]));
  expect(editorRequests).toBe(0);
  await page.getByText('来源文件 · 1', { exact: true }).click();
  const region = page.getByRole('region', { name: '模块源码', exact: true });
  await expect(region.locator('.monaco-editor .view-lines')).toContainText('public class Facade');
  const native = region.getByRole('region', { name: '原生编辑器交接', exact: true });
  await expect(native).toContainText('C# 编辑器');
  await expect(native).toContainText('发布为新的模块版本');
  const [download] = await Promise.all([page.waitForEvent('download'), native.getByRole('button', { name: '下载此版本到原生编辑器', exact: true }).click()]);
  expect(download.suggestedFilename()).toBe('Main.cs');
  expect(editorRequests).toBe(1);
});
