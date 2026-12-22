// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { expect, test, type Page } from '@playwright/test';
import type { CanvasTaskArea, Message, Run } from '@aimo/contracts';
import { canvasMenu, emptyPanePoint, openScenarioProject, selectCard, settledTurns, submitIntent, uploadThroughBrowser } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const areaOf = async (page: Page): Promise<CanvasTaskArea> => (await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json());
const saved = (page: Page) => expect(page.locator('.design-save-state')).toHaveText('已保存');
const taskCards = (page: Page) => page.locator('.design-resource-card.kind-task');
const proposal = (page: Page) => page.locator('.row-area-suggestion .row-canvas-edit-proposal');
const undo = (page: Page) => page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true });

async function mode(page: Page, value: 'yolo' | 'auto') {
  const settings = page.locator('details.design-task-settings').filter({ has: page.getByLabel('任务执行方式', { exact: true }) });
  await settings.locator('summary').click();
  await settings.getByLabel('任务执行方式', { exact: true }).selectOption(value);
  await settings.locator('summary').click();
  await saved(page);
}

async function edit(page: Page, options: Record<string, unknown>) {
  const accepted = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
  const intent = '[E2E:canvas-edit] ' + JSON.stringify(options);
  if (test.info().config.metadata.canvasFast) {
    if (Array.isArray(options.names)) {
      const point = await emptyPanePoint(page); expect(point).toBeTruthy();
      await page.mouse.click(point!.x, point!.y);
    }
    await canvasMenu(page, '用 AI 整理…');
    const dialog = page.getByRole('dialog', { name: '用 AI 整理画布', exact: true });
    await expect(dialog).toBeVisible(); await dialog.getByLabel('如何排列？', { exact: true }).fill(intent);
    if (options.title === '立面比较') await page.screenshot({ path: test.info().outputPath('canvas-arrangement-dialog.png') });
    await dialog.getByRole('button', { name: '整理画布', exact: true }).click();
  } else await submitIntent(page, intent);
  const { receipt } = await (await accepted).json();
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${receipt.runId}`)).json() as Run).phase, { timeout: 30_000 }).toBe('terminal');
  const run = await (await page.request.get(`/api/v1/runs/${receipt.runId}`)).json() as Run;
  const diagnostics = run.outcome === 'succeeded' ? undefined : await (await page.request.get(`/api/v1/runs/${receipt.runId}/diagnostics`)).json();
  expect(run.outcome, JSON.stringify({ run, diagnostics })).toBe('succeeded');
  if (test.info().config.metadata.canvasFast) {
    const evidence = JSON.parse(readFileSync(resolve('.aimo-build/e2e-model-inputs', run.runId + '.json'), 'utf8'));
    expect(evidence.model, 'the edit must use the qualified fast role, not an ordinary parent fallback').toBe('canvasPlanner');
    expect(evidence.input.mode).toBe('canvas-only');
    const usageResponse = await page.request.get('/api/v1/account/usage'); expect(usageResponse.ok()).toBeTruthy();
    const usage = await usageResponse.json();
    expect(usage.models.some((model: { model: string; calls: number }) => model.model === 'canvasPlanner' && model.calls > 0), 'real fast-role model ledger must appear in account usage').toBeTruthy();
  }
  const conversation = await (await page.request.get(`/api/v1/conversations/${run.conversationId}`)).json();
  const messages = conversation.messages as Message[];
  const message = messages.find(message => message.runId === run.runId && message.tool?.name === 'aimo_canvas_edit' && message.messageId.startsWith(`canvas-edit:${run.runId}:`));
  expect(message, 'real canvas tool publishes the edit evidence').toBeTruthy();
  return JSON.parse(message!.text);
}

const names = ['立面甲.png', '立面乙.png', '立面丙.png'];
async function threeCards(page: Page, title: string) {
  await openScenarioProject(page, title);
  for (const name of names) await uploadThroughBrowser(page, name, 'image/png', scenarioPng('reference'));
  await saved(page);
  return (await areaOf(page)).placements;
}

test('yolo lists three cards, groups them with AI authorship and undoes the whole edit', async ({ page }) => {
  const before = await threeCards(page, 'AI group and undo');
  await mode(page, 'yolo');
  const result = await edit(page, { op: 'group', names, title: '立面比较', reason: '把这三张放一组' });
  expect(result.status).toBe('applied');
  const group = page.getByRole('region', { name: '分组 立面比较', exact: true });
  await expect(group).toBeVisible();
  await expect(group.locator('..').locator('.canvas-author-chip')).toHaveAttribute('data-author', 'agent');
  const area = await areaOf(page), frame = area.placements.find(p => p.resourceRef.kind === 'group')!;
  expect(area.placements.filter(p => p.parentPlacementId === frame.placementId).map(p => p.placementId).sort()).toEqual(before.map(p => p.placementId).sort());
  await expect(undo(page)).toHaveAttribute('title', /AI 编辑/);
  await undo(page).click();
  await expect(group).toHaveCount(0); await saved(page);
  const restored = await areaOf(page);
  for (const placement of before) expect(restored.placements.find(p => p.placementId === placement.placementId)).toEqual(placement);
});

test('ordinary generation does not probe canvasPlanner even with existing canvas cards', async ({ page }) => {
  test.skip(!test.info().config.metadata.canvasFast, 'explicit fast route regression');
  await threeCards(page, 'Ordinary generation stays ordinary');
  const accepted = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
  await submitIntent(page, '[E2E:no-file] Ordinary generation without a typed canvas command');
  const { receipt } = await (await accepted).json();
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${receipt.runId}`)).json() as Run).phase).toBe('terminal');
  const evidence = JSON.parse(readFileSync(resolve('.aimo-build/e2e-model-inputs', receipt.runId + '.json'), 'utf8'));
  expect(evidence.model).toBe('parent');
  // A probe would leave a retained canvas model entry even if ordinary generation later succeeded.
  expect(existsSync(resolve('.aimo-build/e2e-model-inputs', receipt.runId + '.canvas.json'))).toBe(false);
});

