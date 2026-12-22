// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import type { Artifact, CanvasTaskArea } from '@aimo/contracts';
import { emptyPanePoint, openScenarioProject, projectArtifacts, selectCard, uploadThroughBrowser } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';

// aimo-card-adaptive-visuals: drag-resize (one undoable edit) and text cards that fit their content.
const NOTE_MEDIA_TYPE = 'text/vnd.aimo.note+markdown';
const saved = (page: Page) => expect(page.locator('.design-save-state')).toHaveText('已保存');
const areaOf = async (page: Page): Promise<CanvasTaskArea> => (await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json()) as CanvasTaskArea;
const placementOf = async (page: Page, id: string) => (await areaOf(page)).placements.find(value => value.placementId === id)!;
const shownHeight = (node: Locator) => node.evaluate(element => parseFloat((element as HTMLElement).style.height));
const dragHandle = async (page: Page, node: Locator, corner: string, dx: number, dy: number) => {
  const handle = node.locator(`.react-flow__resize-control.handle.${corner}`);
  await expect(handle).toBeVisible();
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 10 }); await page.mouse.up();
};

test('a note fits its text, a drag-resize is one undoable edit, and 恢复自动尺寸 fits it again', async ({ page }) => {
  await openScenarioProject(page, 'Card size note');
  await page.getByRole('toolbar', { name: '画布工具' }).getByRole('button', { name: '便签', exact: true }).click();
  const point = await emptyPanePoint(page); expect(point).toBeTruthy();
  await page.mouse.click(point!.x, point!.y);
  const draft = page.getByRole('article', { name: '新便签' });
  await draft.getByRole('textbox', { name: '便签内容' }).fill('立面\n短');
  await draft.getByRole('button', { name: '保存', exact: true }).click();
  await expect(draft).toHaveCount(0);
  await expect(page.locator('.design-resource-card.kind-note')).toBeVisible();
  await saved(page);
  const note = (await projectArtifacts(page)).find((value: Artifact) => value.mediaType === NOTE_MEDIA_TYPE)!;
  const stored = (await areaOf(page)).placements.find(value => value.resourceRef.kind === 'artifact' && value.resourceRef.resourceId === note.artifactId)!;
  const node = page.locator(`.react-flow__node[data-id="${stored.placementId}"]`);
  const card = node.locator('.design-resource-card');

  // Short text: shown shorter than the saved box, never below the fit minimum; the saved box is unchanged.
  await expect(card).toHaveClass(/is-fitting/);
  await expect.poll(() => shownHeight(node)).toBeLessThan(stored.height);
  expect(await shownHeight(node)).toBeGreaterThanOrEqual(140);
  expect((await placementOf(page, stored.placementId)).height).toBe(stored.height);

  // Resize from the bottom-right corner: one PATCH, marked manual, shown at the saved size.
  let saves = 0;
  page.on('request', request => { if (request.method() === 'PATCH' && /\/api\/v1\/task-areas\/[^/]+$/.test(new URL(request.url()).pathname)) saves++; });
  await selectCard(card);
  await dragHandle(page, node, 'bottom.right', 120, 160);
  await expect.poll(async () => (await placementOf(page, stored.placementId)).sizing).toBe('manual');
  await saved(page);
  const resized = await placementOf(page, stored.placementId);
  expect(resized.width).toBeGreaterThan(stored.width);
  expect(resized.position).toEqual(stored.position);
  expect(saves, 'one resize is one area edit').toBe(1);
  await expect(card).not.toHaveClass(/is-fitting/);
  await expect.poll(() => shownHeight(node)).toBe(resized.height);

  // Undo returns the saved box without the manual mark; redo brings the resize back.
  await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+z');
  await expect.poll(async () => { const value = await placementOf(page, stored.placementId); return [value.width, value.height, value.sizing]; }).toEqual([stored.width, stored.height, undefined]);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(async () => (await placementOf(page, stored.placementId)).sizing).toBe('manual');
  await saved(page);

  // 恢复自动尺寸 is offered only for a hand-sized card and removes the mark.
  await card.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '恢复自动尺寸' }).click();
  await expect.poll(async () => (await placementOf(page, stored.placementId)).sizing).toBeUndefined();
  await expect(card).toHaveClass(/is-fitting/);
  await card.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: '恢复自动尺寸' })).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('an image card keeps its box and resizes from the top edge in one edit', async ({ page }) => {
  await openScenarioProject(page, 'Card size image');
  await uploadThroughBrowser(page, '甲方案.png', 'image/png', scenarioPng('reference'));
  await saved(page);
  const placement = (await areaOf(page)).placements[0]!;
  const node = page.locator(`.react-flow__node[data-id="${placement.placementId}"]`), card = node.locator('.design-resource-card');
  await expect(card).not.toHaveClass(/is-fitting/);
  expect(await shownHeight(node)).toBe(placement.height);
  await selectCard(card);
  await expect(node.locator('.react-flow__resize-control.handle')).toHaveCount(4);
  // Resizing from the top edge moves the card up in the same edit (the inspector covers the left corners).
  await dragHandle(page, node, 'top.right', 60, -40);
  await expect.poll(async () => (await placementOf(page, placement.placementId)).sizing).toBe('manual');
  const moved = await placementOf(page, placement.placementId);
  expect(moved.position.x).toBe(placement.position.x); expect(moved.position.y).toBeLessThan(placement.position.y);
  expect(moved.width).toBeGreaterThan(placement.width); expect(moved.height).toBeGreaterThan(placement.height);
});
