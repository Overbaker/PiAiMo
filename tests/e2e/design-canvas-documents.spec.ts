// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { deviceButton, authenticatedMutation, canvasMenu, cardMenu, details, nameMark, openScenarioProject, openTaskDrawer, removeCard, selectCard, submitIntent, uploadThroughBrowser, useAsInput, currentProjectId } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';
import type { Locator, Page } from '@playwright/test';
import type { CanvasTaskArea } from '@aimo/contracts';
import { dockReferenceNames, openDockReferences, connectDocumentDevice, connectRelatedDocumentDevice, openCandidatePool, placeCandidateDocument, twoPagePdf, workspace } from './canvas-helpers.js';

const cardNamed = (page: Page, name: string): Locator => page.locator('.design-resource-card').filter({ hasText: name });
const referencePills = async (page: Page) => (await openDockReferences(page)).getByRole('listitem');

/** Opens the file disclosure; candidate discovery stays behind 添加文件. */
async function toggleTaskFiles(page: Page, count: number): Promise<Locator> {
  const drawer = await openTaskDrawer(page);
  const files = drawer.locator('.design-task-scope');
  if (await files.getAttribute('open') === null) await files.locator('summary').click();
  await expect(files.locator('summary')).toHaveText(`任务文件 · ${count}`);
  return drawer;
}

async function closeTaskDrawer(page: Page): Promise<void> {
  const drawer = page.getByRole('complementary', { name: '任务与文件' });
  if (await drawer.isVisible()) await drawer.getByRole('button', { name: '收起任务面板', exact: true }).click();
  await expect(drawer).toBeHidden();
}

async function placeDocument(page: Page, _count: number, name: string): Promise<void> {
  await placeCandidateDocument(page, name);
  await expect(cardNamed(page, name)).toBeVisible();
}

async function submitAccepted(page: Page, text: string): Promise<any> {
  const action = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
  await submitIntent(page, text);
  return (await action).json();
}

/** A visible spot where the canvas pane itself receives pointer input (no card, drawer, dock or toolbar above it). */
async function emptyCanvasPoint(page: Page): Promise<{ x: number; y: number }> {
  await expect(page.locator('.stitch-transition-overlay')).toHaveCount(0);
  const point = await page.evaluate(() => {
    for (let y = 120; y < innerHeight - 220; y += 30) for (let x = 40; x < innerWidth - 40; x += 30) if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y };
    return null;
  });
  expect(point).not.toBeNull(); return point!;
}

async function newTaskArea(page: Page, name: string): Promise<void> {
  await canvasMenu(page, '新建任务区…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill(name); await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
}

async function choosePreference(page: Page, label: string): Promise<void> {
  const settings = page.locator('.design-task-settings');
  if (await settings.getAttribute('open') === null) await settings.locator('summary').click();
  await settings.getByLabel('任务执行方式', { exact: true }).selectOption({ label });
  await settings.locator('summary').click();
}

test('task, object and global settings preserve workspace state at desktop and compact sizes', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 }); await workspace(page, 'Settings hierarchy', true);
  await choosePreference(page, '使用 C#');
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
  await useAsInput(page, cardNamed(page, '场地参考.png'));
  const accepted = await submitAccepted(page, '[E2E:progress-claim] 保留设置状态'), runId = accepted.receipt.runId;
  const drawer = await openTaskDrawer(page);
  await expect(drawer.locator('.design-task-actions')).toBeVisible({ timeout: 15000 });
  expect((await (await page.request.get(`/api/v1/runs/${runId}`)).json()).frozenInput.preference).toBe('csharp');
  await closeTaskDrawer(page);
  await page.getByLabel('设计意图', { exact: true }).fill('尚未提交的后续调整');
  await selectCard(cardNamed(page, '场地参考.png'));
  await expect(details(page)).toContainText('不可变版本 v1');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector<HTMLElement>('.design-workspace')!.scrollWidth <= document.querySelector<HTMLElement>('.design-workspace')!.clientWidth)).toBe(true);
  // Device management is the status-bar popover: the draft, references and the pending decision stay in place.
  await deviceButton(page).click();
  const devices = page.getByRole('dialog', { name: '我的设备' }); await expect(devices).toBeVisible();
  await expect(page.locator('.conversation-panel')).toHaveCount(0);
  await expect(page.getByLabel('设计意图', { exact: true })).toHaveValue('尚未提交的后续调整');
  await expect(await referencePills(page)).toHaveCount(1); await expect(page.locator('.status-pending')).toHaveText('1 项待决定');
  await page.keyboard.press('Escape'); await expect(devices).toBeHidden();
  await openTaskDrawer(page); await expect(page.locator('.design-task-actions')).toBeVisible(); await closeTaskDrawer(page);
  await page.reload();
  expect(await page.getByLabel('任务执行方式', { exact: true }).inputValue()).toBe('csharp');
  await expect(page.getByLabel('设计意图', { exact: true })).toHaveValue('尚未提交的后续调整');
  // D3 restores this turn's frozen references after refresh.
  await expect(await referencePills(page)).toHaveCount(1); await expect(await dockReferenceNames(page)).toContainText('场地参考.png');
  await openTaskDrawer(page); await expect(page.locator('.design-task-actions')).toBeVisible();
  await page.setViewportSize({ width: 800, height: 600 });
  await expect(page.getByLabel('设计意图', { exact: true })).toBeVisible(); await expect(deviceButton(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector<HTMLElement>('.design-workspace')!.scrollWidth <= document.querySelector<HTMLElement>('.design-workspace')!.clientWidth)).toBe(true);
  const decision = page.locator('.design-task-actions'); await decision.getByRole('group', { name: '确认是否继续核验' }).getByRole('button', { name: '继续核验', exact: true }).click();
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).phase).toBe('terminal');
  // Device management stays reachable at compact sizes through the canvas menu, which opens the same popover.
  await closeTaskDrawer(page); await canvasMenu(page, '我的设备…'); await expect(page.getByRole('dialog', { name: '我的设备' })).toBeVisible();
});

