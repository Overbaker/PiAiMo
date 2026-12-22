// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect, type Page } from '@playwright/test';
import type { AuthSession, FolderAuthorizationRequest, ProjectFolderBinding, ProjectFolderList } from '@aimo/contracts/web';
import { currentProjectId, openScenarioProject, openTaskDrawer } from './workflow-helpers.js';

// Scripted native receipts exercise the browser contract. Windows picker acceptance is separate.
async function folderFixture(page: Page) {
  const projectId = await currentProjectId(page);
  const auth = await (await page.request.get('/api/v1/auth/session')).json() as AuthSession;
  const list: ProjectFolderList = { projectId, principalId: auth.principal.principalId, revision: 0, folders: [], devices: [{ deviceId: 'office', displayName: '设计电脑', connectionState: 'online', supportsProjectFolderAuthorization: true }], requests: [] };
  const creates: Array<{ requestId: string; deviceId: string; readOnly: boolean; pathHint?: string }> = [];
  let defaultConflict = false;
  await page.route(`**/api/v1/projects/${projectId}/folders`, route => route.fulfill({ json: list }));
  await page.route(`**/api/v1/projects/${projectId}/mcp-servers*`, route => route.fulfill({ json: { servers: [{ serverId: 'cloud-mcp', name: '项目 MCP', location: 'cloud', enabled: true, status: 'connected', revision: 1 }] } }));
  await page.route(`**/api/v1/projects/${projectId}/folder-authorizations`, async route => {
    const body = route.request().postDataJSON(); creates.push(body);
    expect(Object.keys(body).sort()).toEqual(body.pathHint === undefined ? ['deviceId', 'readOnly', 'requestId'] : ['deviceId', 'pathHint', 'readOnly', 'requestId']);
    const request: FolderAuthorizationRequest = { authorizationId: body.requestId, principalId: list.principalId, projectId, projectName: '文件夹项目', deviceId: body.deviceId, readOnly: body.readOnly, connectionEpoch: 'epoch', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300000).toISOString(), status: 'awaiting_local_confirmation' };
    list.requests = [request]; await route.fulfill({ json: request });
  });
  await page.route(`**/api/v1/projects/${projectId}/folder-authorizations/*/cancel`, async route => { list.requests[0]!.status = 'cancelled'; await route.fulfill({ json: list.requests[0] }); });
  await page.route(`**/api/v1/projects/${projectId}/folders/default`, async route => {
    const body = route.request().postDataJSON();
    if (defaultConflict) { defaultConflict = false; list.revision++; await route.fulfill({ status: 409, json: { code: 'project_folder_revision_conflict', category: 'conflict', message: 'conflict', retryPolicy: 'reconcile_first', traceId: 'e2e' } }); return; }
    expect(body.expectedRevision).toBe(list.revision); list.revision++; list.defaultWorkspaceId = body.workspaceId ?? undefined; await route.fulfill({ json: list });
  });
  await page.route(`**/api/v1/projects/${projectId}/folders/*/revoke`, async route => {
    expect(route.request().postDataJSON().expectedRevision).toBe(list.revision); list.revision++; list.folders[0] = { ...list.folders[0]!, enabled: false, state: 'revoking' }; await route.fulfill({ json: list });
  });
  const confirm = () => {
    const request = list.requests[0]!;
    const folder: ProjectFolderBinding = { workspaceId: 'project-folder-1', principalId: list.principalId, projectId, deviceId: request.deviceId, readOnly: request.readOnly, label: '方案目录', grantRevision: 1, enabled: true, availability: 'available', state: 'authorized', authorizationId: request.authorizationId };
    list.folders = [folder]; list.revision++; request.workspace = folder; request.status = 'authorized';
  };
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  return { list, creates, confirm, refresh, conflict: () => { defaultConflict = true; } };
}

