// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import type { CanvasTaskArea } from '@aimo/contracts';
import { openScenarioProject, selectCard, uploadThroughBrowser } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';

const card = (page: Page, title: string) => page.locator('.design-resource-card').filter({ hasText: title });
const areaOf = async (page: Page): Promise<CanvasTaskArea> => (await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json()) as CanvasTaskArea;
const positions = async (page: Page) => Object.fromEntries((await areaOf(page)).placements.map(value => [value.placementId, value.position]));
const saved = (page: Page) => expect(page.locator('.design-save-state')).toHaveText('已保存');
/** Area saves and anything that could start work: canvas actions, runs, document actions. */
const watch = (page: Page) => {
  const seen = { areaSaves: 0, runs: 0 };
  page.on('request', request => {
    if (request.method() === 'PATCH' && /\/api\/v1\/task-areas\/[^/]+$/.test(new URL(request.url()).pathname)) seen.areaSaves++;
    if (request.method() === 'POST' && /\/(?:runs|actions|document-actions)$/.test(new URL(request.url()).pathname)) seen.runs++;
  });
  return seen;
};
const dragHeader = async (page: Page, target: Locator, dx: number, dy: number) => {
  const box = await target.locator('header').boundingBox(); expect(box).not.toBeNull();
  await page.mouse.move(box!.x + 60, box!.y + 12); await page.mouse.down();
  await page.mouse.move(box!.x + 60 + dx, box!.y + 12 + dy, { steps: 8 }); await page.mouse.up();
};
const twoCards = async (page: Page, name: string) => {
  await openScenarioProject(page, name);
  await uploadThroughBrowser(page, '甲方案.png', 'image/png', scenarioPng('reference'));
  await uploadThroughBrowser(page, '乙方案.png', 'image/png', scenarioPng('revision-a'));
  await saved(page);
  return { area: await areaOf(page) };
};
const selectBoth = async (page: Page, a: Locator, b: Locator) => {
  await selectCard(a); await b.locator('header').click({ modifiers: ['Shift'] });
  await expect(page.getByRole('toolbar', { name: '多选操作' })).toContainText('已选择 2 张卡片');
  await expect(page.locator('.design-resource-card.is-selected')).toHaveCount(2);
  await saved(page); // Selection now saves the turn reference before the next edit.
};

test('a multi-card drag saves every moved card in one edit, and undo/redo move them together', async ({ page }) => {
  const seen = watch(page);
  const { area } = await twoCards(page, 'Group move and undo');
  const [first, second] = area.placements.map(value => value.placementId);
  const a = page.locator(`.react-flow__node[data-id="${first}"] .design-resource-card`), b = page.locator(`.react-flow__node[data-id="${second}"] .design-resource-card`);
  const before = await positions(page);
  await selectBoth(page, a, b);
  const saves = seen.areaSaves;
  await dragHeader(page, a, 120, 80);
  await expect.poll(async () => (await positions(page))[second!]).not.toEqual(before[second!]);
  await saved(page);
  const moved = await positions(page);
  const delta = (id: string) => ({ x: moved[id]!.x - before[id]!.x, y: moved[id]!.y - before[id]!.y });
  expect(delta(first!)).toEqual(delta(second!));
  expect(delta(first!).x).toBeGreaterThan(50); expect(delta(first!).y).toBeGreaterThan(30);
  expect(seen.areaSaves - saves, 'one drop is one area edit').toBe(1);
  // Both stay selected after the drop, so the selection is still one unit.
  await expect(page.locator('.design-resource-card.is-selected')).toHaveCount(2);

  // Undo with the keyboard returns both cards together; redo with the toolbar moves both again.
  await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+z');
  await expect.poll(() => positions(page)).toEqual(before);
  await saved(page);
  await page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '重做', exact: true }).click();
  await expect.poll(() => positions(page)).toEqual(moved);
  await saved(page);
  await page.reload();
  await expect(card(page, '甲方案.png')).toBeVisible();
  expect(await positions(page)).toEqual(moved);
  // Grabbing an unselected card moves only that card, even while another card is selected.
  await selectCard(a); await expect(a).toHaveClass(/is-selected/);
  await dragHeader(page, b, 0, 90);
  await expect.poll(async () => (await positions(page))[second!]).not.toEqual(moved[second!]);
  expect((await positions(page))[first!]).toEqual(moved[first!]);
  expect(seen.runs, 'moving and undoing never start work').toBe(0);
});