test('authorized document browser filters stable same-name identities without granting task authority', async ({ page }) => {
  await workspace(page, 'Document browser');
  const first = await connectDocumentDevice(page, 2, false, 'Studio A', ['Massing', 'Massing']);
  const second = await connectDocumentDevice(page, 1, false, 'Studio B', ['Massing']);
  const unsaved = await connectDocumentDevice(page, 1, false, 'Studio C', ['Untitled']);
  try {
    const originalArea = await page.getByLabel('当前任务区').inputValue(), drawer = await toggleTaskFiles(page, 0);
    const candidates = (await openCandidatePool(page)).locator('.design-scope-candidate');
    await expect(candidates).toHaveCount(4);
    const labels = await candidates.evaluateAll(rows => rows.map(row => row.getAttribute('title')!)); expect(new Set(labels).size).toBe(4);
    expect(labels.filter(label => label.startsWith('Massing'))).toHaveLength(3);
    await drawer.getByLabel('搜索实时文档', { exact: true }).fill('未保存'); await expect(candidates).toHaveCount(1); await expect(candidates).toHaveAttribute('title', /Studio C/);
    await drawer.getByLabel('搜索实时文档', { exact: true }).fill('');
    await drawer.getByLabel('文档范围筛选', { exact: true }).selectOption(`device:${second.deviceId}`); await expect(candidates).toHaveCount(1); await expect(candidates).toHaveAttribute('title', /Studio B/);
    await drawer.getByLabel('文档范围筛选', { exact: true }).selectOption('project');
    await candidates.nth(1).locator('..').getByRole('button', { name: '文件操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '放到画布（不加入）', exact: true }).click();
    await expect(drawer.getByText('任务文件 · 0', { exact: true })).toBeVisible();
    // Placing a card grants no task authority: no entry gained a role (the candidate pool still offers 「加入为只读」 on every candidate).
    await expect(drawer.getByLabel(/ · 用途$/)).toHaveCount(0);
    const area = await (await page.request.get(`/api/v1/task-areas/${originalArea}`)).json();
    expect(area.discussionRefs).toEqual([]); expect(area.runRefs).toEqual([]);
    expect(area.placements[0].resourceRef.target).toEqual(first.targets[1]);
    await newTaskArea(page, '新任务区');
    await expect(page.getByLabel('当前任务区')).not.toHaveValue(originalArea);
    const other = await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json();
    expect(other.placements).toEqual([]); expect(other.discussionRefs).toEqual([]);
    await page.getByLabel('当前任务区').selectOption(originalArea);
    first.socket.terminate(); await expect.poll(async () => (await (await page.request.get('/api/v1/devices')).json()).devices.find((value: any) => value.deviceId === first.deviceId)?.connectionState).toBe('offline');
    const retained = await (await page.request.get(`/api/v1/task-areas/${originalArea}`)).json();
    expect(retained.placements[0].resourceRef.target).toEqual(first.targets[1]); expect(retained.discussionRefs).toEqual([]);
  } finally { first.socket.terminate(); second.socket.terminate(); unsaved.socket.terminate(); }
});

test('live GH card derives its device and evidenced Rhino output while inspection grants no scope', async ({ page }) => {
  await workspace(page, 'Live document cards'); const connection = await connectRelatedDocumentDevice(page);
  try {
    await placeDocument(page, 0, 'Facade.gh'); await closeTaskDrawer(page);
    const card = cardNamed(page, 'Facade.gh'); await selectCard(card);
    const properties = details(page);
    await expect(properties).toContainText('Grasshopper · GhDocument'); await expect(properties).toContainText('GH Workstation');
    await expect(properties).toContainText('任务用途 未加入任务');
    await expect(properties).toContainText(`Rhino 输出 ${connection.rhinoDocumentId.slice(0, 8)} · 原生关联 · 待确认权限`);
    await expect(properties.getByRole('button', { name: '允许修改', exact: true })).toHaveCount(0);
    await expect(properties.getByRole('button', { name: '确认 Rhino 输出', exact: true })).toHaveCount(0);
    const areaId = await page.getByLabel('当前任务区').inputValue();
    expect((await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()).discussionRefs).toEqual([]);
    await removeCard(page, card); await expect(card).toHaveCount(0);
    await placeDocument(page, 0, 'Facade.gh');
    expect((await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()).discussionRefs).toEqual([]);
    expect(connection.executionSubmissions()).toBe(0);
  } finally { connection.socket.terminate(); }
});

test('lost native document receipts recover after reload with the original request and task area', async ({ page }) => {
  await workspace(page, 'Document recovery'); const connection = await connectRelatedDocumentDevice(page);
  try {
    const originArea = await page.getByLabel('当前任务区').inputValue();
    await placeDocument(page, 0, 'Facade.gh'); await closeTaskDrawer(page); 
    await selectCard(cardNamed(page, 'Facade.gh'));
    let drop = true; const requests: unknown[] = [];
    await page.route('**/api/v1/projects/*/document-actions', async route => {
      requests.push(route.request().postDataJSON());
      const response = await route.fetch();
      if (drop) { drop = false; expect(response.status()).toBe(200); await route.abort('failed'); }
      else await route.fulfill({ response });
    });
    await details(page).getByLabel('实时文档操作').getByRole('button', { name: '新建 GH 文档', exact: true }).click();
    let drawer = await openTaskDrawer(page);
    await expect(drawer.getByRole('button', { name: '核查文档操作', exact: true })).toBeEnabled();
    expect(connection.created).toHaveLength(1);
    await newTaskArea(page, '另一任务区');
    await expect(page.getByLabel('当前任务区')).not.toHaveValue(originArea);
    const otherArea = await page.getByLabel('当前任务区').inputValue();
    await page.reload(); await expect(page.getByLabel('当前任务区')).toHaveValue(otherArea);
    drawer = await openTaskDrawer(page);
    await expect(drawer.getByText('任务文件 · 0', { exact: true })).toBeVisible();
    await expect(drawer.getByRole('button', { name: '核查文档操作', exact: true })).toHaveCount(0);
    await page.getByLabel('当前任务区').selectOption(originArea);
    drawer = await openTaskDrawer(page);
    await drawer.getByRole('button', { name: '核查文档操作', exact: true }).click();
    await expect(cardNamed(page, '新建方案 1.gh')).toBeVisible();
    await expect(drawer.getByRole('button', { name: '核查文档操作', exact: true })).toHaveCount(0);
    expect(requests).toHaveLength(2); expect(requests[1]).toEqual(requests[0]);
    expect(connection.created).toHaveLength(1); expect(connection.executionSubmissions()).toBe(1);
    const other = await (await page.request.get(`/api/v1/task-areas/${otherArea}`)).json();
    expect(other.placements).toHaveLength(0);
  } finally { connection.socket.terminate(); }
});

test('GH snapshot card captures exact native source and publishes a new cloud version without replacing the document', async ({ page }) => {
  await workspace(page, 'Native snapshot publication'); const connection = await connectRelatedDocumentDevice(page, true, true);
  try {
    const areaId = await page.getByLabel('当前任务区').inputValue();
    await placeDocument(page, 0, 'Facade.gh'); await closeTaskDrawer(page); 
    const card = cardNamed(page, 'Facade.gh'); await selectCard(card);
    const actions = details(page).getByLabel('实时文档操作');
    await expect(actions.getByRole('button', { name: '另存为', exact: true })).toBeDisabled();
    await expect(actions.getByLabel('输出文件名')).toBeEnabled();
    const projectId = await currentProjectId(page);
    const capture = async (name: string) => {
      await actions.getByLabel('输出文件名').fill(name);
      const result = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/document-actions'));
      await actions.getByRole('button', { name: '导出原生快照', exact: true }).click();
      const response = await result; expect(response.status()).toBe(200); const receipt = await response.json();
      expect(receipt.action).toBe('snapshot'); expect(receipt.sourceTarget).toEqual(connection.grasshopper);
      await expect(actions).toContainText('原生定义快照已保存到项目');
      return { receipt, ref: receipt.artifactRefs[0] };
    };
    const first = await capture('first-snapshot.gh');
    let dropCreation = true; const creations: unknown[] = [];
    await page.route('**/api/v1/projects/*/native-modules', async route => {
      creations.push(route.request().postDataJSON()); const response = await route.fetch();
      if (dropCreation) { dropCreation = false; expect(response.status()).toBe(200); await route.abort('failed'); }
      else await route.fulfill({ response });
    });
    await actions.getByRole('button', { name: '保存为原生模块', exact: true }).click();
    await page.getByRole('dialog').getByLabel('模块名称', { exact: true }).fill('Native facade');
    await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
    let drawer = await openTaskDrawer(page);
    await expect(drawer.getByRole('button', { name: '核查模块创建', exact: true })).toBeEnabled();
    await page.reload(); drawer = await openTaskDrawer(page); await drawer.getByRole('button', { name: '核查模块创建', exact: true }).click();
    await expect(drawer.getByRole('button', { name: '核查模块创建', exact: true })).toHaveCount(0);
    expect(creations).toHaveLength(2); expect(creations[1]).toEqual(creations[0]);
    const listed = await (await page.request.get(`/api/v1/projects/${projectId}/design-modules`)).json();
    expect(listed.modules).toHaveLength(1);
    const module = await (await page.request.get(`/api/v1/design-modules/${listed.modules[0].moduleId}`)).json();
    expect(module.version.manifest.environment.runtimeVersion).toBe('unverified');

    await closeTaskDrawer(page);
    await canvasMenu(page, '新建工作流…');
    await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('Native return workflow'); await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
    await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText('Native return workflow');
    await page.getByRole('button', { name: '模块库', exact: true }).click();
    await page.getByLabel('模块版本', { exact: true }).selectOption(JSON.stringify([module.module.moduleId, 1]));
    await page.getByRole('button', { name: '加入模块', exact: true }).click(); await expect(page.locator('.react-flow__node')).toHaveCount(1);
    let drop = true; const publications: any[] = [];
    await page.route('**/api/v1/design-modules/*/native-returns', async route => {
      publications.push(route.request().postDataJSON()); const response = await route.fetch();
      if (drop) { drop = false; expect(response.status()).toBe(200); await route.abort('failed'); }
      else await route.fulfill({ response });
    });
    await page.getByRole('button', { name: '发布原生修改', exact: true }).click();
    await expect(page.getByRole('region', { name: '发布原生修改', exact: true })).toContainText('连接暂时中断');
    expect(connection.executionSubmissions()).toBe(2);
    await page.reload(); 
    await cardMenu(page, cardNamed(page, 'Native return workflow'), '进入流程');
    await page.getByRole('button', { name: '模块库', exact: true }).click();
    await page.getByLabel('模块版本', { exact: true }).selectOption(JSON.stringify([module.module.moduleId, 1]));
    await page.getByRole('button', { name: '发布原生修改', exact: true }).click();
    await expect(page.getByRole('region', { name: '发布原生修改', exact: true })).toContainText('已保存云端 v2');
    expect(publications).toHaveLength(2); expect(publications[1]).toEqual(publications[0]);
    const latest = await (await page.request.get(`/api/v1/design-modules/${module.module.moduleId}`)).json();
    expect(latest.module.versions).toEqual([1, 2]); expect(latest.version.manifest.files[0].artifactRef).toEqual(publications[0].snapshotRef);
    expect((await (await page.request.get(`/api/v1/design-modules/${module.module.moduleId}/versions/1`)).json()).manifest.files[0].artifactRef).toEqual(first.ref);
    const workflows = await (await page.request.get(`/api/v1/projects/${projectId}/design-workflows`)).json();
    const flow = await (await page.request.get(`/api/v1/design-workflows/${workflows.workflows[0].workflowId}`)).json();
    expect(flow.draft.nodes[0].moduleRef.version).toBe(1);
    // Return to the task area's root canvas through the hierarchy breadcrumb.
    const areaTitle = await page.getByLabel('当前任务区').locator('option:checked').textContent();
    await page.getByRole('navigation', { name: '画布层级' }).getByRole('button', { name: areaTitle!, exact: true }).click();
    expect(connection.created).toHaveLength(0); expect(connection.executionSubmissions()).toBe(2);
    await expect(card).toBeVisible(); await expect(page.getByLabel('当前任务区')).toHaveValue(areaId);
    await expect((await openTaskDrawer(page)).getByText('任务文件 · 0', { exact: true })).toBeVisible();
  } finally { connection.socket.terminate(); }
});

test('GH module step exact-opens the pinned version, recovers a lost open receipt from the task panel, binds it and lists steps still pinning the old version', async ({ page }) => {
  await workspace(page, 'Exact native open'); const connection = await connectRelatedDocumentDevice(page, true, false, true);
  try {
    await placeDocument(page, 0, 'Facade.gh'); await closeTaskDrawer(page);
    const card = cardNamed(page, 'Facade.gh'); await selectCard(card);
    const actions = details(page).getByLabel('实时文档操作');
    await actions.getByLabel('输出文件名').fill('facade-v1.gh');
    await actions.getByRole('button', { name: '导出原生快照', exact: true }).click();
    await expect(actions).toContainText('原生定义快照已保存到项目');
    await actions.getByRole('button', { name: '保存为原生模块', exact: true }).click();
    await page.getByRole('dialog').getByLabel('模块名称', { exact: true }).fill('Exact facade');
    await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
    await expect(actions).toContainText('已保存模块');
    const projectId = await currentProjectId(page);
    const moduleId = (await (await page.request.get(`/api/v1/projects/${projectId}/design-modules`)).json()).modules[0].moduleId;

    await canvasMenu(page, '新建工作流…');
    await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('Exact open workflow'); await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
    await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText('Exact open workflow');
    await page.getByRole('button', { name: '模块库', exact: true }).click();
    await page.getByLabel('模块版本', { exact: true }).selectOption(JSON.stringify([moduleId, 1]));
    // The entry is a real GH archive, so the archived public interface is verified, never solved.
    const library = page.getByRole('region', { name: 'Exact facade 原生模块' });
    await expect(library).toContainText('14 个公开参数');
    await expect(library.getByRole('list', { name: '公开参数' }).getByRole('listitem')).toHaveCount(14);
    await expect(library.getByRole('list', { name: '插件需求' })).toContainText('Bifocals');
    await page.getByRole('button', { name: '加入模块', exact: true }).click(); await expect(page.locator('.react-flow__node')).toHaveCount(1);
    await page.getByRole('button', { name: '模块库', exact: true }).click();
    const step = page.locator('.react-flow__node .design-resource-card').filter({ hasText: 'Exact facade' });
    await expect(step).toContainText('Grasshopper 定义 · v1');
    await expect(step).toContainText('14 个公开参数');

    // The open succeeds on the host but its receipt is lost on the way back to the browser.
    let drop = true; const requests: any[] = [];
    await page.route('**/api/v1/projects/*/document-actions', async route => {
      const body = route.request().postDataJSON(); if (body.action === 'open_exact') requests.push(body);
      const response = await route.fetch();
      if (drop && body.action === 'open_exact') { drop = false; expect(response.status()).toBe(200); await route.abort('failed'); }
      else await route.fulfill({ response });
    });
    await cardMenu(page, step, '精确打开…');
    const dialog = page.getByRole('dialog', { name: '精确打开 · Exact facade · v1' });
    await expect(dialog).toContainText('definition.gh · GH · 32,147 字节');
    await expect(dialog.getByLabel('目标 Grasshopper 宿主')).toContainText('GH Workstation · Grasshopper');
    await expect(dialog).toContainText('当前绑定：无');
    await expect(dialog).toContainText('不会解算、保存、关联本地文件路径、切换 GH 画布');
    // GH canvas focus cannot work (switching the GH canvas triggers a solve), so it is not offered.
    await expect(dialog.getByRole('button', { name: '在 GH 中聚焦', exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: '确认精确打开', exact: true }).click();
    await expect(dialog.getByRole('button', { name: '核查原请求', exact: true })).toBeVisible();
    expect(connection.exactOpens).toHaveLength(1);
    expect(connection.exactOpens[0].target).toEqual(connection.ghHost);
    expect(connection.exactOpens[0].parameters.ExpectedContentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    await dialog.getByRole('button', { name: '取消', exact: true }).click(); await expect(dialog).toBeHidden();

    // Recovered from the task panel with the original request: remembered for binding without a second open.
    const drawer = await openTaskDrawer(page);
    await drawer.getByRole('button', { name: '核查文档操作', exact: true }).click();
    await expect(drawer.getByRole('button', { name: '核查文档操作', exact: true })).toHaveCount(0);
    expect(requests).toHaveLength(2); expect(requests[1]).toEqual(requests[0]);
    expect(connection.exactOpens).toHaveLength(1);
    await closeTaskDrawer(page);
    await page.unroute('**/api/v1/projects/*/document-actions');

    await step.locator('header').click();
    const dock = page.getByRole('complementary', { name: 'Exact facade 模块详情' });
    await expect(dock).toContainText('尚未绑定');
    await expect(dock).toContainText('最近一次精确打开');
    await dock.getByRole('button', { name: '绑定最近打开的文档…', exact: true }).click();
    await page.getByRole('dialog', { name: '绑定原生文档' }).getByRole('button', { name: '绑定', exact: true }).click();
    await expect(dock).toContainText('已绑定：可在 Grasshopper 中修改');
    const openedDocument = connection.exactOpens[0].documentId as string;
    await expect(dock).toContainText(new RegExp(`已绑定设备 ${connection.deviceId} 上的文档 ${openedDocument.slice(0, 8)} · 第 1 代`));
    await expect(dock).not.toContainText('最近一次精确打开');
    const binding = await (await page.request.get(`/api/v1/design-modules/${moduleId}/versions/1/native-binding`)).json();
    expect(binding.documentId).toBe(openedDocument.toLowerCase());
    expect(binding.openExecutionId).toBe(connection.exactOpens[0].executionId);

    // A change made in GH returns as a new version; the step stays pinned and the impact lists it.
    connection.edit(openedDocument);
    await dock.getByRole('button', { name: '发布原生修改', exact: true }).click();
    await expect(dock.getByRole('region', { name: '发布原生修改', exact: true })).toContainText('已保存云端 v2');
    await expect(step).toContainText('新版本 v2');
    await expect(dock).toContainText('新版本 v2 已发布；此处仍固定引用 v1');
    const impact = dock.getByRole('region', { name: '新版本影响' });
    await expect(impact).toContainText('1 个步骤仍固定旧版本');
    const pin = impact.getByRole('list', { name: '仍固定旧版本的步骤' }).getByRole('listitem');
    await expect(pin).toHaveCount(1);
    await expect(pin).toContainText('Exact facade · v1');
    await expect(pin).toContainText('Exact open workflow');
    const workflows = await (await page.request.get(`/api/v1/projects/${projectId}/design-workflows`)).json();
    const flow = await (await page.request.get(`/api/v1/design-workflows/${workflows.workflows[0].workflowId}`)).json();
    expect(flow.draft.nodes[0].moduleRef.version).toBe(1);
    await pin.getByRole('button', { name: /^定位 / }).click();
    await expect(page).toHaveURL(new RegExp(encodeURIComponent(flow.draft.nodes[0].instanceId)));
    await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText('Exact open workflow');
    await expect(page.getByRole('complementary', { name: 'Exact facade 模块详情' })).toBeVisible();
  } finally { connection.socket.terminate(); }
});

test('document actions expose observed capabilities and add a new GH identity only after the host receipt', async ({ page }) => {
  await workspace(page, 'Document lifecycle'); const connection = await connectRelatedDocumentDevice(page);
  try {
    await placeDocument(page, 0, 'Facade.gh');
    await placeCandidateDocument(page, 'Massing.3dm');
    await expect(cardNamed(page, 'Massing.3dm')).toBeVisible(); await closeTaskDrawer(page); 
    const ghCard = cardNamed(page, 'Facade.gh'); await selectCard(ghCard);
    const properties = details(page), lifecycle = properties.getByLabel('实时文档操作');
    await expect(lifecycle.getByRole('button', { name: '新建 GH 文档', exact: true })).toBeEnabled();
    await expect(lifecycle.getByRole('button', { name: '导出原生快照', exact: true })).toBeDisabled();
    await expect(lifecycle).toContainText('仅有这一份 GH 文档时不会在运行中关闭自身');
    await expect(lifecycle.getByRole('button', { name: '关闭实时文档', exact: true })).toBeDisabled();
    await lifecycle.getByRole('button', { name: '新建 GH 文档', exact: true }).click();
    await expect(lifecycle).toContainText('宿主已确认操作，并返回了新的精确文档身份。');
    const createdCard = cardNamed(page, '新建方案 1.gh'); await expect(createdCard).toBeVisible();
    expect(connection.created).toHaveLength(1); expect(connection.executionSubmissions()).toBe(1);
    const projectId = await currentProjectId(page), activeAreaId = await page.getByLabel('当前任务区').inputValue();
    const areas = await (await page.request.get(`/api/v1/projects/${projectId}/task-areas`)).json();
    const active = areas.areas.find((value: { areaId: string }) => value.areaId === activeAreaId);
    expect(active.placements.some((value: { resourceRef: { target?: unknown } }) => JSON.stringify(value.resourceRef.target) === JSON.stringify(connection.created[0]))).toBe(true);

    await selectCard(createdCard); const createdActions = properties.getByLabel('实时文档操作');
    await createdActions.getByLabel('输出文件名').fill('variant-copy.gh'); await createdActions.getByRole('button', { name: '另存为', exact: true }).click();
    await expect(createdActions).toContainText('宿主已确认另存，项目副本已由 Connector 回传。');
    await expect(createdActions.getByLabel('选择要打开的项目文件')).toContainText('variant-copy.gh');
    // This fixture is a pre-9.4 plugin: the Cloud falls back to the legacy save-as it advertises.
    expect(connection.saves).toEqual([{ name: 'gh_save_document_as', version: '1.0.0', parameters: { Path: 'aimo-managed-output' } }]);
    const savedOption = createdActions.getByLabel('选择要打开的项目文件').locator('option').filter({ hasText: 'variant-copy.gh' });
    await createdActions.getByLabel('选择要打开的项目文件').selectOption(await savedOption.getAttribute('value') ?? '');
    await createdActions.getByRole('button', { name: '在宿主中打开', exact: true }).click();
    await expect(cardNamed(page, '新建方案 2.gh')).toBeVisible();
    expect(connection.executionSubmissions()).toBe(3);

    await selectCard(ghCard); const closeActions = properties.getByLabel('实时文档操作'); await expect(closeActions.getByRole('button', { name: '关闭实时文档', exact: true })).toBeEnabled();
    await closeActions.getByRole('button', { name: '关闭实时文档', exact: true }).click(); await expect(closeActions).toContainText('宿主已确认关闭；画布卡片仍保留为历史入口。');
    await expect(ghCard).toBeVisible(); await expect(closeActions).toContainText('设备离线或文档已关闭；保留卡片身份'); expect(connection.executionSubmissions()).toBe(4);

    const beforeUnavailable = connection.executionSubmissions();
    const rhinoCard = cardNamed(page, 'Massing.3dm'); await selectCard(rhinoCard);
    await expect(properties.getByLabel('实时文档操作')).toContainText('当前目录未提供 new_document；不会显示假成功。');
    await expect(properties.getByRole('button', { name: '新建 Rhino 文档', exact: true })).toBeDisabled();
    expect(connection.executionSubmissions()).toBe(beforeUnavailable);
  } finally { connection.socket.terminate(); }
});

test('save-as uses the merged gh_save_document@1.1.0 when the host advertises it (host-integration 9.4)', async ({ page }) => {
  await workspace(page, 'Merged document save'); const connection = await connectRelatedDocumentDevice(page, false, false, false, false, true);
  try {
    await placeDocument(page, 0, 'Facade.gh');
    const properties = details(page); await selectCard(cardNamed(page, 'Facade.gh'));
    await properties.getByLabel('实时文档操作').getByRole('button', { name: '新建 GH 文档', exact: true }).click();
    const createdCard = cardNamed(page, '新建方案 1.gh'); await expect(createdCard).toBeVisible();
    await selectCard(createdCard); const actions = properties.getByLabel('实时文档操作');
    await actions.getByLabel('输出文件名').fill('merged-copy.gh'); await actions.getByRole('button', { name: '另存为', exact: true }).click();
    await expect(actions).toContainText('宿主已确认另存，项目副本已由 Connector 回传。');
    await expect(actions.getByLabel('选择要打开的项目文件')).toContainText('merged-copy.gh');
    expect(connection.saves).toEqual([{ name: 'gh_save_document', version: '1.1.0', parameters: { Path: 'aimo-managed-output' } }]);
  } finally { connection.socket.terminate(); }
});

test('resource actions keep card, task, host and trash meanings separate while an accepted task stays frozen', async ({ page }) => {
  await workspace(page, 'Resource meanings', true); 
  let card = cardNamed(page, '场地参考.png');
  await useAsInput(page, card);
  const accepted = await submitAccepted(page, '[E2E:preview-hold] 使用不可变场地图继续设计'), runId = accepted.receipt.runId;
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).phase).toBe('waiting_input');
  const frozen = (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).frozenInput;
  await expect(page.locator('.aimo-dock-ref-count')).toHaveCount(0);
  await useAsInput(page, card); // A new draft reference; the accepted input remains frozen.
  await selectCard(card); const properties = details(page);
  await properties.getByRole('button', { name: '重命名', exact: true }).click(); await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('场地基准图'); await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  card = cardNamed(page, '场地基准图'); await expect(card).toBeVisible(); await selectCard(card);
  await properties.getByRole('button', { name: '创建项目副本', exact: true }).click(); await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('场地基准图副本'); await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await expect(properties).toContainText('已创建保留来源的项目副本');
  const projectId = await currentProjectId(page), areaId = await page.getByLabel('当前任务区').inputValue();
  let graph = await (await page.request.get(`/api/v1/projects/${projectId}/design-resources`)).json(); const original = graph.resources.find((value: { title: string }) => value.title === '场地基准图'), copy = graph.resources.find((value: { title: string }) => value.title === '场地基准图副本');
  expect(copy.sourceResourceId).toBe(original.resourceId); expect(copy.artifactRef).toEqual(original.artifactRef);
  await properties.getByRole('button', { name: '移入项目回收站', exact: true }).click(); await expect(properties).toContainText('位于项目回收站');
  expect((await (await page.request.get(`/api/v1/runs/${runId}`)).json()).frozenInput).toEqual(frozen); await expect(await referencePills(page)).toHaveCount(1); await expect(card).toBeVisible();
  const artifactResponse = await page.request.get(`/api/v1/artifacts/${original.artifactRef.artifactId}?version=${original.artifactRef.version}`); expect(artifactResponse.status()).toBe(200);
  await card.getByRole('checkbox', { name: '移出引用', exact: true }).click(); await expect(page.locator('.aimo-dock-ref-count')).toHaveCount(0); await expect(card).toBeVisible();
  expect((await (await page.request.get(`/api/v1/runs/${runId}`)).json()).frozenInput).toEqual(frozen);
  await canvasMenu(page, '从资料库添加…'); const library = page.getByRole('complementary', { name: '项目资料库' });
  await expect(library.getByText('场地基准图副本', { exact: true })).toBeVisible(); await expect(library.getByText('场地基准图', { exact: true })).toHaveCount(0);
  await library.getByRole('button', { name: /^回收站/ }).click(); const trashed = library.locator('.design-library-card').filter({ hasText: '场地基准图' }); await expect(trashed).toBeVisible();
  await trashed.getByRole('button', { name: '恢复', exact: true }).click(); await expect(trashed).toHaveCount(0);
  graph = await (await page.request.get(`/api/v1/projects/${projectId}/design-resources`)).json(); expect(graph.resources.find((value: { resourceId: string }) => value.resourceId === original.resourceId).trashedAt).toBeUndefined();
  await library.getByRole('button', { name: '关闭资料库', exact: true }).click(); await removeCard(page, card); await expect(card).toHaveCount(0);
  expect((await (await page.request.get(`/api/v1/runs/${runId}`)).json()).frozenInput).toEqual(frozen); expect((await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()).placements.some((value: { resourceRef: { resourceId: string } }) => value.resourceRef.resourceId === original.resourceId)).toBe(false);
  await canvasMenu(page, '从资料库添加…'); await library.getByRole('button', { name: /^当前资源/ }).click(); await expect(library.getByText('场地基准图', { exact: true })).toBeVisible();
  const drawer = await openTaskDrawer(page);
  await drawer.locator('.design-task-row').getByRole('button', { name: '取消任务', exact: true }).click(); await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).outcome).toBe('cancelled');
});

