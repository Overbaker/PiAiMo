// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { connectViewCaptureDevice, openDockReferences } from './canvas-helpers.js';
import { openScenarioProject, currentProjectId, submitIntent } from './workflow-helpers.js';
import type { CanvasTaskArea, Run } from '@aimo/contracts';

const cardNamed = (page: import('@playwright/test').Page, name: string) => page.locator('.design-resource-card').filter({ hasText: name });

async function activeArea(page: import('@playwright/test').Page): Promise<CanvasTaskArea> {
  const result = await (await page.request.get(`/api/v1/projects/${await currentProjectId(page)}/task-areas`)).json();
  return result.areas[0];
}

test('host push places one capture, references it and undo keeps the card', async ({ page }) => {
  await openScenarioProject(page, 'Host capture');
  const host = await connectViewCaptureDevice(page);
  try {
    await page.reload(); await page.bringToFront();
    await expect(page.locator('.host-capture-status')).toContainText('截图送到这里');
    const sent = host.pushCapture();
    await expect.poll(() => host.captureMessages.find(message => message.kind === 'capture.stored' && message.payload.captureId === sent.captureId)).toBeTruthy();
    await expect(page.locator('.host-capture-toast')).toContainText('已收到宿主捕捉');
    const card = cardNamed(page, 'capture.png'); await expect(card).toBeVisible();
    await expect(card.locator('.card-view-capture-badge')).toBeVisible();
    expect((await activeArea(page)).draft.references.length).toBeGreaterThan(0);
    await page.locator('.host-capture-toast').getByRole('button', { name: '撤销引用' }).click();
    await expect.poll(async () => (await activeArea(page)).draft.references.length).toBe(0);
    await expect(card).toBeVisible();
  } finally { host.socket.close(); }
});

test('selection-only push stays in the two-row dock and freezes the record on send', async ({ page }) => {
  await openScenarioProject(page, 'Host capture'); const host = await connectViewCaptureDevice(page);
  try {
    await page.reload(); await page.bringToFront();
    await expect(page.locator('.host-capture-status')).toContainText('截图送到这里');
    host.pushCapture(false);
    await expect(page.locator('.aimo-dock-selection')).toContainText('选中 2 · Perspective');
    await expect(cardNamed(page, 'capture.png')).toHaveCount(0);
    await expect(page.locator('.aimo-dialogue-dock > .aimo-dock-address-row')).toHaveCount(1);
    await expect(page.locator('.aimo-dialogue-dock > .aimo-dock-input-row')).toHaveCount(1);
    const accepted = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
    await submitIntent(page, '[E2E:no-file] Describe these selected objects');
    const result = await (await accepted).json();
    const run = await (await page.request.get(`/api/v1/runs/${result.receipt.runId}`)).json() as Run;
    const stored = host.captureMessages.find(message => message.kind === 'capture.stored')!;
    expect(run.frozenInput.inputArtifactRefs).toContainEqual(stored.payload.recordRef);
  } finally { host.socket.close(); }
});

test('most recently focused tab receives captures and a missing destination resumes queued capture', async ({ page, context }) => {
  await openScenarioProject(page, 'Host capture'); const host = await connectViewCaptureDevice(page);
  const other = await context.newPage();
  try {
    // The device has never had a destination: the first send is deferred.
    const pending = host.pushCapture(false);
    await expect.poll(() => host.captureMessages.some(message => message.kind === 'capture.deferred' && message.payload.captureId === pending.captureId)).toBe(true);
    await page.reload(); await page.bringToFront();
    await expect(page.locator('.host-capture-status')).toContainText('截图送到这里');
    await expect.poll(() => host.captureMessages.some(message => message.kind === 'capture.resume')).toBe(true);
    host.pushCapture(false, pending.captureId);
    await expect(page.locator('.aimo-dock-selection')).toContainText('选中 2');
    // A second project registers a different destination; the last focused tab wins.
    await openScenarioProject(other, 'Host capture destination B'); await other.bringToFront();
    expect(await currentProjectId(other)).not.toBe(await currentProjectId(page));
    await expect(other.locator('.host-capture-status')).toContainText('截图送到这里');
    host.pushCapture();
    await expect(other.locator('.host-capture-toast')).toBeVisible();
    await expect(page.locator('.host-capture-status')).not.toContainText('截图送到这里');
    await expect(cardNamed(page, 'capture.png')).toHaveCount(0);
    await openDockReferences(other);
    await expect(other.locator('.aimo-dock-ref-name')).toContainText(['Perspective']);
  } finally { await other.close(); host.socket.close(); }
});