test('removing a selection is one undo step and undo restores the same cards after a save', async ({ page }) => {
  const seen = watch(page);
  const { area } = await twoCards(page, 'Remove and undo');
  const a = card(page, '甲方案.png'), b = card(page, '乙方案.png');
  await selectBoth(page, a, b);
  await page.keyboard.press('Delete');
  await expect(page.getByRole('dialog')).toContainText('选中的 2 张卡片');
  await page.getByRole('button', { name: '移出', exact: true }).click();
  await expect(page.locator('.design-resource-card')).toHaveCount(0);
  await saved(page);
  expect((await areaOf(page)).placements).toEqual([]);
  const undo = page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true });
  await expect(undo).toHaveAttribute('title', /撤销移出 2 张卡片/);
  await undo.click();
  await expect(page.locator('.design-resource-card')).toHaveCount(2);
  await saved(page);
  expect((await areaOf(page)).placements).toEqual(area.placements);
  await page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '重做', exact: true }).click();
  await expect(page.locator('.design-resource-card')).toHaveCount(0);
  await saved(page);
  await page.keyboard.press('Control+Shift+z'); // nothing left to redo
  await page.keyboard.press('Control+z');
  await expect(page.locator('.design-resource-card')).toHaveCount(2);
  await saved(page);
  await page.reload();
  await expect(page.locator('.design-resource-card')).toHaveCount(2);
  expect((await areaOf(page)).placements).toEqual(area.placements);
  expect(seen.runs).toBe(0);
});

test('typing Chinese with an input method in the dock or a field never triggers canvas shortcuts', async ({ page }) => {
  const seen = watch(page);
  const { area } = await twoCards(page, 'IME guard');
  const a = card(page, '甲方案.png'), b = card(page, '乙方案.png');
  // Give undo something to act on, so a leaked Ctrl+Z would visibly move a card.
  await selectCard(b); await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await areaOf(page)).revision).toBeGreaterThan(area.revision);
  await saved(page);
  await selectCard(a);
  const baseline = await areaOf(page);
  const undo = page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true });
  await expect(undo).toHaveAttribute('title', /撤销微调位置/);
  const cdp = await page.context().newCDPSession(page);
  const compose = async (field: Locator, reading: string, text: string, keys: string[]) => {
    await field.click();
    await cdp.send('Input.imeSetComposition', { text: reading, selectionStart: reading.length, selectionEnd: reading.length });
    // Record how the page sees each key, to prove they arrive while the input method is composing.
    await field.evaluate(element => { const seenKeys: boolean[] = []; (window as unknown as { imeKeys: boolean[] }).imeKeys = seenKeys; element.addEventListener('keydown', event => seenKeys.push(event.isComposing || event.keyCode === 229)); });
    for (const key of keys) await page.keyboard.press(key);
    // Modifier keys add their own keydowns; every one of them must arrive as composing.
    const composing = await page.evaluate(() => (window as unknown as { imeKeys: boolean[] }).imeKeys);
    expect(composing.length).toBeGreaterThanOrEqual(keys.length);
    expect(composing.every(Boolean)).toBe(true);
    await cdp.send('Input.imeSetComposition', { text: reading, selectionStart: reading.length, selectionEnd: reading.length });
    await cdp.send('Input.insertText', { text });
  };
  const keys = ['Delete', 'Backspace', 'Control+z', 'Control+Shift+z', 'Control+y', 'ArrowLeft', 'Shift+Digit1', 'Escape'];
  const dock = page.locator('.aimo-dock-textarea');
  await compose(dock, 'shejifangan', '设计方案', keys);
  await expect(dock).toHaveValue(/设计方案/);
  // Committing with Enter inside the composition window never submits.
  await compose(dock, 'queren', '确认', ['Enter']);
  await expect(dock).toHaveValue(/确认/);
  // Native text undo inside the dock edits only the text.
  await dock.press('Control+z');
  await expect(a).toHaveClass(/is-selected/);
  // A plain field in the canvas chrome keeps the same rule.
  await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 }, button: 'right' });
  await page.getByRole('menu', { name: '画布操作' }).getByRole('menuitem', { name: '查找与关系…', exact: true }).click();
  const search = page.getByRole('complementary', { name: '查找与关系', exact: true }).locator('input').first();
  await compose(search, 'jia', '甲', keys);
  await expect(search).toHaveValue(/甲/);
  await page.waitForTimeout(300);
  const after = await areaOf(page);
  // The dock may save its text draft; cards, layout and inputs are untouched and the undo step is still there.
  expect(after.placements).toEqual(baseline.placements);
  expect(after.viewport).toEqual(baseline.viewport);
  expect(after.draft.references).toEqual(baseline.draft.references);
  await expect(undo).toHaveAttribute('title', /撤销微调位置/);
  await expect(page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '重做', exact: true })).toBeDisabled();
  expect(seen.runs).toBe(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.design-resource-card')).toHaveCount(2);
});