test('without a configured intent advisor no advice controls are offered and the deterministic canvas journey works', async ({ page }) => {
  // This deployment configures no intent advisor, so its toggle and 「获取操作建议」 are hidden rather than shown dead.
  await workspace(page, 'Optional advice', true);
  const drawer = await openTaskDrawer(page);
  await page.getByText('项目设置', { exact: true }).click(); await expect(page.getByLabel('任务执行方式')).toBeVisible();
  await expect(drawer.getByLabel('任务执行方式')).toHaveCount(0);
  await expect(drawer.getByLabel('实验性操作建议（默认关闭）')).toHaveCount(0);
  await closeTaskDrawer(page);
  await page.getByLabel('设计意图', { exact: true }).fill('[E2E:preview-hold] 使用场地图生成概念方案');
  await expect(page.getByRole('region', { name: '可选操作建议' })).toHaveCount(0); await expect(page.getByRole('button', { name: '获取操作建议', exact: true })).toHaveCount(0);
  await useAsInput(page, cardNamed(page, '场地参考.png'));
  const accepted = await submitAccepted(page, '[E2E:preview-hold] 使用场地图生成概念方案'), runId = accepted.receipt.runId; await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).phase).toBe('waiting_input');
  expect((await (await page.request.get(`/api/v1/runs/${runId}`)).json()).frozenInput.inputArtifactRefs).toHaveLength(1);
  await (await openTaskDrawer(page)).locator('.design-task-row').getByRole('button', { name: '取消任务', exact: true }).click(); await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).outcome).toBe('cancelled');
});

