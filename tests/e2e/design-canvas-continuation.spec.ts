// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { expect, test, type Page } from '@playwright/test';
import { workspace } from './canvas-helpers.js';
import { canvasMenu, cardMenu, openAttentionFolds, selectCard, settledTurns, submitIntent, uploadThroughBrowser, useAsInput } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';

const taskCards = (page: Page) => page.locator('.react-flow__node:not(.stage-strip-node) .design-resource-card.kind-task');
// Finished turns outside the dock's circle fold into attention strips; opening them keeps them open for the session.
const finished = (page: Page, count: number) => settledTurns(page, count, taskCards(page));
const surface = (page: Page) => page.getByRole('region', { name: '分层设计画布' });

test('两区后打开故事板看到两条', async ({ page }) => {
  await workspace(page, 'Project storyboard');
  const firstArea = await page.getByLabel('当前任务区').inputValue();
  await submitIntent(page, '[E2E:no-file] 第一阶段');
  await finished(page, 1);
  await canvasMenu(page, '新建任务区…');
  const create = page.getByRole('dialog', { name: '新建任务区', exact: true });
  await create.getByLabel('名称', { exact: true }).fill('第二阶段');
  await create.getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.getByLabel('当前任务区')).not.toHaveValue(firstArea);
  const secondArea = await page.getByLabel('当前任务区').inputValue();
  await submitIntent(page, '[E2E:no-file] 第二阶段');
  await finished(page, 1);
  const before = await Promise.all([firstArea, secondArea].map(async id => (await page.request.get(`/api/v1/task-areas/${id}`)).json()));
  const writes: string[] = [];
  page.on('request', request => { if (request.method() === 'PATCH' && /\/task-areas\//.test(request.url())) writes.push(request.url()); });

  const entry = page.getByRole('button', { name: '故事板', exact: true });
  await entry.click();
  const storyboard = page.getByRole('dialog', { name: '故事板', exact: true });
  await expect(storyboard.getByRole('listitem')).toHaveCount(2);
  await expect(storyboard.locator('.stage-strip-count')).toHaveText(['1 轮', '1 轮']);
  await expect(storyboard.locator('.stage-strip-deliverable')).toContainText(['已结束 1', '已结束 1']);
  await expect(storyboard.locator('.stage-strip-thumbnail')).toHaveCount(0);
  await expect(entry).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape'); await expect(storyboard).toHaveCount(0);
  await expect(entry).toBeFocused();
  await entry.click(); await entry.click(); await expect(storyboard).toHaveCount(0);
  await entry.click();
  await storyboard.locator(`[data-area-id="${firstArea}"] button`).focus();
  await page.keyboard.press('Enter');
  await expect(storyboard).toHaveCount(0); await expect(page.getByLabel('当前任务区')).toHaveValue(firstArea);
  await entry.click(); await storyboard.getByRole('button', { name: '进入任务区 第二阶段', exact: true }).click();
  await expect(storyboard).toHaveCount(0); await expect(page.getByLabel('当前任务区')).toHaveValue(secondArea);
  const after = await Promise.all([firstArea, secondArea].map(async id => (await page.request.get(`/api/v1/task-areas/${id}`)).json()));
  expect(after).toEqual(before); expect(writes).toEqual([]);
});

test('a finished turn continues below, a new direction starts to the right, and both survive reload', async ({ page }) => {
  await workspace(page, 'Task continuation');
  const dock = page.getByRole('region', { name: '设计对话', exact: true });
  await expect(dock.locator('.aimo-dock-address-row')).toHaveCount(1);
  await expect(dock.locator('.aimo-dock-input-row')).toHaveCount(1);
  // The address row also carries the constraint chip; the composer still has one submit action.
  await expect(dock.locator('.aimo-dock-input-row').getByRole('button')).toHaveCount(1);
  await expect(dock).not.toContainText(/刷新宿主|复核义务|宿主快照更新时间|执行进度/);
  await submitIntent(page, '[E2E:no-file] 第一步：确定体量');
  await finished(page, 1);

  await selectCard(taskCards(page).first());
  await expect(page.locator('.aimo-dock-address')).toContainText('第一步：确定体量');
  await submitIntent(page, '[E2E:no-file] 第二步：细化立面');
  await finished(page, 2);
  await expect(page.getByRole('list', { name: '本轮引用', exact: true }).getByRole('listitem')).toHaveCount(0);
  await expect(page.locator('.design-edge-lineage:not(.is-fork)')).toHaveCount(1);

  await selectCard(taskCards(page).first());
  await cardMenu(page, taskCards(page).first(), '新方向');
  const branch = page.getByRole('dialog', { name: '新方向', exact: true });
  await branch.getByLabel('说', { exact: true }).fill('[E2E:no-file] 分支：尝试退台');
  await branch.getByRole('button', { name: '确认', exact: true }).click();
  await finished(page, 3);
  await expect(page.locator('.design-edge-lineage.is-fork')).toHaveCount(0);

  const areaId = await page.getByLabel('当前任务区').inputValue();
  const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as { discussionRefs: string[]; runRefs: string[]; placements: Array<{ resourceRef: { kind: string; resourceId: string }; position: { x: number; y: number }; width: number; height: number }> };
  expect(area.discussionRefs).toHaveLength(2);
  const runs = await Promise.all(area.runRefs.map(async runId => (await page.request.get(`/api/v1/runs/${runId}`)).json() as Promise<{ conversationId: string; frozenInput: { previousRunId?: string } }>));
  expect(runs.map(run => run.frozenInput.previousRunId ?? null)).toEqual([null, area.runRefs[0], null]);
  expect(runs[1]!.conversationId).toBe(runs[0]!.conversationId);
  expect(runs[2]!.conversationId).not.toBe(runs[0]!.conversationId);

  const intentions = area.runRefs.map(id => area.placements.find(card => card.resourceRef.kind === 'task' && card.resourceRef.resourceId === id)!);
  expect(intentions[1]!.position.x).toBe(intentions[0]!.position.x);
  expect(intentions[1]!.position.y).toBeGreaterThanOrEqual(intentions[0]!.position.y + intentions[0]!.height + 60);
  expect(intentions[2]!.position.x).toBeGreaterThanOrEqual(Math.max(...intentions.slice(0, 2).map(card => card.position.x + card.width)));
  await expect(page.getByRole('list', { name: '本轮引用', exact: true }).getByRole('listitem')).toHaveCount(0);
  await page.reload();
  await expect(taskCards(page).first()).toBeVisible(); await openAttentionFolds(page);
  await expect(page.locator('.design-edge-lineage')).toHaveCount(1);
  const restored = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  expect(restored.placements.filter((card: { resourceRef: { kind: string } }) => card.resourceRef.kind === 'task').map((card: { position: unknown }) => card.position)).toEqual(intentions.map(card => card.position));
});

test('finished work folds into a stage strip when zoomed out and can be wrapped into a container', async ({ page }) => {
  await workspace(page, 'Stage strip');
  await submitIntent(page, '[E2E:no-file] 阶段一');
  await finished(page, 1);
  await submitIntent(page, '[E2E:no-file] 阶段二');
  await finished(page, 2);

  // Legible zoom: cards first drop their bodies with enlarged titles, and only fold into the strip once too narrow for a label.
  const transforms = () => page.locator('.react-flow__node:not(.stage-strip-node):not(.row-fold-strip)').evaluateAll(nodes => nodes.map(node => `${node.getAttribute('data-id')} ${(node as HTMLElement).style.transform}`));
  const placed = await transforms();
  const strip = page.locator('.react-flow__node.stage-strip-node');
  let titled = false;
  for (let step = 0; step < 16 && !(await strip.isVisible()); step++) {
    await page.locator('.react-flow__controls-zoomout').click();
    const state = await page.evaluate(() => {
      const flow = document.querySelector<HTMLElement>('.design-flow-surface')!, title = flow.querySelector<HTMLElement>('.react-flow__node:not(.stage-strip-node) .design-resource-card.kind-task:not(.is-collapsed) .card-title');
      const bucket = title?.closest('.react-flow__node')?.className.match(/\bsize-([sml])\b/)?.[1];
      return { body: !!bucket && flow.classList.contains(`body-${bucket}`), zoom: Number(flow.style.getPropertyValue('--zoom')), title: title && bucket && title.getClientRects().length ? parseFloat(getComputedStyle(title).fontSize) : undefined, cap: (title?.closest<HTMLElement>('.design-resource-card')?.clientWidth ?? 0) * .12 };
    });
    if (!state.body && state.title !== undefined && !(await strip.isVisible())) { titled = true; expect(state.title * state.zoom >= 11.9 || Math.abs(state.title - state.cap) < .5, `title ${state.title}px at zoom ${state.zoom}`).toBe(true); }
  }
  expect(titled, 'a title-only step precedes the fold').toBe(true);
  await expect(strip).toBeVisible();
  await expect(surface(page)).toHaveClass(/zoom-overview/);
  await expect(strip).toContainText('已完成 2 项任务');
  const goal = await strip.evaluate(node => { const flow = node.closest<HTMLElement>('.design-flow-surface')!, title = node.querySelector<HTMLElement>('.stage-strip-goal')!;
    return { size: parseFloat(getComputedStyle(title).fontSize), zoom: Number(flow.style.getPropertyValue('--zoom')), height: (node as HTMLElement).offsetHeight, fits: title.scrollHeight <= title.clientHeight + 1, nowrap: getComputedStyle(title).whiteSpace === 'nowrap' }; });
  if (goal.height >= 100) expect(goal.size * goal.zoom).toBeGreaterThanOrEqual(11.9);
  expect(goal.nowrap && goal.fits).toBe(true);
  expect(await transforms(), 'zoom never moves a card').toEqual(placed);
  await strip.getByRole('button', { name: '收进容器', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '建组' });
  await dialog.getByLabel('分组名称').fill('体量阶段'); await dialog.getByRole('button', { name: '确认', exact: true }).click();
  const group = page.locator('.design-group-box');
  await expect(group).toHaveCount(1);
  await expect(group).toContainText('体量阶段');

  for (let step = 0; step < 12 && !(await surface(page).getAttribute('class'))?.includes('zoom-detail'); step++) await page.locator('.react-flow__controls-zoomin').click();
  await group.getByRole('button', { name: '展开分组 体量阶段', exact: true }).click();
  await expect(taskCards(page)).toHaveCount(2);
  const before = await taskCards(page).first().boundingBox();
  await group.getByRole('button', { name: '收起分组 体量阶段', exact: true }).click();
  await expect(taskCards(page)).toHaveCount(0);
  await group.getByRole('button', { name: '展开分组 体量阶段', exact: true }).click();
  await expect(taskCards(page)).toHaveCount(2);
  expect(await taskCards(page).first().boundingBox()).toEqual(before);
});

test('a task still in progress branches without waiting and without disturbing it', async ({ page }) => {
  await workspace(page, 'Branch while running');
  await submitIntent(page, '[E2E:no-file] 先确定体量');
  await finished(page, 1);
  await submitIntent(page, '[E2E:preview-hold] 继续生成下一版');
  await expect.poll(async () => { await openAttentionFolds(page); return taskCards(page).count(); }).toBe(2);
  const waiting = taskCards(page).nth(1);
  await expect(waiting.locator('.task-status-chip')).not.toHaveClass(/is-completed/);

  await cardMenu(page, waiting, '新方向');
  const branch = page.getByRole('dialog', { name: '新方向', exact: true });
  await branch.getByLabel('说', { exact: true }).fill('[E2E:no-file] 同时试另一种立面');
  await branch.getByRole('button', { name: '确认', exact: true }).click();
  await expect.poll(async () => { await openAttentionFolds(page); return taskCards(page).count(); }).toBe(3);
  // The branch finishes outside the dock's circle (the dock still addresses the waiting turn) and may fold; open it.
  await expect.poll(async () => { await openAttentionFolds(page); return taskCards(page).filter({ hasText: '同时试另一种立面' }).locator('.task-status-chip.is-completed').count(); }, { timeout: 20_000 }).toBe(1);
  await expect(waiting.locator('.task-status-chip')).not.toHaveClass(/is-completed/);
  await expect(page.locator('.design-edge-lineage.is-fork')).toHaveCount(0);
  const area = await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json();
  const positions = area.placements.filter((card: { resourceRef: { kind: string } }) => card.resourceRef.kind === 'task');
  expect(positions[2].position.x).toBeGreaterThan(positions[1].position.x);
});

type AreaCards = { placements: Array<{ placementId: string; parentPlacementId?: string; collapsed: boolean; resourceRef: { kind: string; resourceId: string } }> };
const areaCards = async (page: Page): Promise<AreaCards> => (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json();

test('card ownership: wrapping a stage takes each turn\'s results into the group, not only the intent cards', async ({ page }) => {
  await workspace(page, 'Stage wrap with results');
  await submitIntent(page, '[E2E:report] 阶段一：出一张图');
  await finished(page, 1);
  await submitIntent(page, '[E2E:report] 阶段二：再出一张图');
  await finished(page, 2);
  await expect.poll(async () => (await areaCards(page)).placements.filter(card => card.resourceRef.kind === 'artifact').length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  const results = (await areaCards(page)).placements.filter(card => card.resourceRef.kind === 'artifact').map(card => card.placementId);

  const strip = page.locator('.react-flow__node.stage-strip-node').filter({ hasText: '已完成 2 项任务' });
  for (let step = 0; step < 16 && !(await strip.isVisible()); step++) await page.locator('.react-flow__controls-zoomout').click();
  await expect(strip).toBeVisible();
  await expect(surface(page)).toHaveClass(/zoom-overview/);
  for (const id of results) await expect(page.locator(`.react-flow__node[data-id="${id}"]`)).toHaveClass(/is-stage-member/);
  await strip.getByRole('button', { name: '收进容器', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '建组' });
  await dialog.getByLabel('分组名称').fill('出图阶段'); await dialog.getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.locator('.design-group-box')).toHaveCount(1);

  await expect.poll(async () => {
    const { placements } = await areaCards(page), group = placements.find(card => card.resourceRef.kind === 'group');
    const inside = (kind: string) => placements.filter(card => card.resourceRef.kind === kind).every(card => card.parentPlacementId === group?.placementId);
    return !!group && inside('task') && results.every(id => placements.find(card => card.placementId === id)?.parentPlacementId === group.placementId);
  }).toBe(true);
});

test('card ownership: folding a turn that is still running hides its cards behind one strip, and expanding restores them', async ({ page }) => {
  await workspace(page, 'Fold running turn');
  await submitIntent(page, '[E2E:report] 先出一张图');
  await finished(page, 1);
  await submitIntent(page, '[E2E:preview-hold] 继续生成下一版');
  await expect.poll(async () => { await openAttentionFolds(page); return taskCards(page).count(); }).toBe(2);
  const running = taskCards(page).filter({ hasText: '继续生成下一版' });
  await expect(running.locator('.task-status-chip')).not.toHaveClass(/is-completed/);
  await cardMenu(page, running, '折叠卡片');
  const strip = page.locator('.react-flow__node.row-fold-strip:not(.is-attention-fold)');
  await expect(strip).toHaveCount(1);
  await expect(strip).toContainText('进行中');
  await expect(running).toHaveCount(0);
  const { placements } = await areaCards(page), folded = placements.find(card => card.resourceRef.kind === 'task' && card.collapsed);
  expect(folded).toBeTruthy();
  // Its pending result slots fold with it.
  await expect(page.locator(`.react-flow__node[data-id^="row-slot:${folded!.resourceRef.resourceId}:"]`)).toHaveCount(0);
  await strip.locator('.stage-strip-open').click();
  await expect(strip).toHaveCount(0);
  await expect(taskCards(page).filter({ hasText: '继续生成下一版' })).toHaveCount(1);
});

test('card ownership: an upload two turns read stays in place until both turns are folded', async ({ page }) => {
  await workspace(page, 'Shared upload');
  await uploadThroughBrowser(page, '共用参考.png', 'image/png', scenarioPng('reference'));
  const upload = page.locator('.react-flow__node .design-resource-card').filter({ hasText: '共用参考.png' });
  await useAsInput(page, upload);
  await submitIntent(page, '[E2E:no-file] 第一轮读参考');
  await finished(page, 1);
  await useAsInput(page, upload);
  await submitIntent(page, '[E2E:no-file] 第二轮也读参考');
  await finished(page, 2);
  const area = await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json() as { runRefs: string[] };
  const runs = await Promise.all(area.runRefs.map(async id => (await page.request.get(`/api/v1/runs/${id}`)).json() as Promise<{ frozenInput: { inputArtifactRefs: unknown[]; inputResourceIds?: unknown[] } }>));
  for (const run of runs) expect(run.frozenInput.inputArtifactRefs.length + (run.frozenInput.inputResourceIds?.length ?? 0)).toBeGreaterThan(0);

  const strips = page.locator('.react-flow__node.row-fold-strip:not(.is-attention-fold)');
  await openAttentionFolds(page);
  await cardMenu(page, taskCards(page).filter({ hasText: '第一轮读参考' }), '折叠卡片');
  await expect(strips).toHaveCount(1);
  await expect(upload).toBeVisible();
  await openAttentionFolds(page);
  await cardMenu(page, taskCards(page).filter({ hasText: '第二轮也读参考' }), '折叠卡片');
  await expect(strips).toHaveCount(2);
  await expect(upload).toHaveCount(0);
});
