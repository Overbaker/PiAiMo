// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { authenticatedMutation, cardMenu, currentProjectId, openScenarioProject, openTaskDrawer, projectArtifacts, signIn, uploadThroughBrowser } from './workflow-helpers.js';
import { connectDocumentDevice } from './canvas-helpers.js';
import { unknownFileBytes } from './scenario-assets.js';
import { boxGlb, compressedBoxGlb, dracoBoxGlb } from './parameter-fixture.js';

// GLB previews need WebGL in headless Chromium.
test.use({ launchOptions: { args: ['--disable-dev-shm-usage', '--enable-unsafe-swiftshader'] } });

const legacyShell = '.app-header, .conversation-panel, .workbench-inspector, .board-stage, .composer, .intent-input, .project-select';

test('task files default to read only, switch roles inline and keep offline badges and guidance', async ({ page }) => {
  await openScenarioProject(page, 'Task file roles');
  const device = await connectDocumentDevice(page, 1, false, '文件工作站', ['任务模型.3dm']);
  try {
    const drawer = await openTaskDrawer(page), scope = drawer.locator('.design-task-scope');
    await expect(scope).toContainText('尚未关联 Rhino 或 Grasshopper 实时文档');
    await scope.getByRole('button', { name: '添加文件', exact: true }).click();
    await scope.getByRole('button', { name: /任务模型\.3dm.*可用/ }).click();
    const row = scope.locator('.design-scope-entry').filter({ hasText: '任务模型.3dm' });
    await expect(row).toHaveClass(/is-read/);
    await expect(row.locator('.design-scope-role')).toHaveText('只读');
    const areaId = await page.getByLabel('当前任务区').inputValue();
    const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
    const readScope = async () => (await (await page.request.get(`/api/v1/conversations/${area.discussionRefs[0]}/working-set`)).json());
    const initial = await readScope();
    expect(initial.entries).toHaveLength(1); expect(initial.entries[0].role).toBe('read');
    // Current design uses neutral rows and outline role/status chips for all roles.
    const neutral = await row.evaluate(element => getComputedStyle(element).backgroundColor);
    for (const [role, label] of [['edit', '允许修改'], ['output', '结果输出'], ['read', '只读']]) {
      const saved = page.waitForRequest(request => request.method() === 'PUT' && request.url().endsWith('/working-set'));
      await row.getByRole('button', { name: '文件操作', exact: true }).click();
      await page.getByRole('menuitemradio', { name: label, exact: true }).click();
      const body = (await saved).postDataJSON();
      expect(body.expectedRevision).toBe(initial.revision + ['edit', 'output', 'read'].indexOf(role!));
      await expect(row).toHaveClass(new RegExp(`is-${role}`));
      await expect(row.locator('.design-scope-role')).toHaveText(label!);
      expect(await row.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(neutral);
      expect((await readScope()).entries[0].role).toBe(role);
    }
    const before = await readScope();
    device.socket.close();
    await expect(row.locator('.design-scope-badge')).toHaveText('设备离线', { timeout: 15_000 });
    await expect(row.locator('.design-scope-guidance')).toHaveText('设备离线；选择保留，重连后恢复');
    await expect.poll(() => row.locator('.design-scope-guidance').evaluate(element => {
      const probe = document.createElement('span'); probe.style.color = 'var(--md-sys-color-error)'; element.append(probe);
      const matches = getComputedStyle(probe).color === getComputedStyle(element).color; probe.remove(); return matches;
    })).toBe(true);
    await row.getByRole('button', { name: '文件操作', exact: true }).click();
    await expect(page.getByRole('menuitemradio', { name: '允许修改', exact: true })).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    expect((await readScope()).entries).toEqual(before.entries);
  } finally { device.socket.close(); }
});

async function openDevices(page: Page) {
  await page.getByRole('button', { name: /^设备：/ }).click();
  const popover = page.getByRole('dialog', { name: '我的设备' });
  await expect(popover).toBeVisible();
  return popover;
}

async function pairDevice(page: Page, displayName: string): Promise<{ deviceId: string }> {
  const ticket = await (await authenticatedMutation(page, '/api/v1/device-pairings', 'POST', { displayName })).json();
  const paired = await page.request.post('/connector/v1/pair', { data: { pairingId: ticket.pairingId, pairingCode: ticket.pairingCode, deviceIdentity: randomUUID(), connectorInstanceId: randomUUID(), connectorVersion: '0.1.0' } });
  expect(paired.status()).toBe(201);
  return paired.json();
}

async function openFile(page: Page, name: string) {
  await cardMenu(page, page.locator('.design-resource-card').filter({ hasText: name }).last(), '查看');
  const dialog = page.getByRole('dialog', { name });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function deviceState(page: Page, deviceId: string): Promise<string | undefined> {
  const devices = (await (await page.request.get('/api/v1/devices')).json()).devices as Array<{ deviceId: string; connectionState: string }>;
  return devices.find(device => device.deviceId === deviceId)?.connectionState;
}

test('the canvas is the only mounted workspace, including under old preview switches', async ({ page }) => {
  await openScenarioProject(page, '唯一画布入口');
  for (const suffix of ['', 'preview', 'workspace', 'legacy']) {
    const url = new URL(page.url()); if (suffix) url.searchParams.set('canvas', suffix); else url.searchParams.delete('canvas');
    await page.goto(url.href);
    await expect(page.locator('.design-workspace')).toHaveCount(1);
    await expect(page.locator(legacyShell)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^设备：/ })).toBeVisible();
  }
  for (const viewport of [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
    await page.setViewportSize(viewport);
    const canvas = await page.locator('.design-flow-surface').boundingBox();
    expect(canvas!.width).toBeGreaterThan(viewport.width * 0.45); expect(canvas!.height).toBeGreaterThan(viewport.height * 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('old node and task links open the project canvas with an explanation instead of a legacy panel', async ({ page }) => {
  await openScenarioProject(page, '旧链接');
  const projectId = await currentProjectId(page), boardId = new URLSearchParams(new URL(page.url()).hash.slice(1)).get('board')!;
  for (const legacy of [`run=${randomUUID()}`, `card=${randomUUID()}`]) {
    await page.goto(`/#project=${projectId}&board=${boardId}&${legacy}`);
    await expect(page.locator('.design-project-name')).toHaveText('旧链接');
    await expect(page.locator('.notice')).toContainText('旧的画布节点或任务链接已停止支持');
    await expect(page.locator(legacyShell)).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe(`#project=${projectId}&board=${boardId}`);
  }
});

test('my devices are account-wide and are revoked and reauthorized from the status-bar popover', async ({ page, browser }) => {
  await openScenarioProject(page, '设备归属项目 A');
  const device = await pairDevice(page, '我的跨项目工作站');
  let popover = await openDevices(page);
  await expect(popover.locator('li').filter({ hasText: '我的跨项目工作站' })).toContainText('离线 · 空闲 · v0.1.0');
  await page.keyboard.press('Escape'); await expect(popover).toBeHidden();

  // The same account device is listed in another project and another browser session.
  await openScenarioProject(page, '设备归属项目 B');
  popover = await openDevices(page);
  await expect(popover.locator('li').filter({ hasText: '我的跨项目工作站' })).toBeVisible();
  const projectUrl = page.url(), second = await browser.newContext();
  try {
    const other = await second.newPage(); await other.goto('/');
    await signIn(other);
    await expect(other.getByRole('heading', { name: 'AiMo 可以如何帮你？' })).toBeVisible();
    await other.goto(projectUrl);
    await expect(other.locator('.design-project-name')).toHaveText('设备归属项目 B');
    const devices = await openDevices(other), row = devices.locator('li').filter({ hasText: '我的跨项目工作站' });
    await row.getByRole('button', { name: '撤销连接', exact: true }).click();
    await expect(row).toContainText('需重新授权');
    expect(await deviceState(other, device.deviceId)).toBe('revoked');

    // Reauthorizing asks first; declining leaves the device revoked.
    await row.getByRole('button', { name: '重新授权', exact: true }).click();
    let confirm = other.getByRole('dialog', { name: '重新授权设备' });
    await expect(confirm).toContainText('我的跨项目工作站');
    await confirm.getByRole('button', { name: '取消', exact: true }).click();
    expect(await deviceState(other, device.deviceId)).toBe('revoked');
    if (!await devices.isVisible()) await openDevices(other);
    await row.getByRole('button', { name: '重新授权', exact: true }).click();
    confirm = other.getByRole('dialog', { name: '重新授权设备' });
    await confirm.getByRole('button', { name: '重新授权', exact: true }).click();
    await expect(devices).toBeVisible();
    await expect(row.getByRole('button', { name: '撤销连接', exact: true })).toBeVisible();
    await expect(row).toContainText('离线');
    const listed = (await (await other.request.get('/api/v1/devices')).json()).devices as Array<{ deviceId: string; displayName: string; connectionState: string }>;
    expect(listed.filter(value => value.displayName === '我的跨项目工作站')).toEqual([expect.objectContaining({ deviceId: device.deviceId, connectionState: 'offline' })]);
    await expect(other.locator(legacyShell)).toHaveCount(0);
  } finally { await second.close(); }
});

test('pairing a new device is the one device dialog and issues a single-use code', async ({ page }) => {
  await openScenarioProject(page, '配对新设备');
  const popover = await openDevices(page);
  await popover.getByRole('button', { name: '配对新设备…', exact: true }).click();
  await expect(popover).toBeHidden();
  const dialog = page.getByRole('dialog', { name: '配对执行设备' });
  await dialog.getByLabel('设备显示名称', { exact: true }).fill('新的工作站');
  await dialog.getByRole('button', { name: '生成一次性配对码', exact: true }).click();
  const code = (await dialog.locator('.pairing-code').textContent())!.trim();
  const pairingId = (await dialog.getByText(/^配对 ID：/).textContent())!.replace('配对 ID：', '').trim();
  expect(code.length).toBeGreaterThan(0);
  await page.keyboard.press('Escape'); await expect(dialog).toBeHidden();
  const paired = await page.request.post('/connector/v1/pair', { data: { pairingId, pairingCode: code, deviceIdentity: randomUUID(), connectorInstanceId: randomUUID(), connectorVersion: '0.1.0' } });
  expect(paired.status()).toBe(201);
  const again = await page.request.post('/connector/v1/pair', { data: { pairingId, pairingCode: code, deviceIdentity: randomUUID(), connectorInstanceId: randomUUID(), connectorVersion: '0.1.0' } });
  expect(again.ok()).toBe(false);
  await expect(await openDevices(page)).toContainText('新的工作站');
});

test('the file viewer previews exact files, downloads exact bytes and shows GLB metrics on the canvas', async ({ page }) => {
  await openScenarioProject(page, '文件查看');
  await uploadThroughBrowser(page, 'unknown.bin', 'application/octet-stream', unknownFileBytes);
  await cardMenu(page, page.locator('.design-resource-card').filter({ hasText: 'unknown.bin' }).last(), '查看');
  const file = page.getByRole('dialog', { name: 'unknown.bin' });
  await expect(file).toContainText('此格式尚无预览');
  const download = page.waitForEvent('download'); await file.getByRole('button', { name: '下载原文件 ↓', exact: true }).click();
  const saved = await download; expect(saved.suggestedFilename()).toBe('unknown.bin');
  expect(readFileSync((await saved.path())!)).toEqual(unknownFileBytes);
  await page.keyboard.press('Escape'); await expect(file).toBeHidden();

  await uploadThroughBrowser(page, '指标塔楼.glb', 'model/gltf-binary', boxGlb(6, { schemaVersion: 'aimo/model-metrics/v1', metrics: [{ key: 'floors', label: '楼层数', value: 2, unit: '层' }, { key: 'gfa', label: '总建筑面积', value: 120, unit: 'm²' }] }));
  await cardMenu(page, page.locator('.design-resource-card').filter({ hasText: '指标塔楼.glb' }).last(), '查看');
  const model = page.getByRole('dialog', { name: '指标塔楼.glb' });
  await expect(model.locator('.model-viewer')).toHaveAttribute('data-state', 'ready');
  await expect(model.locator('.model-metrics .inspector-count')).toHaveText('2 项');
  await expect(model.locator('.model-metrics')).toContainText('120 m²');
  await expect(model.locator('.metric-source')).toContainText('模型内嵌指标');
  await expect(page.locator(legacyShell)).toHaveCount(0);
  await page.keyboard.press('Escape'); await expect(model).toBeHidden();
});

test('compressed and invalid GLB files load through the packaged decoders or report a usable error', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await openScenarioProject(page, '压缩模型预览');
  await uploadThroughBrowser(page, '压缩盒子.glb', 'model/gltf-binary', await compressedBoxGlb());
  const workerResponse = page.waitForResponse(response => response.url().endsWith('/model-decoders/meshopt-worker.js'));
  let dialog = await openFile(page, '压缩盒子.glb');
  await expect(dialog.locator('.model-viewer')).toHaveAttribute('data-state', 'ready');
  expect((await workerResponse).headers()['content-security-policy']).toContain("'wasm-unsafe-eval'");
  expect((await page.request.get('/')).headers()['content-security-policy']).not.toContain("'wasm-unsafe-eval'");
  await expect(dialog.locator('.model-geometry')).toContainText('12');
  await page.keyboard.press('Escape');
  await uploadThroughBrowser(page, 'Draco盒子.glb', 'model/gltf-binary', await dracoBoxGlb());
  dialog = await openFile(page, 'Draco盒子.glb');
  await expect(dialog.locator('.model-viewer')).toHaveAttribute('data-state', 'ready'); await expect(dialog.locator('.model-geometry')).toContainText('12');
  await page.keyboard.press('Escape');
  await uploadThroughBrowser(page, '损坏.glb', 'model/gltf-binary', Buffer.from('not a GLB'));
  dialog = await openFile(page, '损坏.glb');
  await expect(dialog.locator('.model-viewer')).toHaveAttribute('data-state', 'error'); await expect(dialog.locator('.model-status')).toContainText('损坏');
  await expect(dialog.getByRole('button', { name: '下载原文件 ↓', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a code file becomes a parameter program on the canvas through the template editor without running', async ({ page }) => {
  let editorRequests = 0, runs = 0; const errors: string[] = [];
  page.on('request', request => { if (new URL(request.url()).pathname === '/source-editor.js') editorRequests++; if (request.method() === 'POST' && /\/(?:runs|actions)$/.test(request.url())) runs++; });
  page.on('pageerror', error => errors.push(error.message));
  await openScenarioProject(page, '从代码建立参数');
  const original = await uploadThroughBrowser(page, '起点.cs', 'text/plain', Buffer.from('var width = 4d;'));
  const before = await (await page.request.get(`/api/v1/artifacts/${original.artifactId}?version=${original.version}`)).json();
  await (await openFile(page, '起点.cs')).getByRole('button', { name: '保存为参数节点', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '保存为参数节点' });
  await expect(editor.getByLabel('代码模板', { exact: true })).toHaveValue('var width = 4d;'); expect(editorRequests).toBe(0);
  await editor.getByRole('button', { name: '添加参数', exact: true }).click();
  await editor.getByLabel('参数名 1', { exact: true }).fill('width'); await editor.getByLabel('参数标签 1', { exact: true }).fill('宽度'); await editor.getByLabel('默认值 1', { exact: true }).fill('4');
  await editor.getByText('使用代码编辑器', { exact: true }).click();
  await expect(page.getByRole('textbox', { name: /源码编辑 起点.cs/ })).toBeVisible();
  await page.locator('.monaco-editor .view-lines').click(); await page.keyboard.press('Control+a'); await page.keyboard.insertText('var width = ;'); await page.keyboard.press('ArrowLeft');
  await editor.getByRole('button', { name: '插入参数标记', exact: true }).click();
  await expect(editor.getByLabel('代码模板', { exact: true })).toHaveValue('var width = {{aimo:width}};');
  expect(await projectArtifacts(page)).toHaveLength(1); expect(runs).toBe(0);
  await editor.getByRole('button', { name: '创建参数节点', exact: true }).click();
  await expect(editor).toBeHidden(); await expect(page.locator('.monaco-editor')).toHaveCount(0);
  await expect(page.locator('.design-resource-card').filter({ hasText: '起点' }).getByLabel('宽度')).toHaveValue('4');
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
  expect(await projectArtifacts(page)).toHaveLength(3); expect(runs).toBe(0); expect(editorRequests).toBe(1); expect(errors).toEqual([]);
  expect(await (await page.request.get(`/api/v1/artifacts/${original.artifactId}?version=${original.version}`)).json()).toEqual(before);
});