test('PDF page, rotation and zoom preserve a source-page region without migrating annotations', async ({ page }) => {
  await openScenarioProject(page, 'PDF visual regions'); const artifact = await uploadThroughBrowser(page, '两页场地图.pdf', 'application/pdf', twoPagePdf()); await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href); await expect(page.getByRole('region', { name: '分层设计画布' })).toBeVisible();
  const card = cardNamed(page, '两页场地图.pdf'); await expect(card.locator('img')).toBeVisible(); await selectCard(card);
  const controls = details(page).getByRole('navigation', { name: '页面与方向' }); await expect(controls).toContainText('第 1 / 2 页');
  await controls.getByRole('button', { name: '下一页', exact: true }).click(); await expect(controls).toContainText('第 2 / 2 页'); await expect(card.locator('img')).toBeVisible();
  await controls.getByRole('button', { name: /旋转/ }).click(); await expect(controls.getByRole('button', { name: '旋转 90°', exact: true })).toBeVisible();
  // Deselect on empty canvas next to the card, then zoom out.
  const cardBox = await card.boundingBox(); expect(cardBox).not.toBeNull();
  await page.mouse.click(cardBox!.x + cardBox!.width + 60, cardBox!.y + 10); await expect(details(page)).toHaveCount(0);
  await page.locator('.react-flow__controls-zoomout').click(); await page.locator('.react-flow__controls-zoomout').click();
  await cardMenu(page, card, '标注修改位置'); const frame = card.locator('.design-preview-frame'), box = await frame.boundingBox(); expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width * .35, box!.y + box!.height * .3); await page.mouse.down(); await page.mouse.move(box!.x + box!.width * .65, box!.y + box!.height * .7, { steps: 6 }); await page.mouse.up();
  await nameMark(card, '这一片区域退台处理', '区域标注内容');
  await expect((await referencePills(page)).filter({ hasText: '两页场地图.pdf' })).toHaveAttribute('title', '两页场地图.pdf · v1');
  await expect.poll(async () => (await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json()).draft.references[0]?.pageId).toBe('page-2');
  const projectId = await currentProjectId(page), project = await (await page.request.get(`/api/v1/projects/${projectId}`)).json(), board = await (await page.request.get(`/api/v1/boards/${project.defaultBoardId}`)).json();
  expect(board.annotations).toHaveLength(1); expect(board.annotations[0].artifactRef).toEqual({ artifactId: artifact.artifactId, version: artifact.version }); expect(board.annotations[0].pageId).toBe('page-2'); expect(board.annotations[0].kind).toBe('stroke'); expect(board.annotations[0].points.length).toBe(5); expect(board.annotations[0].text).toBe('这一片区域退台处理');
  await controls.getByRole('button', { name: '上一页', exact: true }).click(); await expect(controls).toContainText('第 1 / 2 页');
  // The input follows the shown page (references follow what is shown); the mark stays on its source page.
  const areaId = await page.getByLabel('当前任务区').inputValue();
  await expect.poll(async () => (await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea).draft.references.map(value => value.pageId)).toEqual(['page-1']);
  await expect((await referencePills(page)).filter({ hasText: '两页场地图.pdf' })).toHaveText('两页场地图.pdf');
  const after = await (await page.request.get(`/api/v1/boards/${project.defaultBoardId}`)).json(); expect(after.annotations[0].pageId).toBe('page-2');
});