test('a selection becomes a named group box that moves its members, renames and ungroups, each one undo step', async ({ page }) => {
  const seen = watch(page);
  const { area } = await twoCards(page, 'Group box');
  const [first, second] = area.placements.map(value => value.placementId);
  const a = card(page, '甲方案.png'), b = card(page, '乙方案.png');
  const drawn = async () => {
    const current = await areaOf(page), byId = new Map(current.placements.map(value => [value.placementId, value]));
    const at = (id: string): { x: number; y: number } => { const value = byId.get(id)!, parent = value.parentPlacementId ? at(value.parentPlacementId) : { x: 0, y: 0 }; return { x: parent.x + value.position.x, y: parent.y + value.position.y }; };
    return { current, at };
  };
  const start = await drawn();
  await selectBoth(page, a, b);
  await page.getByRole('toolbar', { name: '多选操作' }).getByRole('button', { name: '建组…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '建组' });
  await dialog.getByLabel('分组名称').fill('立面方案组'); await dialog.getByRole('button', { name: '确认', exact: true }).click();
  const box = page.getByRole('region', { name: '分组 立面方案组' });
  await expect(box).toBeVisible(); await expect(box).toContainText('2 张');
  await expect(box).toHaveClass(/is-stacked/);
  await box.getByRole('button', { name: '展开分组 立面方案组', exact: true }).click();
  await saved(page);
  const grouped = await drawn(), group = grouped.current.placements.find(value => value.resourceRef.kind === 'group')!;
  expect(group.resourceRef).toEqual({ kind: 'group', resourceId: group.placementId, label: '立面方案组' });
  expect(grouped.current.placements.filter(value => value.parentPlacementId === group.placementId).map(value => value.placementId).sort()).toEqual([first!, second!].sort());
  for (const id of [first!, second!]) expect(grouped.at(id)).toEqual(start.at(id));

  // Dragging the title bar moves the box and both members together, as one saved edit.
  await page.keyboard.press('Escape'); // Dismiss the selection panel before dragging the title.
  const saves = seen.areaSaves, title = box.locator('.design-group-title'), bar = await title.locator('strong').boundingBox();
  await page.mouse.move(bar!.x + bar!.width / 2, bar!.y + bar!.height / 2); await page.mouse.down();
  await page.mouse.move(bar!.x + bar!.width / 2 + 120, bar!.y + bar!.height / 2 + 80, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => (await drawn()).at(group.placementId)).not.toEqual(grouped.at(group.placementId));
  await saved(page);
  const moved = await drawn(), dx = moved.at(group.placementId).x - grouped.at(group.placementId).x, dy = moved.at(group.placementId).y - grouped.at(group.placementId).y;
  expect(dx).toBeGreaterThan(50); expect(dy).toBeGreaterThan(30);
  for (const id of [first!, second!]) expect(moved.at(id)).toEqual({ x: grouped.at(id).x + dx, y: grouped.at(id).y + dy });
  expect(seen.areaSaves - saves, 'one drop is one area edit').toBe(1);

  // Rename from the box's menu; then ungroup from its details. Members stay where they are drawn.
  await title.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重命名分组…', exact: true }).click();
  const rename = page.getByRole('dialog', { name: '重命名分组' });
  await rename.getByLabel('分组名称').fill('立面 B'); await rename.getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.getByRole('region', { name: '分组 立面 B' })).toBeVisible();
  await saved(page);
  await page.getByRole('region', { name: '分组 立面 B' }).locator('.design-group-title').click();
  await page.getByRole('group', { name: '分组操作' }).getByRole('button', { name: '解除分组', exact: true }).click();
  await expect(page.locator('.design-group-box')).toHaveCount(0);
  await saved(page);
  const loose = await drawn();
  expect(loose.current.placements.map(value => value.placementId).sort()).toEqual([first!, second!].sort());
  for (const id of [first!, second!]) expect(loose.at(id)).toEqual(moved.at(id));

  // Undo walks back ungroup, rename, move and group; redo replays; the result survives a reload.
  const undo = page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true });
  await expect(undo).toHaveAttribute('title', /撤销解除分组/);
  await undo.click(); await expect(page.getByRole('region', { name: '分组 立面 B' })).toBeVisible(); await saved(page);
  await expect(undo).toHaveAttribute('title', /撤销重命名分组/);
  await undo.click(); await expect(page.getByRole('region', { name: '分组 立面方案组' })).toBeVisible(); await saved(page);
  await undo.click(); await expect.poll(async () => (await drawn()).at(group.placementId)).toEqual(grouped.at(group.placementId)); await saved(page);
  await expect(undo).toHaveAttribute('title', /撤销展开分组/);
  await undo.click(); await expect(box).toHaveClass(/is-stacked/); await saved(page);
  await expect(undo).toHaveAttribute('title', /撤销建组/);
  await undo.click(); await expect(page.locator('.design-group-box')).toHaveCount(0); await saved(page);
  expect((await areaOf(page)).placements).toEqual(area.placements);
  await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+Shift+z');
  await expect(page.getByRole('region', { name: '分组 立面方案组' })).toBeVisible(); await saved(page);
  await page.reload();
  await expect(page.getByRole('region', { name: '分组 立面方案组' })).toBeVisible();
  const restored = await drawn();
  for (const id of [first!, second!]) expect(restored.at(id)).toEqual(start.at(id));
  expect(seen.runs, 'grouping never starts work').toBe(0);
});
