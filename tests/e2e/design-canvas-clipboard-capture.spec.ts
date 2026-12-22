// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { connectViewCaptureDevice } from './canvas-helpers.js';
import { openScenarioProject, currentProjectId, emptyPanePoint } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';
import type { CanvasTaskArea } from '@aimo/contracts';

async function area(page: Page): Promise<CanvasTaskArea> {
  return (await (await page.request.get(`/api/v1/projects/${await currentProjectId(page)}/task-areas`)).json()).areas[0];
}
async function paste(page: Page, record?: unknown) {
  const image = scenarioPng('drawing2d').toString('base64');
  const html = record ? `<img src="data:image/png;base64,${image}" data-aimo-capture="${Buffer.from(JSON.stringify(record)).toString('base64url')}">` : '';
  await page.locator('.react-flow__pane').click({ position: { x: 80, y: 80 } });
  await page.evaluate(({ html, image }) => {
    const clipboardData = new DataTransfer();
    if (html) clipboardData.setData('text/html', html);
    else clipboardData.items.add(new File([Uint8Array.from(atob(image), c => c.charCodeAt(0))], 'plain.png', { type: 'image/png' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, { html, image });
}
test('clipboard capture pastes a view card with references, toast and undo; ordinary image stays ordinary', async ({ page }) => {
  await openScenarioProject(page, 'Clipboard capture');
  const record = JSON.parse(readFileSync('packages/contracts/fixtures/view-capture/v2-rhino-full.json', 'utf8'));
  delete record.imageRef; record.captureId = randomUUID(); record.trigger = 'hotkey';
  await paste(page, record);
  await expect(page.locator('.host-capture-toast')).toContainText('已粘贴 Rhino 视图');
  await expect(page.locator('.card-view-capture-badge')).toHaveCount(1);
  await expect.poll(async () => (await area(page)).draft.references.length).toBe(2);
  await paste(page, record);
  await expect(page.locator('.card-view-capture-badge')).toHaveCount(1);
  await page.locator('.host-capture-toast').getByRole('button', { name: '撤销引用' }).click();
  await expect.poll(async () => (await area(page)).draft.references.length).toBe(0);
  await expect(page.locator('.card-view-capture-badge')).toHaveCount(1);
  await paste(page);
  const plain = page.locator('.design-resource-card').filter({ hasText: 'plain.png' });
  await expect(plain).toBeVisible();
  await expect(plain).toContainText('仅本机');
  // Ordinary paste retains the existing local-draft path; it is not persisted until publication.
  expect((await area(page)).placements.length).toBe(1);
  await expect(page.locator('.card-view-capture-badge')).toHaveCount(1);
});
test('pasting a pushed capture does not create another image or record', async ({ page }) => {
  await openScenarioProject(page, 'Clipboard after push');
  const host = await connectViewCaptureDevice(page);
  try {
    await page.reload(); await page.bringToFront();
    await expect(page.locator('.host-capture-status')).toContainText('截图送到这里');
    const pushed = host.pushCapture();
    await expect(page.locator('.card-view-capture-badge')).toHaveCount(1);
    const before = await area(page);
    await paste(page, pushed.record);
    await expect(page.locator('.host-capture-toast')).toContainText('已粘贴 Rhino 视图');
    expect((await area(page)).placements.length).toBe(before.placements.length);
    expect((await area(page)).draft.references.length).toBe(before.draft.references.length);
  } finally { host.socket.close(); }
});

test('slow capture POST shows the clipboard image immediately and replaces it after storage', async ({ page }) => {
  await openScenarioProject(page, 'Slow clipboard capture');
  const record = JSON.parse(readFileSync('packages/contracts/fixtures/view-capture/v2-rhino-full.json', 'utf8'));
  delete record.imageRef; record.captureId = randomUUID(); record.trigger = 'hotkey';
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/projects/*/areas/*/captures', async route => { await gate; await route.continue(); });
  try {
    await paste(page, record);
    const preview = page.locator('.design-upload-card');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('上传中');
    await expect(preview.locator('img')).toHaveAttribute('src', /^blob:/);
    await expect(page.locator('.card-view-capture-badge')).toHaveCount(0);
    release();
    await expect(page.locator('.card-view-capture-badge')).toHaveCount(1);
    await expect(preview).toHaveCount(0);
    await expect.poll(async () => (await area(page)).draft.references.length).toBe(2);
  } finally { release(); }
});

test('selecting or keyboard focusing a rich capture exposes metadata and inline view information', async ({ page }) => {
  await openScenarioProject(page, 'Capture information');
  const record = JSON.parse(readFileSync('packages/contracts/fixtures/view-capture/v2-rhino-full.json', 'utf8'));
  delete record.imageRef; record.captureId = randomUUID(); record.trigger = 'hotkey';
  await paste(page, record);
  const card = page.locator('.design-resource-card').filter({ has: page.locator('.card-view-capture-badge') });
  await expect(card).toBeVisible();
  await card.locator('header').click();
  await expect(card.locator('.capture-info-strip')).toContainText('Rhino · Perspective · Shaded · 透视 · 1280×720 · 毫米 · 3 个对象');
  const restore = card.getByRole('button', { name: '在 Rhino 中恢复视角', exact: true });
  await expect(restore).toBeDisabled();
  await expect(restore).toHaveAttribute('title', /无法恢复|未连接/);
  await expect(card.getByRole('button', { name: '在宿主里选中', exact: true })).toBeDisabled();
  await card.getByRole('button', { name: '隐藏对象轮廓', exact: true }).click();
  await expect(card.locator('.object-outlines')).toHaveCount(0);
  await card.getByRole('button', { name: '显示对象轮廓', exact: true }).click();
  await expect(card.locator('.object-outlines rect')).toHaveCount(3);
  const empty = await emptyPanePoint(page); expect(empty).toBeTruthy();
  await page.mouse.click(empty!.x, empty!.y);
  await expect(card.locator('.capture-info-strip')).toHaveCount(0);
  await card.locator('..').focus();
  await expect(card.locator('.capture-info-strip')).toBeVisible();
  await card.getByRole('button', { name: '截图操作', exact: true }).click();
  await page.getByRole('menuitemradio', { name: '视图信息', exact: true }).click();
  const panel = card.getByRole('region', { name: '视图信息', exact: true });
  await expect(panel).toContainText('10, -20, 15');
  await expect(panel).toContainText('Rhino 8.31');
  await expect(panel).toContainText('Brep · Structure::Columns · C-01 · IfcColumn');
  await expect(panel).toContainText(record.captureId.slice(0, 8));
  await card.getByRole('button', { name: '收起视图信息', exact: true }).click();
  await expect(panel).toHaveCount(0);
});

test('an empty rich capture explains how to include objects', async ({ page }) => {
  await openScenarioProject(page, 'Empty capture information');
  const record = JSON.parse(readFileSync('packages/contracts/fixtures/view-capture/v2-rhino-full.json', 'utf8'));
  delete record.imageRef; record.captureId = randomUUID(); record.trigger = 'hotkey';
  record.projection = 'Parallel'; record.size = { width: 1793, height: 831 };
  record.selection = { total: 0, objects: [], truncated: false }; record.labelled = 0;
  await paste(page, record);
  const card = page.locator('.design-resource-card').filter({ has: page.locator('.card-view-capture-badge') });
  await card.locator('header').click();
  await expect(card.locator('.capture-info-strip')).toContainText('Rhino · Perspective · Shaded · 平行 · 1793×831 · 毫米 · 未选中对象');
  await expect(card.getByRole('button', { name: '在宿主里选中', exact: true })).toHaveCount(0);
  await expect(card.getByRole('button', { name: /对象轮廓/ })).toHaveCount(0);
  await card.getByRole('button', { name: '截图操作', exact: true }).click();
  await page.getByRole('menuitemradio', { name: '视图信息', exact: true }).click();
  await expect(card.locator('.capture-info-panel')).toContainText('截图前先在 Rhino 里选中对象，就能在图上圈选到具体对象');
});