test('uploaded files can be related without manually creating resource records', async ({ page }) => {
  await openScenarioProject(page, 'Uploaded file relationships');
  const input = await uploadThroughBrowser(page, '输入图.png', 'image/png', scenarioPng('reference'));
  const output = await uploadThroughBrowser(page, '输出图.png', 'image/png', scenarioPng('revision-a'));
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
  await expect(page.getByRole('region', { name: '分层设计画布' })).toBeVisible();
  const find = page.getByRole('complementary', { name: '查找与关系' });
  await canvasMenu(page, '查找与关系…');
  await find.getByText('添加资料关系', { exact: true }).click();
  await expect(find.getByLabel('关系起点', { exact: true }).getByRole('option', { name: `输入图.png · v${input.version}`, exact: true })).toHaveCount(1);
  await find.getByLabel('关系起点', { exact: true }).selectOption(`upload:${input.artifactId}@${input.version}`);
  await find.getByLabel('关系终点', { exact: true }).selectOption(`upload:${output.artifactId}@${output.version}`);
  await find.getByLabel('资料关系用途', { exact: true }).selectOption('navigates_to');
  await find.getByRole('button', { name: '保存资料关系', exact: true }).click();
  await expect(page.locator('.design-edge-navigates_to')).toHaveCount(1);
  await expect(page.locator('.design-task-row')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.design-edge-navigates_to')).toHaveCount(1);
  await canvasMenu(page, '查找与关系…');
  await find.getByText('关系 · 1/1', { exact: true }).click();
  await expect(find.getByRole('list', { name: '关系列表', exact: true })).toContainText('输入图.png');
  await expect(find.getByRole('list', { name: '关系列表', exact: true })).toContainText('输出图.png');
  await find.getByText('关系 · 1/1', { exact: true }).click();
  await find.getByRole('button', { name: '关闭查找与关系', exact: true }).click();
  await page.locator('.react-flow__controls-fitview').click();
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const empty = await emptyCanvasPoint(page); await page.mouse.click(empty.x, empty.y);
  await expect(details(page)).toHaveCount(0);
  // Intent links start from any side of one card and end on any side of another; the purpose is confirmed before anything is saved.
  const sourceHandle = page.locator('.react-flow__node').filter({ hasText: '输出图.png' }).locator('.intent-handle.react-flow__handle-right');
  const targetHandle = page.locator('.react-flow__node').filter({ hasText: '输入图.png' }).locator('.intent-handle.react-flow__handle-left');
  const from = await sourceHandle.boundingBox(), to = await targetHandle.boundingBox();
  expect(from).not.toBeNull(); expect(to).not.toBeNull();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down(); await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 12 }); await page.mouse.up();
  // The decision gate is asked first; its answer (or an honest "could not suggest") is saved as an unconfirmed, dashed link.
  const editor = page.getByRole('dialog', { name: /^(确认连线|新连线)：/ });
  await expect(editor).toBeVisible(); await expect(page.locator('.intent-edge.is-suggested, .intent-edge.is-pending')).toHaveCount(1);
  await editor.getByRole('button', { name: '参考', exact: true }).click();
  await editor.getByRole('button', { name: '确认连线', exact: true }).click();
  await expect(page.locator('.intent-edge.is-confirmed')).toHaveCount(1); await expect(page.locator('.intent-edge.is-pending')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '连线用途：参考，编辑', exact: true })).toBeVisible();
  await canvasMenu(page, '查找与关系…');
  const search = find.getByRole('searchbox', { name: '搜索当前层级', exact: true });
  await search.fill('输入图');
  await expect(find.getByRole('list', { name: '画布搜索结果', exact: true }).getByRole('button')).toHaveCount(1);
  await search.press('Enter');
  await expect(details(page)).toContainText('输入图.png');
  await search.fill('没有这份资料');
  await expect(find.getByRole('region', { name: '查找画布对象', exact: true })).toContainText('0 个匹配对象');
  await search.press('Escape'); await expect(search).toHaveValue('');
  await expect(find.getByRole('list', { name: '画布搜索结果', exact: true })).toHaveCount(0);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await details(page).getByRole('button', { name: '复制版本链接', exact: true }).click();
  const fileLink = await page.evaluate(() => navigator.clipboard.readText());
  const fileDestination = JSON.parse(new URL(fileLink).searchParams.get('canvasResource')!);
  expect(fileDestination.resourceId).toBe(input.artifactId); expect(fileDestination.version).toBe(input.version);
  const linkedAreaId = await page.getByLabel('当前任务区').inputValue();
  const linkedArea = await (await page.request.get(`/api/v1/task-areas/${linkedAreaId}`)).json() as CanvasTaskArea;
  const linkedBoard = await (await page.request.get(`/api/v1/boards/${linkedArea.boardId}`)).json();
  const { areaId: _area, projectId: _project, boardId: _board, revision, boardRevision: _boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = linkedArea;
  const farPlacements = linkedArea.placements.map((placement, index) => ({ ...placement, position: { x: 8000 + index * 500, y: 8000 } }));
  const moved = await authenticatedMutation(page, `/api/v1/task-areas/${linkedAreaId}`, 'PATCH', { ...fields, placements: farPlacements, viewport: { x: 0, y: 0, zoom: 1 }, expectedRevision: revision, expectedBoardRevision: linkedBoard.revision });
  expect(moved.status()).toBe(200);
  await page.goto(fileLink);
  await expect(details(page)).toContainText('输入图.png');
  await expect(cardNamed(page, '输入图.png')).toBeInViewport();
  const afterLink = await (await page.request.get(`/api/v1/task-areas/${linkedAreaId}`)).json();
  expect(afterLink.placements).toEqual(farPlacements);
  await newTaskArea(page, '另一方案区');
  await expect(page.getByLabel('当前任务区')).not.toHaveValue(linkedAreaId);
  const otherAreaId = await page.getByLabel('当前任务区').inputValue();
  await page.goto(fileLink);
  await expect(page.getByLabel('当前任务区')).toHaveValue(linkedAreaId);
  await expect(details(page)).toContainText('输入图.png');
  const otherArea = await (await page.request.get(`/api/v1/task-areas/${otherAreaId}`)).json();
  expect(otherArea.placements).toEqual([]);
  await removeCard(page, cardNamed(page, '输入图.png'));
  await expect.poll(async () => (await (await page.request.get(`/api/v1/task-areas/${linkedAreaId}`)).json()).placements.length).toBe(1);
  const beforeRestore = await (await page.request.get(`/api/v1/task-areas/${linkedAreaId}`)).json();
  await page.goto(fileLink);
  await expect(details(page)).toContainText('输入图.png');
  await expect(cardNamed(page, '输入图.png')).toBeInViewport();
  const restored = await (await page.request.get(`/api/v1/task-areas/${linkedAreaId}`)).json();
  expect(restored.placements).toHaveLength(2);
  expect(restored.draft).toEqual(beforeRestore.draft); expect(restored.runRefs).toEqual(beforeRestore.runRefs);
  const inputPlacement = restored.placements.find((placement: { resourceRef: { resourceId: string } }) => placement.resourceRef.resourceId === input.artifactId);
  expect(inputPlacement.resourceRef.version).toBe(input.version);
  await page.reload();
  await expect(details(page)).toContainText('输入图.png');
  expect((await (await page.request.get(`/api/v1/task-areas/${linkedAreaId}`)).json()).placements).toHaveLength(2);
  await expect(page.locator('.design-task-row')).toHaveCount(0);
});

