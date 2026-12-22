// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { connectViewCaptureDevice, placeCandidateDocument, addCandidateDocument } from './canvas-helpers.js';
import { openScenarioProject, cardMenu } from './workflow-helpers.js';

// Integration acceptance: requires the Cloud semantic-gate scripted provider and suggestion routes.
// No browser mocks: the host records the real sequence dispatched by tag_objects.
test('host capture receives IFC suggestions, accepts them once and reads tags back into constraints', async ({ page }) => {
  test.setTimeout(90_000);
  await openScenarioProject(page, 'IFC semantic tags');
  const host = await connectViewCaptureDevice(page);
  try {
    host.deleted.clear();
    await page.reload(); await page.bringToFront();
    await placeCandidateDocument(page, 'Tower.3dm');
    await addCandidateDocument(page, 'Tower.3dm', 'edit');
    await expect(page.locator('.host-capture-status')).toContainText('截图送到这里');
    host.pushCapture();
    const badge = page.getByRole('button', { name: 'IFC 建议 2', exact: true });
    await expect(badge).toBeVisible();
    expect(host.calls.flatMap(call => call.steps ?? [call]).filter(step => step.name === 'set_object_user_strings')).toHaveLength(0);
    await badge.click();
    await page.getByRole('button', { name: '忽略', exact: true }).click();
    await expect(badge).toHaveCount(0);
    const captureCard = page.locator('.design-resource-card').filter({ has: page.locator('.card-view-capture-badge') }).first();
    await cardMenu(page, captureCard, 'IFC 标签 2');
    await page.getByRole('button', { name: '重新建议', exact: true }).click();
    await expect(badge).toBeVisible();
    await page.getByRole('button', { name: '接受全部', exact: true }).click();
    await expect(page.getByRole('button', { name: 'IFC 已写入 2', exact: true })).toBeVisible();
    const writes = host.calls.flatMap(call => call.steps ?? [call]).filter(step => step.name === 'set_object_user_strings');
    expect(writes).toHaveLength(1);
    expect(writes[0].parameters.Items).toHaveLength(2);
    expect(writes[0].parameters.Items.every((item: any) => item.Set['IFC.Class'] === 'IfcColumn')).toBe(true);
    await page.getByRole('button', { name: '撤销写入', exact: true }).click();
    await expect(badge).toBeVisible();
    expect([...host.tags.values()].every(values => !values['IFC.Class'])).toBe(true);
    await page.getByRole('button', { name: '接受全部', exact: true }).click();
    await expect(page.getByRole('button', { name: 'IFC 已写入 2', exact: true })).toBeVisible();
    await page.locator('.ifc-tag-drawer').getByRole('button', { name: '关闭', exact: true }).click();
    host.pushCapture(false);
    await page.getByRole('button', { name: '选中 2 · Perspective', exact: true }).click();
    await expect(page.locator('.aimo-dock-selection .object-chip-list')).toContainText('IfcColumn');
    const document = page.locator('.design-resource-card').filter({ hasText: 'Tower.3dm' }).first();
    await cardMenu(page, document, '设为约束');
    await expect(page.locator('option').filter({ hasText: '所有 IfcColumn（计数）' })).toHaveCount(1);
  } finally { host.socket.close(); }
});