test('an AI move of an automatic row card stays at its new position after reload', async ({ page }) => {
  await openScenarioProject(page, 'AI move persists'); await mode(page, 'yolo');
  await submitIntent(page, '[E2E:no-file] 自动行卡'); await settledTurns(page, 1);
  const before = (await areaOf(page)).placements.find(p => p.resourceRef.kind === 'task')!;
  await selectCard(taskCards(page).first());
  const position = { x: 920, y: 580 };
  const result = await edit(page, { op: 'move', position, reason: '移动自动行卡' });
  expect(result.status).toBe('applied');
  await expect(undo(page)).toHaveAttribute('title', /AI 编辑/);
  const node = page.locator(`.react-flow__node[data-id="${before.placementId}"]`);
  await expect(node).toHaveAttribute('style', /translate\(920px, 580px\)/);
  await page.reload();
  await expect(node).toHaveAttribute('style', /translate\(920px, 580px\)/);
  expect((await areaOf(page)).placements.find(p => p.placementId === before.placementId)!.position).toEqual(position);
});

test('ask shows a proposal in the area slot and applying it creates a human-authored group', async ({ page }) => {
  const before = await threeCards(page, 'AI ask proposal'); await mode(page, 'auto');
  const result = await edit(page, { op: 'group', names, title: '待确认分组', reason: '把这三张放一组' });
  expect(result.status).toBe('suggested');
  expect((await areaOf(page)).placements.filter(p => p.resourceRef.kind !== 'task')).toEqual(before);
  await expect(proposal(page)).toContainText('AI 建议编辑 · 待确认');
  await expect(page.locator('.design-group-box')).toHaveCount(0);
  await proposal(page).getByRole('button', { name: '应用', exact: true }).click();
  const group = page.getByRole('region', { name: '分组 待确认分组', exact: true });
  await expect(group).toBeVisible(); await saved(page);
  await expect(group.locator('..').locator('.canvas-author-chip')).toHaveAttribute('data-author', 'human');
  await expect(proposal(page)).toHaveCount(0);
});

test('yolo touching a human-placed card without naming it becomes a proposal', async ({ page }) => {
  await openScenarioProject(page, 'Protect human arrangement'); await mode(page, 'yolo');
  await submitIntent(page, '[E2E:no-file] 人工安排的原卡'); await settledTurns(page, 1);
  const card = taskCards(page).first(); await selectCard(card); await saved(page);
  const original = (await areaOf(page)).placements.find(p => p.resourceRef.kind === 'task')!;
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await areaOf(page)).placements.find(p => p.placementId === original.placementId)!.position).not.toEqual(original.position);
  await saved(page);
  const before = (await areaOf(page)).placements.find(p => p.resourceRef.kind === 'task')!;
  const result = await edit(page, { op: 'move', position: { x: 900, y: 600 }, reason: '调整布局' });
  expect(result.status).toBe('suggested');
  expect(result.protected).toContainEqual({ placementId: before.placementId, why: 'human_edit' });
  await expect(proposal(page)).toContainText('AI 建议编辑 · 待确认');
  expect((await areaOf(page)).placements.find(p => p.placementId === before.placementId)).toEqual(before);
  await expect(proposal(page).getByRole('button', { name: '应用', exact: true })).toBeEnabled();
});