test('a copied empty-selection subworkflow link reopens the same published canvas', async ({ page }) => {
  await workspace(page, 'Subworkflow link');
  const projectId = await currentProjectId(page);
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  const create = async (title: string) => {
    const response = await authenticatedMutation(page, `/api/v1/projects/${projectId}/design-workflows`, 'POST', { title });
    expect(response.status()).toBe(200); return response.json();
  };
  const child = await create('固定版本子流程');
  const childUpdate = await authenticatedMutation(page, `/api/v1/design-workflows/${child.workflow.workflowId}`, 'PATCH', { expectedRevision: 0, title: '固定版本子流程', nodes: [{ instanceId: 'panel', kind: 'action', title: '面板分析 v1', ports: [] }], relations: [], publicPorts: [] });
  expect(childUpdate.status()).toBe(200);
  const published = await authenticatedMutation(page, `/api/v1/design-workflows/${child.workflow.workflowId}/versions`, 'POST', { expectedRevision: 1 });
  expect(published.status()).toBe(200);
  const parent = await create('父流程');
  const update = await authenticatedMutation(page, `/api/v1/design-workflows/${parent.workflow.workflowId}`, 'PATCH', { expectedRevision: 0, title: '父流程', nodes: ['east', 'west'].map(instanceId => ({ instanceId, kind: 'subworkflow', title: instanceId === 'east' ? '东立面' : '西立面', workflowRef: { workflowId: child.workflow.workflowId, version: 1 }, ports: [] })), relations: [], publicPorts: [] });
  expect(update.status()).toBe(200);
  const parentPublished = await authenticatedMutation(page, `/api/v1/design-workflows/${parent.workflow.workflowId}/versions`, 'POST', { expectedRevision: 1 });
  expect(parentPublished.status()).toBe(200);
  const url = new URL(page.url()); url.hash = new URLSearchParams({ project: projectId, board: area.boardId }).toString();
  url.searchParams.set('canvasResource', JSON.stringify({ projectId, boardId: area.boardId, resourceKind: 'workflow', resourceId: parent.workflow.workflowId, version: 1, instancePath: ['east'] })); url.searchParams.set('canvasEnter', '1');
  await page.goto(url.href);
  const hierarchy = page.getByRole('navigation', { name: '画布层级' });
  // The redesigned breadcrumb labels a published level as "<title> · v<n>" without the former "（只读）" suffix.
  await expect(hierarchy).toContainText('固定版本子流程 · v1');
  await expect(details(page)).toHaveCount(0);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await canvasMenu(page, '复制版本链接');
  await expect(page.locator('.design-toast')).toHaveText('已复制工作流链接');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(new URL(copied).searchParams.get('canvasEnter')).toBe('1');
  await page.goto(copied);
  await expect(hierarchy).toContainText('固定版本子流程 · v1');
  const childDraft = await authenticatedMutation(page, `/api/v1/design-workflows/${child.workflow.workflowId}`, 'PATCH', { expectedRevision: 1, title: '固定版本子流程', nodes: [{ instanceId: 'panel', kind: 'action', title: '面板分析 v2', ports: [] }], relations: [], publicPorts: [] });
  expect(childDraft.status()).toBe(200);
  const find = page.getByRole('complementary', { name: '查找与关系' });
  for (const [instanceId, title] of [['west', '西立面'], ['east', '东立面']]) {
    // Leave the opened subworkflow for its top-level parent before searching the project.
    await hierarchy.locator('.breadcrumb-item-btn').first().click();
    await canvasMenu(page, '查找与关系…');
    await find.getByRole('searchbox', { name: '搜索当前层级', exact: true }).fill('面板分析');
    await find.getByRole('button', { name: '搜索项目流程', exact: true }).click();
    const matches = find.getByRole('list', { name: '项目流程搜索结果', exact: true });
    await expect(matches).toContainText('东立面'); await expect(matches).toContainText('西立面');
    await matches.getByRole('listitem').filter({ hasText: title }).getByRole('button', { name: '面板分析 v1', exact: true }).click();
    // Inside a workflow the inline editor inspects the selection, so the selected card itself carries the evidence.
    await expect(page.locator('.design-resource-card.is-selected')).toContainText('面板分析 v1');
    await expect(hierarchy).toContainText('固定版本子流程 · v1');
    const destination = JSON.parse(new URL(page.url()).searchParams.get('canvasResource')!);
    expect(destination.instancePath).toEqual([instanceId, 'panel']);
    await expect(hierarchy).toContainText(title!);
    await expect(page.locator('.react-flow__node[data-id="panel"]')).toBeInViewport();
  }
  await expect(page.locator('.design-task-row')).toHaveCount(0);
});

