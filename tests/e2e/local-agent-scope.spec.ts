// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { currentProjectId, openScenarioProject, openTaskDrawer } from './workflow-helpers.js';
import { connectDocumentDevice } from './canvas-helpers.js';

// Folder grants can be selected without a sandbox. Tool admission validates execution separately.
test('project folder scope preserves exact device and revision without exposing execution environment', async ({ page }) => {
  await openScenarioProject(page, '本地工具范围');
  const device = await connectDocumentDevice(page, 1, false, '设计电脑');
  const projectId = await currentProjectId(page);
  const auth = await (await page.request.get('/api/v1/auth/session')).json();
  const deviceList = await (await page.request.get(`/api/v1/devices?projectId=${projectId}`)).json();
  const deviceId = deviceList.devices.find((value: any) => value.displayName === '设计电脑').deviceId;
  await page.route('**/api/v1/projects/*/folders', route => route.fulfill({ json: { projectId, principalId: auth.principal.principalId, revision: 1, folders: [{ workspaceId: 'workspace-a', deviceId, principalId: auth.principal.principalId, projectId, label: '方案目录', grantRevision: 3, readOnly: false, enabled: true, availability: 'available', state: 'authorized', authorizationId: 'auth-a' }], devices: [{ deviceId, displayName: '设计电脑', connectionState: 'online', supportsProjectFolderAuthorization: true }], requests: [] } }));
  await page.route('**/api/v1/projects/*/agent-workspaces?*', route => route.fulfill({ json: { deviceId, runtime: { available: false, sandbox: 'docker', protocolVersion: 2, mode: 'tool-executor', piVersion: '1.3.0', reason: 'docker_missing' }, workspaces: [], servers: [] } }));
  await page.route('**/api/v1/projects/*/mcp-servers*', route => route.fulfill({ json: { servers: [] } }));
  try {
    const drawer = await openTaskDrawer(page);
    await drawer.getByText('文件夹授权与 MCP', { exact: true }).click();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(drawer.getByLabel('工具执行环境')).toHaveCount(0);
    const select = drawer.getByLabel('当前任务文件夹', { exact: true });
    const folder = select.locator('option').filter({ hasText: '方案目录' });
    await expect(folder).toBeEnabled();
    await select.selectOption(JSON.stringify([deviceId, 'workspace-a']));
    const request = page.waitForRequest(req => ['PATCH', 'PUT'].includes(req.method()) && !!req.postDataJSON()?.draft?.executionContext);
    await drawer.getByRole('button', { name: '保存授权', exact: true }).click();
    expect((await request).postDataJSON().draft.executionContext).toEqual({ location: 'connector', deviceId, workspaceId: 'workspace-a', grantRevision: 3, mcpServerIds: [] });
    await expect(drawer).toContainText('下次提交时生效');
    await expect(drawer.getByText('任务文件 · 0', { exact: true })).toBeVisible();
    await page.reload();
    const reopened = await openTaskDrawer(page); await reopened.getByText('文件夹授权与 MCP', { exact: true }).click();
    await expect(reopened.getByLabel('当前任务文件夹')).toHaveValue(JSON.stringify([deviceId, 'workspace-a']));
  } finally { device.socket.close(); }
});