test('Files opens a native-confirmation request, saves after binding, keeps MCP and handles default CAS and pending revocation', async ({ page }) => {
  await openScenarioProject(page, '项目文件夹授权'); const f = await folderFixture(page);
  const drawer = await openTaskDrawer(page); await drawer.getByText('文件夹授权与 MCP', { exact: true }).click(); await f.refresh();
  await expect(drawer.getByText('尚未授权文件夹', { exact: true })).toBeVisible();
  await drawer.getByRole('checkbox', { name: '项目 MCP' }).check();
  await expect(drawer.getByLabel('文件夹权限')).toHaveValue('read');
  await drawer.getByRole('button', { name: '添加文件夹', exact: true }).click();
  await expect(drawer.getByRole('status').filter({ hasText: '上打开授权窗口' })).toBeVisible();
  expect(f.creates).toHaveLength(1); expect(f.creates[0]!.readOnly).toBe(true);
  await expect(drawer.getByLabel('当前任务文件夹')).toHaveValue('');
  f.list.requests[0]!.status = 'confirmed_pending_binding'; await f.refresh();
  await expect(drawer.getByText('本机已确认，正在保存到项目…', { exact: true })).toBeVisible();
  f.confirm(); await f.refresh();
  await expect(drawer.getByLabel('当前任务文件夹')).toHaveValue(JSON.stringify(['office', 'project-folder-1']));
  await expect(drawer.getByRole('checkbox', { name: '项目 MCP' })).toBeChecked();
  f.conflict(); await drawer.getByRole('button', { name: '设为项目默认', exact: true }).click();
  await expect(drawer).toContainText('已在其他页面更新');
  await drawer.getByRole('button', { name: '设为项目默认', exact: true }).click();
  await expect(drawer).toContainText('已设为项目默认');
  const saved = page.waitForRequest(request => ['PATCH', 'PUT'].includes(request.method()) && !!request.postDataJSON()?.draft?.executionContext);
  await drawer.getByRole('button', { name: '保存授权', exact: true }).click();
  expect((await saved).postDataJSON().draft.executionContext).toEqual({ location: 'connector', deviceId: 'office', workspaceId: 'project-folder-1', grantRevision: 1, mcpServerIds: ['cloud-mcp'] });
  await drawer.getByRole('button', { name: '撤销授权', exact: true }).click(); await expect(drawer).toContainText('运行中任务将停止');
  await drawer.getByRole('button', { name: '确认撤销', exact: true }).click(); await expect(drawer).toContainText('等待电脑确认撤销');
  await expect(drawer.getByRole('button', { name: '保存授权', exact: true })).toBeDisabled();
  await expect(drawer.getByLabel('工具执行环境')).toHaveCount(0);
});

test('native requests survive reload, can be cancelled, and expiry or missing owner desktop never authorizes a folder', async ({ page }) => {
  await openScenarioProject(page, '文件夹取消与恢复'); const f = await folderFixture(page);
  let drawer = await openTaskDrawer(page); await drawer.getByText('文件夹授权与 MCP', { exact: true }).click(); await f.refresh();
  await drawer.getByRole('button', { name: '添加文件夹', exact: true }).click();
  await expect(drawer.getByRole('status').filter({ hasText: '上打开授权窗口' })).toBeVisible();
  await page.reload(); drawer = await openTaskDrawer(page); await drawer.getByText('文件夹授权与 MCP', { exact: true }).click();
  await expect(drawer.getByRole('status').filter({ hasText: '上打开授权窗口' })).toBeVisible(); expect(f.creates).toHaveLength(1);
  await drawer.getByRole('button', { name: '取消请求', exact: true }).click(); await expect(drawer).toContainText('已取消文件夹选择');
  await drawer.getByRole('button', { name: '添加文件夹', exact: true }).click();
  await expect(drawer.getByRole('status').filter({ hasText: '上打开授权窗口' })).toBeVisible(); f.list.requests[0]!.status = 'expired'; await f.refresh(); await expect(drawer).toContainText('请求已过期');
  f.list.requests[0]!.status = 'unavailable'; f.list.requests[0]!.reason = 'interactive_session_unavailable'; await f.refresh(); await expect(drawer).toContainText('请登录该电脑后重试');
  await expect(drawer.getByLabel('当前任务文件夹')).toHaveValue('');
});

test('narrow Files panel supports one-click keyboard add, multiple computers, explicit write permission and old Connector state', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await openScenarioProject(page, '窄屏文件夹'); const f = await folderFixture(page);
  f.list.devices.push({ deviceId: 'home', displayName: '另一台电脑', connectionState: 'online', supportsProjectFolderAuthorization: true });
  const drawer = await openTaskDrawer(page); await drawer.getByText('文件夹授权与 MCP', { exact: true }).click(); await f.refresh();
  const add = drawer.getByRole('button', { name: '添加文件夹', exact: true });
  await expect(add).toBeDisabled();
  await drawer.getByLabel('选择电脑').selectOption('home'); await drawer.getByLabel('文件夹权限').selectOption('write');
  await expect(add).toBeEnabled(); await add.focus(); await page.keyboard.press('Enter'); await expect(drawer).toContainText('已在「另一台电脑」上打开授权窗口');
  expect(f.creates).toHaveLength(1); expect(f.creates[0]).toEqual(expect.objectContaining({ deviceId: 'home', readOnly: false })); expect(f.creates[0]).not.toHaveProperty('pathHint');
  await expect(drawer.getByLabel('文件夹权限')).toBeDisabled(); await expect(add).toBeDisabled();
  expect(f.list.requests[0]).not.toHaveProperty('pathHint');
  expect(await drawer.locator('.design-folder-access').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await drawer.getByRole('button', { name: '取消请求', exact: true }).click();
  f.list.devices = [{ ...f.list.devices[0]!, supportsProjectFolderAuthorization: false }]; await f.refresh(); await expect(drawer).toContainText('更新 Connector 后可添加文件夹');
  await expect(add).toHaveCount(0);
});