test('canvas uploads directly to the originating area without legacy UI or task input', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('aimo.localDraftAttachments', '0'));
  await openScenarioProject(page, 'Direct canvas upload');
  await canvasMenu(page, '从资料库添加…');
  const library = page.getByRole('complementary', { name: '项目资料库' });
  await expect(library.getByRole('button', { name: '上传资料', exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('canvas')).toBe(false);
  const originId = await page.getByLabel('当前任务区').inputValue();
  let release!: () => void, uploaded!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const completed = new Promise<void>(resolve => { uploaded = resolve; });
  await page.route('**/api/v1/uploads/*/complete', async route => {
    const response = await route.fetch(); expect(response.status()).toBe(200);
    uploaded(); await held; await route.fulfill({ response });
  });
  const chooser = page.waitForEvent('filechooser');
  await library.getByRole('button', { name: '上传资料', exact: true }).click();
  await (await chooser).setFiles({ name: '直接上传.png', mimeType: 'image/png', buffer: scenarioPng('reference') });
  await completed;
  await newTaskArea(page, '另一任务');
  await expect(page.getByLabel('当前任务区')).not.toHaveValue(originId);
  const otherId = await page.getByLabel('当前任务区').inputValue();
  release();
  await expect(library.getByText('已上传 1 份资料', { exact: true })).toBeVisible();
  const original = await (await page.request.get(`/api/v1/task-areas/${originId}`)).json();
  const other = await (await page.request.get(`/api/v1/task-areas/${otherId}`)).json();
  expect(original.placements).toHaveLength(1); expect(other.placements).toHaveLength(0);
  expect(original.draft.references).toEqual([]); expect(original.runRefs).toEqual([]);
  await page.getByLabel('当前任务区').selectOption(originId);
  await expect(page.locator('.design-resource-card')).toContainText('直接上传.png');
  await expect(page.locator('.design-task-row')).toHaveCount(0);
});

test('an explicit new direction branches on the same canvas, and frozen snapshot references grant no host authority', async ({ page }) => {
  await workspace(page, 'Concurrent conversation inputs'); const connection = await connectRelatedDocumentDevice(page, true, true);
  try {
    const originArea = await page.getByLabel('当前任务区').inputValue();
    await placeDocument(page, 0, 'Facade.gh'); await closeTaskDrawer(page);
    const card = cardNamed(page, 'Facade.gh'); await selectCard(card);
    const properties = details(page);
    await expect(properties.getByRole('button', { name: '用于本次对话', exact: true })).toHaveCount(0);
    const snapshot = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/document-actions'));
    await useAsInput(page, card);
    const receipt = await (await snapshot).json(); expect(receipt.action).toBe('snapshot');
    // D16 shortens visible names; the title retains the full host identity and exact version.
    await expect((await openDockReferences(page)).getByTitle(/^Facade\.gh .* · 快照 · v1$/)).toHaveCount(1);
    let area = await (await page.request.get(`/api/v1/task-areas/${originArea}`)).json();
    expect(area.draft.references.map((value: { artifactRef: unknown }) => value.artifactRef)).toEqual(receipt.artifactRefs);

    const accepted = await submitAccepted(page, '[E2E:preview-hold] 读取立面'), runId = accepted.receipt.runId;
    await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).phase).toBe('waiting_input');
    const firstTaskCard = page.locator('.design-resource-card.kind-task').filter({ hasText: '读取立面' });
    await firstTaskCard.locator('.task-card-more > summary').click();
    await expect(firstTaskCard.getByRole('menuitem', { name: '取消', exact: true })).toBeEnabled();
    await firstTaskCard.locator('.task-card-more > summary').click();
    // A busy thread keeps working; the next intent goes to a new thread of the same area, never a new area.
    await expect(page.getByRole('button', { name: '在新任务区中发送', exact: true })).toHaveCount(0);
    area = await (await page.request.get(`/api/v1/task-areas/${originArea}`)).json();
    const firstThread = area.discussionRefs[0], areasBefore = await page.getByLabel('当前任务区').locator('option').count();
    const parallel = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
    await cardMenu(page, page.locator('.design-resource-card.kind-task').first(), '新方向');
    const direction = page.getByRole('dialog', { name: '新方向' });
    await direction.getByLabel('说', { exact: true }).fill('[E2E:preview-hold] 并行立面');
    await direction.getByRole('button', { name: '确认', exact: true }).click();
    const second = await (await parallel).json(), secondRunId = second.receipt.runId;
    expect(second.receipt.conversationId).not.toBe(firstThread);
    area = await (await page.request.get(`/api/v1/task-areas/${originArea}`)).json();
    expect(area.areaId).toBe(originArea); expect(area.discussionRefs).toEqual([firstThread, second.receipt.conversationId]);
    expect(area.runRefs).toEqual([runId, secondRunId]);
    await expect(page.getByLabel('当前任务区').locator('option')).toHaveCount(areasBefore);
    // A new direction starts with an empty draft and never grants host authority from snapshots.
    const scopeOf = async (conversationId: string) => (await (await page.request.get(`/api/v1/conversations/${conversationId}/working-set`)).json()).entries.map((entry: { label: string; role: string; target: unknown }) => [entry.label, entry.role, entry.target]);
    const secondEntries = await scopeOf(second.receipt.conversationId);
    expect(secondEntries).toEqual([]); expect(await scopeOf(firstThread)).toEqual([]);
    const firstInput = (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).frozenInputRefs;
    const secondInput = (await (await page.request.get(`/api/v1/runs/${secondRunId}`)).json()).frozenInputRefs;
    expect(firstInput).toEqual(receipt.artifactRefs);
    expect(secondInput).toEqual([]);
    // New columns can be virtualized offscreen; reveal both rows before checking their geometry.
    await page.locator('.react-flow__controls-fitview').click();
    const taskCards = page.locator('.design-resource-card.kind-task');
    await expect(taskCards).toHaveCount(2);
    const boxes = await Promise.all([0, 1].map(index => taskCards.nth(index).boundingBox()));
    expect(Math.abs(boxes[0]!.y - boxes[1]!.y)).toBeLessThan(5); expect(Math.abs(boxes[0]!.x - boxes[1]!.x)).toBeGreaterThan(200);
    await selectCard(taskCards.nth(1));
    await expect(page.locator('.aimo-dock-address')).toContainText('并行立面');
    const firstTask = page.locator('.react-flow__node').filter({ has: page.locator('.design-resource-card.kind-task') }).filter({ hasText: '读取立面' });
    await selectCard(firstTask.locator('.design-resource-card'));
    await expect(page.locator('.aimo-dock-address')).toContainText('读取立面');
    await firstTask.locator('.task-card-more > summary').click();
    await expect(firstTask.getByRole('menuitem', { name: '取消', exact: true })).toBeEnabled();
    await firstTask.locator('.task-card-more > summary').click();
    for (const id of [runId, secondRunId]) await authenticatedMutation(page, `/api/v1/runs/${id}/cancel`, 'POST', { clientRequestId: crypto.randomUUID() });
  } finally { connection.socket.terminate(); }
});

test('a saved live document becomes a device-path resource that opens from its path on the device', async ({ page }) => {
  await workspace(page, 'Path resources'); const connection = await connectRelatedDocumentDevice(page, false, false, false, true);
  try {
    await placeDocument(page, 0, 'Facade.gh'); await closeTaskDrawer(page);
    await selectCard(cardNamed(page, 'Facade.gh'));
    const lifecycle = details(page).getByLabel('实时文档操作');
    await expect(lifecycle.getByRole('button', { name: '添加为路径资源', exact: true })).toBeEnabled();
    await lifecycle.getByRole('button', { name: '添加为路径资源', exact: true }).click();
    await expect(lifecycle).toContainText('已添加路径资源“Facade.gh”并放到画布。');
    const pathCard = page.getByRole('region', { name: '路径资源 Facade.gh' });
    await expect(pathCard).toContainText('C:\\Projects\\Facade.gh');
    await expect(pathCard).toContainText('GH Workstation');
    await expect(pathCard).toContainText('设备路径文件暂不能作为重跑输入');
    // The service keeps one resource per device path, however often it is added.
    await lifecycle.getByRole('button', { name: '添加为路径资源', exact: true }).click();
    await expect(lifecycle).toContainText('已添加路径资源“Facade.gh”并放到画布。');
    await expect(pathCard).toHaveCount(1);
    const projectId = await currentProjectId(page);
    const graph = await (await page.request.get(`/api/v1/projects/${projectId}/design-resources`)).json();
    expect(graph.resources.filter((value: { kind: string }) => value.kind === 'file')).toMatchObject([{ location: { deviceId: connection.deviceId, path: 'C:\\Projects\\Facade.gh' } }]);
    // document-lineage 6.7: the path card shows its tracked state and a metadata-only version history.
    await pathCard.getByRole('button', { name: '历史', exact: true }).click();
    await expect(pathCard.getByRole('region', { name: '版本历史' })).toBeVisible();
    await expect(pathCard.getByRole('region', { name: '版本历史' })).not.toContainText('sha256');

    await expect(pathCard.getByRole('button', { name: '从路径打开', exact: true })).toBeEnabled();
    await pathCard.getByRole('button', { name: '从路径打开', exact: true }).click();
    await expect(cardNamed(page, '新建方案 1.gh')).toBeVisible();
    expect(connection.pathOpens).toHaveLength(1);
    expect(connection.pathOpens[0]).toMatchObject({ deviceFileInputs: [{ slot: { kind: 'parameter', pointer: '/Path' }, path: 'C:\\Projects\\Facade.gh' }], inputBindings: [] });
  } finally { connection.socket.terminate(); }
});

test('8.6 a path card shows the file hash read at dispatch, and a changed hash as a new version whose links are stale', async ({ page }) => {
  await workspace(page, 'Path file reads'); const connection = await connectRelatedDocumentDevice(page, false, false, false, true);
  try {
    const projectId = await currentProjectId(page);
    await placeDocument(page, 0, 'Facade.gh'); await closeTaskDrawer(page);
    await selectCard(cardNamed(page, 'Facade.gh'));
    await details(page).getByLabel('实时文档操作').getByRole('button', { name: '添加为路径资源', exact: true }).click();
    const pathCard = page.getByRole('region', { name: '路径资源 Facade.gh' });
    await expect(pathCard).toBeVisible();
    const open = pathCard.getByRole('button', { name: '从路径打开', exact: true });

    // An older device reports no read: nothing is recorded and no version is guessed.
    await open.click();
    await expect(pathCard.getByRole('status', { name: '派发时读取' })).toContainText('设备未回报读取的文件哈希');
    await expect(pathCard.getByLabel('文件版本')).not.toContainText('sha256');

    // The first reported read becomes the observed version.
    const v1 = { size: 2048, mtime: '2026-09-25T08:00:00.000Z', sha256: 'sha256:' + 'a'.repeat(64) };
    connection.pathRead.version = v1;
    await open.click();
    await expect(pathCard.getByRole('status', { name: '派发时读取' })).toContainText('已记录派发时读取的文件版本 sha256 aaaaaaaaaaaa');
    await expect(pathCard.getByLabel('文件版本')).toContainText('派发时读取的版本 · sha256 aaaaaaaaaaaa · 2048 字节');

    // A confirmed intent link from this file binds the version now visible.
    const graph = await (await page.request.get(`/api/v1/projects/${projectId}/design-resources`)).json();
    const facade = graph.resources.find((value: { kind: string; title: string }) => value.kind === 'file' && value.title === 'Facade.gh');
    const massing = await authenticatedMutation(page, `/api/v1/projects/${projectId}/design-resources`, 'POST', { kind: 'file', title: 'Massing.3dm', fromDocument: { deviceId: connection.deviceId, hostInstanceId: connection.rhino.hostInstanceId, targetKind: 'Rhino', documentId: connection.rhinoDocumentId } });
    expect(massing.ok(), await massing.text()).toBeTruthy();
    const linked = await authenticatedMutation(page, `/api/v1/projects/${projectId}/design-relations`, 'POST', { kind: 'references', sourceResourceId: facade.resourceId, targetResourceId: (await massing.json()).resourceId, purpose: 'input_data', provenance: 'user' });
    expect(linked.ok(), await linked.text()).toBeTruthy();
    expect((await linked.json()).sourceVersion).toBe(v1.sha256);

    // Only the modification time changed: same bytes, same version, links stay current.
    connection.pathRead.version = { ...v1, mtime: '2026-09-25T09:00:00.000Z' };
    await open.click();
    await expect(pathCard.getByRole('status', { name: '派发时读取' })).toContainText('宿主读取的文件与已观测版本相同（sha256 aaaaaaaaaaaa），版本未变。');
    await expect(pathCard.getByRole('note')).toHaveCount(0);

    // Different bytes: a new version, and the link bound to the old one is stale on the card.
    connection.pathRead.version = { size: 4096, mtime: '2026-09-25T10:00:00.000Z', sha256: 'sha256:' + 'b'.repeat(64) };
    await open.click();
    await expect(pathCard.getByRole('status', { name: '派发时读取' })).toContainText('文件内容已变化：新版本 sha256 bbbbbbbbbbbb（此前 aaaaaaaaaaaa）；此文件的意图连线已标为待更新。');
    await expect(pathCard.getByLabel('文件版本')).toContainText('派发时读取的版本 · sha256 bbbbbbbbbbbb · 4096 字节');
    await expect(pathCard.getByRole('note')).toHaveText('1 条意图连线待更新：文件已有新版本，请核对后重新确认。');
    expect(connection.pathOpens).toHaveLength(4);
  } finally { connection.socket.terminate(); }
});
