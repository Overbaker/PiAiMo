// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import type { Artifact, CanvasTaskArea, DesignGraphRelation, DesignResource } from '@aimo/contracts';
import { canvasMenu, currentProjectId, emptyPanePoint, nameMark, openScenarioProject, projectArtifacts, selectCard, uploadThroughBrowser } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';

// The tool rail on the canvas's left edge (选择 / 画笔 / 图形 / 便签), drawing on pictures, and double-click views.
const NOTE_MEDIA_TYPE = 'text/vnd.aimo.note+markdown';
const rail = (page: Page) => page.getByRole('toolbar', { name: '画布工具' });
const toolButton = (page: Page, name: string) => rail(page).getByRole('button', { name, exact: true });
const expectTool = (page: Page, name: string) => expect(toolButton(page, name)).toHaveAttribute('aria-pressed', 'true');
const card = (page: Page, title: string | RegExp) => page.locator('.design-resource-card').filter({ hasText: title });
const saved = (page: Page) => expect(page.locator('.design-save-state')).toHaveText('已保存');
const areaOf = async (page: Page): Promise<CanvasTaskArea> => (await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json()) as CanvasTaskArea;
const graphOf = async (page: Page): Promise<{ resources: DesignResource[]; relations: DesignGraphRelation[] }> => (await page.request.get(`/api/v1/projects/${await currentProjectId(page)}/design-resources`)).json();
const boardOf = async (page: Page) => {
  const boardId = (await (await page.request.get('/api/v1/projects/' + await currentProjectId(page))).json()).defaultBoardId;
  return (await page.request.get(`/api/v1/boards/${boardId}`)).json();
};
/** Waits until the fit-view animation has finished, so measured card boxes stay put. */
const settled = (page: Page) => expect.poll(async () => { const before = await page.locator('.react-flow__viewport').getAttribute('style'); await page.waitForTimeout(150); return before === await page.locator('.react-flow__viewport').getAttribute('style'); }).toBe(true);
const previewed = async (target: Locator) => { await expect(target.locator('.design-preview-frame img')).toBeVisible(); };

test('选择 is box selection: a drag on empty canvas selects, a card pressed moves, space-drag pans; the rail is keyboard reachable', async ({ page }) => {
  await openScenarioProject(page, 'Tool rail box select');
  await uploadThroughBrowser(page, '甲方案.png', 'image/png', scenarioPng('reference'));
  await uploadThroughBrowser(page, '乙方案.png', 'image/png', scenarioPng('revision-a'));
  await saved(page);
  await expectTool(page, '选择');
  await expect(rail(page).getByRole('button')).toHaveCount(5);
  await expect(toolButton(page, '截取 Rhino 视图')).toBeDisabled();
  await page.keyboard.press('Shift+1');
  await settled(page);
  const a = card(page, '甲方案.png'), b = card(page, '乙方案.png');
  await previewed(a); await previewed(b);
  // A click on empty canvas clears the upload's selection, so only the box decides what is selected.
  const empty = await emptyPanePoint(page); await page.mouse.click(empty!.x, empty!.y);
  await expect(page.locator('.design-resource-card.is-selected')).toHaveCount(0);
  const [first, second] = [await a.boundingBox(), await b.boundingBox()];
  const left = Math.min(first!.x, second!.x) - 24, top = Math.min(first!.y, second!.y) - 24;
  const right = Math.max(first!.x + first!.width, second!.x + second!.width) + 24, bottom = Math.max(first!.y + first!.height, second!.y + second!.height) + 24;
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.classList.contains('react-flow__pane'), [right, bottom]), 'the drag starts on empty canvas').toBe(true);
  const viewport = await page.locator('.react-flow__viewport').getAttribute('style');
  // A plain drag on empty canvas selects instead of panning, in the default tool.
  await page.mouse.move(right, bottom); await page.mouse.down();
  await page.mouse.move((left + right) / 2, (top + bottom) / 2, { steps: 6 });
  await page.mouse.move(left, top, { steps: 6 }); await page.mouse.up();
  await expect(page.locator('.design-resource-card.is-selected')).toHaveCount(2);
  expect(await page.locator('.react-flow__viewport').getAttribute('style'), 'the canvas did not pan').toBe(viewport);
  await expect(rail(page).getByRole('status', { name: '已选择 2 张卡片' })).toHaveText('2');
  const actions = page.getByRole('toolbar', { name: '多选操作' });
  await actions.getByRole('button', { name: '建组…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '建组' });
  await dialog.getByLabel('分组名称').fill('框选组'); await dialog.getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.getByRole('region', { name: '分组 框选组' })).toBeVisible();
  await saved(page);

  // Holding space turns the same drag into panning.
  const before = await page.locator('.react-flow__viewport').getAttribute('style'), start = await emptyPanePoint(page);
  await page.mouse.move(start!.x, start!.y); await page.keyboard.down('Space'); await page.mouse.down();
  await page.mouse.move(start!.x - 120, start!.y - 80, { steps: 8 }); await page.mouse.up(); await page.keyboard.up('Space');
  await expect.poll(() => page.locator('.react-flow__viewport').getAttribute('style')).not.toBe(before);

  // The lasting tool survives a reload; Escape returns to 选择 even with nothing selected.
  await page.keyboard.press('p'); await expectTool(page, '画笔');
  await page.reload();
  await expectTool(page, '画笔');
  await page.keyboard.press('Escape');
  await expectTool(page, '选择');
  await expect(page.locator('.canvas-tool-hint')).toHaveCount(0);
  await page.keyboard.press('r'); await expectTool(page, '图形');
  await page.keyboard.press('v'); await expectTool(page, '选择');

  // Keyboard access: arrows move between the tools, Enter chooses one.
  await toolButton(page, '选择').focus();
  await page.keyboard.press('ArrowDown'); await expect(toolButton(page, '画笔')).toBeFocused();
  await page.keyboard.press('Enter'); await expectTool(page, '画笔');
  await page.keyboard.press('Escape'); await expectTool(page, '选择');

  // The rail stays whole and on screen at 800×600.
  await page.setViewportSize({ width: 800, height: 600 });
  for (const name of ['选择', '画笔', '图形', '便签', '截取 Rhino 视图']) {
    const box = await toolButton(page, name).boundingBox();
    expect(box, name).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(600); expect(box!.x + box!.width).toBeLessThanOrEqual(800);
  }
});

/** Drags across a card's picture from one fraction of it to another, pausing midway so the live stroke can be checked. */
async function drawAcross(page: Page, target: Locator, from: [number, number], to: [number, number], midway?: () => Promise<void>) {
  const points = await target.locator('.design-preview-frame').evaluate((frame, fractions) => {
    const img = frame.querySelector('img')!.getBoundingClientRect(), rect = frame.getBoundingClientRect();
    const left = Math.max(img.left, rect.left, 0), right = Math.min(img.right, rect.right, innerWidth);
    const top = Math.max(img.top, rect.top, 0), bottom = Math.min(img.bottom, rect.bottom, innerHeight);
    return fractions.map(([fx, fy]) => {
      const x = left + (right - left) * fx;
      for (const offset of [0, .12, .24, .36]) {
        const y = Math.min(bottom - 4, top + (bottom - top) * (fy + offset)), hit = document.elementFromPoint(x, y);
        if (hit && frame.contains(hit) && !hit.closest('button, input, select, .annotation-pin')) return { x, y };
      }
      return null;
    });
  }, [from, to]);
  expect(points.every(Boolean), 'gesture endpoints hit visible picture pixels rather than hints or controls').toBe(true);
  const [a, b] = points as [{ x: number; y: number }, { x: number; y: number }];
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 6 });
  await midway?.();
  await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up();
}

test('画笔 draws straight onto a picture with the line following the pointer; the mark saves at once, its note is optional and undo removes it', async ({ page }) => {
  await openScenarioProject(page, 'Tool rail pen');
  await uploadThroughBrowser(page, '说明.txt', 'text/plain', Buffer.from('场地说明'));
  await uploadThroughBrowser(page, '场地参考.png', 'image/png', scenarioPng('reference'));
  await saved(page);
  const image = card(page, '场地参考.png'), text = card(page, '说明.txt');
  await previewed(image);
  const position = async () => (await areaOf(page)).placements.find(value => value.resourceRef.kind === 'artifact')!.position;

  await page.keyboard.press('p');
  await expectTool(page, '画笔');
  const pen = page.getByRole('toolbar', { name: '画笔设置' });
  await expect(pen.getByRole('radio', { name: '修改', exact: true })).toHaveAttribute('aria-checked', 'true');
  // A card without a picture is drawn on too (draw-anywhere); a click on it draws nothing and says nothing.
  await text.locator('header').click();
  await expect(page.locator('.design-toast')).toHaveCount(0);

  // The line shows while it is drawn, and drawing never moves the card.
  const before = JSON.stringify(await position());
  await drawAcross(page, image, [.2, .3], [.7, .6], async () => {
    await expect(image.locator('.annotation-outlines.is-live polyline')).toHaveCount(1);
  });
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(1);
  const [stroke] = (await boardOf(page)).annotations;
  expect(stroke).toMatchObject({ kind: 'stroke', pageId: 'page-1', color: '#c8372d', width: .04 });
  expect(stroke.text).toBeUndefined();
  expect(stroke.points.length).toBeGreaterThan(2);
  expect(stroke.points[0].x).toBeCloseTo(.2, 1); expect(stroke.points.at(-1).y).toBeCloseTo(.6, 1);
  await expect(image.locator('.annotation-outlines:not(.is-live) polyline')).toHaveCount(1);
  await expect.poll(async () => (await areaOf(page)).draft.references.length).toBe(1);
  expect(JSON.stringify(await position())).toBe(before);

  // The note is optional, in the corner panel; it never took focus, so drawing went on regardless.
  const panel = page.getByRole('status', { name: '刚画的标注' });
  await expect(panel).toContainText('已标注');
  await expect(panel.getByRole('textbox')).not.toBeFocused();
  await panel.getByRole('textbox').fill('改成落地窗'); await panel.getByRole('textbox').press('Enter');
  await expect.poll(async () => (await boardOf(page)).annotations[0].text).toBe('改成落地窗');
  await expect(panel).toHaveCount(0);

  // A second colour; the tool stays on for the next stroke, and a tap is a dot.
  await pen.getByRole('radio', { name: '参考', exact: true }).click();
  await drawAcross(page, image, [.5, .5], [.5, .5]);
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(2);
  expect((await boardOf(page)).annotations[1]).toMatchObject({ kind: 'stroke', color: '#2c6bb5' });
  await expectTool(page, '画笔');

  // Two strokes in quick succession are both kept.
  await drawAcross(page, image, [.1, .1], [.2, .2]); await drawAcross(page, image, [.3, .1], [.4, .2]);
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(4);
  // Space held over the picture pans the canvas instead of drawing.
  const view = await page.locator('.react-flow__viewport').getAttribute('style');
  const img = await image.locator('.design-preview-frame img').boundingBox();
  // Started away from the mark pins (a pin keeps its own clicks).
  await page.mouse.move(img!.x + img!.width * .85, img!.y + img!.height * .85); await page.keyboard.down('Space'); await page.mouse.down();
  await page.mouse.move(img!.x + img!.width * .85 - 80, img!.y + img!.height * .85 - 40, { steps: 6 }); await page.mouse.up(); await page.keyboard.up('Space');
  await expect.poll(() => page.locator('.react-flow__viewport').getAttribute('style')).not.toBe(view);
  await page.waitForTimeout(300); expect((await boardOf(page)).annotations).toHaveLength(4);
  // Arrow keys move between the pen's colours, not the selected card.
  await pen.getByRole('radio', { name: '参考', exact: true }).focus();
  const placed = JSON.stringify(await position());
  await page.keyboard.press('ArrowRight');
  await expect(pen.getByRole('radio', { name: '高亮', exact: true })).toBeFocused();
  await expect(pen.getByRole('radio', { name: '高亮', exact: true })).toHaveAttribute('aria-checked', 'true');
  expect(JSON.stringify(await position())).toBe(placed);

  // Undo removes the last mark; the panel left by it can just be closed.
  await page.getByRole('status', { name: '刚画的标注' }).getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(3);
  await page.keyboard.press('Escape'); await expectTool(page, '选择');
});

test('a click on a drawn mark opens its note with 删除: the line under 选择 or the pin under any tool; Delete removes it and undo restores it', async ({ page }, testInfo) => {
  await openScenarioProject(page, 'Mark click delete');
  await uploadThroughBrowser(page, '场地参考.png', 'image/png', scenarioPng('reference'));
  await saved(page);
  const image = card(page, '场地参考.png');
  await previewed(image);
  await page.keyboard.press('p'); await expectTool(page, '画笔');
  await drawAcross(page, image, [.2, .3], [.7, .6]);
  await drawAcross(page, image, [.2, .8], [.6, .8]);
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(2);
  const panel = page.getByRole('status', { name: '刚画的标注' });
  if (await panel.count()) await panel.getByRole('button', { name: '关闭', exact: true }).click();
  // While 画笔 is on, a line is drawn over, not opened.
  await expect(image.locator('.annotation-hit')).toHaveCount(0);

  await page.keyboard.press('Escape'); await expectTool(page, '选择');
  await expect(image.locator('.annotation-hit')).toHaveCount(2);
  const frame = (await image.locator('.design-preview-frame img').boundingBox())!;
  // Line actions are available after selecting the card.
  await selectCard(image);
  // The middle of the first line.
  await page.mouse.click(frame.x + frame.width * .45, frame.y + frame.height * .45);
  const actions = page.getByRole('dialog', { name: '标注 1' });
  await expect(actions).toBeVisible();
  await expect(actions).toContainText('（无备注）');
  await page.screenshot({ path: testInfo.outputPath('mark-actions.png') });
  await page.keyboard.press('Delete');
  await expect(actions).toHaveCount(0);
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(1);
  await expect(card(page, '场地参考.png')).toHaveCount(1);

  // Undo puts the mark back.
  await page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(2);

  // The pin opens the same actions under 画笔 too; 删除 removes that mark only.
  await page.keyboard.press('p'); await expectTool(page, '画笔');
  await image.locator('.annotation-pin[data-mark="2"]').click();
  const second = page.getByRole('dialog', { name: '标注 2' });
  await second.getByRole('button', { name: '删除', exact: true }).click();
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(1);
  expect((await boardOf(page)).annotations[0].points[0].y).toBeCloseTo(.3, 1);
});

test('画笔 and 图形 on empty canvas draw a frameless sketch: nearby strokes are one sketch, it never box-selects, Shift+drag still selects, undo removes it', async ({ page }, testInfo) => {
  await openScenarioProject(page, 'Canvas sketch');
  await uploadThroughBrowser(page, '场地参考.png', 'image/png', scenarioPng('reference'));
  await saved(page);
  const image = card(page, '场地参考.png');
  await previewed(image);
  const placements = async () => (await areaOf(page)).placements.length;
  const start = await placements();
  const pane = (await page.locator('.react-flow__pane').boundingBox())!;
  const at = (x: number, y: number) => ({ x: pane.x + pane.width * x, y: pane.y + pane.height * y });
  const stroke = async (from: [number, number], to: [number, number], midway?: () => Promise<void>) => {
    const a = at(...from), b = at(...to);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 5 });
    await midway?.();
    await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up();
  };

  await page.keyboard.press('p'); await expectTool(page, '画笔');
  // A click on empty canvas is still a click: nothing is drawn.
  await page.mouse.click(at(.8, .3).x, at(.8, .3).y);
  // Two strokes close together are one sketch; the line shows while drawn and no selection box starts.
  await stroke([.6, .55], [.75, .65], async () => {
    await expect(page.locator('.canvas-ink-live polyline')).toHaveCount(1);
    await expect(page.locator('.react-flow__selection')).toHaveCount(0);
  });
  await stroke([.62, .68], [.72, .75]);
  await expect.poll(placements, { timeout: 8000 }).toBe(start + 1);
  await expect(page.locator('.design-resource-card.is-ink')).toHaveCount(1);
  const sketch = (await projectArtifacts(page)).find(artifact => artifact.name.startsWith('手绘-'))!;
  expect(sketch).toMatchObject({ mediaType: 'image/png', kind: 'drawing2d' });
  await expect(page.locator('.canvas-ink-live polyline')).toHaveCount(0);

  // A shape far away is its own sketch; drawing over a sketch draws, it does not move the sketch.
  await page.keyboard.press('r'); await expectTool(page, '图形');
  await stroke([.1, .7], [.25, .85]);
  await expect.poll(placements, { timeout: 8000 }).toBe(start + 2);
  const first = page.locator('.design-resource-card.is-ink').first(), before = await first.boundingBox();
  const inside = { x: before!.x + before!.width / 2, y: before!.y + before!.height / 2 };
  await page.mouse.move(inside.x, inside.y); await page.mouse.down(); await page.mouse.move(inside.x + 40, inside.y + 30, { steps: 5 }); await page.mouse.up();
  await expect.poll(placements, { timeout: 8000 }).toBe(start + 3);
  expect(await first.boundingBox()).toEqual(before);
  await expect(page.locator('.design-resource-card.is-ink.is-selected')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('canvas-sketch.png') });

  // Shift+drag still box-selects under 画笔.
  await page.keyboard.press('p');
  const a = at(.97, .5), b = at(.05, .08);
  await page.keyboard.down('Shift'); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up(); await page.keyboard.up('Shift');
  await expect(page.locator('.design-resource-card.is-selected')).not.toHaveCount(0);
  expect(await placements()).toBe(start + 3);

  // Undo removes the last sketch.
  await page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(placements).toBe(start + 2);
  // Under 选择 a sketch is a card like any other: a click selects it.
  await page.keyboard.press('Escape'); await expectTool(page, '选择');
  await page.mouse.click(at(.95, .95).x, at(.95, .95).y);
  const box = (await first.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.design-resource-card.is-ink.is-selected')).toHaveCount(1);
});

test('图形 drags a chosen shape with a live preview; a drag too short to read draws nothing', async ({ page }) => {
  await openScenarioProject(page, 'Tool rail shape');
  await uploadThroughBrowser(page, '首层平面.png', 'image/png', scenarioPng('reference'));
  await saved(page);
  const image = card(page, '首层平面.png');
  await previewed(image);
  await page.keyboard.press('r'); await expectTool(page, '图形');
  const bar = page.getByRole('toolbar', { name: '图形设置' });
  await bar.getByRole('radio', { name: '箭头', exact: true }).click();
  await drawAcross(page, image, [.2, .8], [.7, .3], async () => {
    await expect(image.locator('.annotation-outlines.is-live polyline')).toHaveCount(1);
  });
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(1);
  const [arrow] = (await boardOf(page)).annotations;
  expect(arrow.kind).toBe('stroke'); expect(arrow.points).toHaveLength(5);
  expect(arrow.points[1].x).toBeCloseTo(.7, 1); expect(arrow.points[1].y).toBeCloseTo(.3, 1);
  await bar.getByRole('radio', { name: '矩形', exact: true }).click();
  await drawAcross(page, image, [.1, .1], [.4, .4]);
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(2);
  expect((await boardOf(page)).annotations[1].points).toHaveLength(5);
  await drawAcross(page, image, [.5, .5], [.501, .501]);
  await page.waitForTimeout(300);
  expect((await boardOf(page)).annotations).toHaveLength(2);
  // The choice is remembered with the tool.
  await page.reload(); await expectTool(page, '图形');
  await expect(page.getByRole('toolbar', { name: '图形设置' }).getByRole('radio', { name: '矩形', exact: true })).toHaveAttribute('aria-checked', 'true');
});

test('double-click opens a card and closes its view again from the view background, never from a selected word', async ({ page }) => {
  await openScenarioProject(page, 'Double-click views');
  await uploadThroughBrowser(page, '立面.png', 'image/png', scenarioPng('reference'));
  await saved(page);
  const image = card(page, '立面.png');
  await previewed(image);
  await image.locator('header').dblclick();
  const viewer = page.locator('dialog.dialog[open]');
  await expect(viewer).toBeVisible();
  await viewer.locator('.artifact-metadata').dblclick();
  await expect(viewer, 'double-clicking text selects a word and keeps the view').toBeVisible();
  await page.evaluate(() => getSelection()?.removeAllRanges());
  // On the picture being viewed, the double-click closes the view.
  await viewer.locator('.artifact-preview').dblclick();
  await expect(viewer).toHaveCount(0);
});

test('the pen and shapes draw marks straight on a card: the line is drawn live and saved as one outline with its text', async ({ page }, testInfo) => {
  await openScenarioProject(page, 'Tool rail pen and shapes');
  await uploadThroughBrowser(page, '立面草图.png', 'image/png', scenarioPng('reference'));
  await saved(page);
  const image = card(page, '立面草图.png');
  await previewed(image);
  await page.keyboard.press('a');
  await image.locator('header').click();
  const bar = image.locator('.design-mark-bar');
  await bar.getByRole('button', { name: '画笔', exact: true }).click();
  await expect(bar.getByRole('button', { name: '画笔', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(bar).toContainText('按住拖动自由绘制');
  const box = (await image.locator('img').boundingBox())!;
  const at = (x: number, y: number) => ({ x: box.x + box.width * x, y: box.y + box.height * y });
  await page.mouse.move(at(.2, .3).x, at(.2, .3).y); await page.mouse.down();
  for (let step = 1; step <= 12; step++) { const p = at(.2 + step * .05, .3 + Math.sin(step / 2) * .15); await page.mouse.move(p.x, p.y); }
  await expect(image.locator('.annotation-outlines.is-pending polyline')).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('pen-drawing.png') });
  await page.mouse.up();
  await nameMark(image, '沿这条线做挑檐', '区域标注内容');
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(1);
  const [line] = (await boardOf(page)).annotations;
  expect(line).toMatchObject({ kind: 'stroke', text: '沿这条线做挑檐' });
  expect(line.points.length).toBeGreaterThan(5);

  await image.locator('header').click();
  await expect(bar.getByRole('button', { name: '画笔', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await bar.getByRole('button', { name: '箭头', exact: true }).click();
  await page.mouse.move(at(.8, .8).x, at(.8, .8).y); await page.mouse.down();
  await page.mouse.move(at(.65, .65).x, at(.65, .65).y); await page.mouse.move(at(.5, .5).x, at(.5, .5).y); await page.mouse.up();
  await nameMark(image, '入口移到这里', '区域标注内容');
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(2);
  const arrow = (await boardOf(page)).annotations[1];
  expect(arrow).toMatchObject({ kind: 'stroke', text: '入口移到这里' });
  expect(arrow.points).toHaveLength(5);
  await expect(image.locator('.annotation-layer polyline')).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath('pen-and-arrow-saved.png') });
});

test('a point mark round trip: numbered pin with its text, edit and delete in 本页标注, undo restores it with the same number', async ({ page }) => {
  await openScenarioProject(page, 'Tool rail mark round trip');
  await uploadThroughBrowser(page, '首层平面.png', 'image/png', scenarioPng('reference'));
  await saved(page);
  const image = card(page, '首层平面.png');
  await previewed(image);
  // A pin with a written note, from the card's menu.
  await image.click({ button: 'right' }); await page.getByRole('menu', { name: '卡片操作' }).getByRole('menuitem', { name: '标注修改位置', exact: true }).click();
  await expect(image.locator('.design-mark-bar')).toBeVisible();
  const frame = await image.locator('img').boundingBox(); expect(frame).not.toBeNull();
  await image.locator('img').click({ position: { x: frame!.width * .3, y: frame!.height * .4 } });
  await nameMark(image, '入口加雨棚');
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(1);
  const [created] = (await boardOf(page)).annotations;
  expect(created).toMatchObject({ kind: 'text', text: '入口加雨棚', pageId: 'page-1' });
  await expectTool(page, '选择');

  // Drawn on the card as pin 1 where it was placed; hovering or focusing it shows its text.
  const pin = image.locator('.annotation-pin[data-mark="1"]');
  await expect(pin).toHaveText('1人入口加雨棚'); await expect(pin).toHaveAttribute('data-author', 'human'); await expect(pin).toHaveAttribute('aria-label', '标注 1：入口加雨棚');
  const at = await pin.boundingBox(), img = await image.locator('img').boundingBox();
  expect((at!.x + at!.width / 2 - img!.x) / img!.width).toBeCloseTo(.3, 1); expect((at!.y + at!.height / 2 - img!.y) / img!.height).toBeCloseTo(.4, 1);
  await pin.focus();
  await expect(page.getByRole('tooltip')).toContainText('入口加雨棚');
  await page.mouse.move(0, 0); await pin.blur();
  const badge = image.getByRole('button', { name: '1 处标注，打开标注列表', exact: true });
  await expect(badge).toHaveText('标注 1');

  // Edit the text in 「本页标注」.
  await badge.click();
  const list = page.locator('.mark-list-popover');
  await expect(list).toContainText('本页标注'); await expect(list.locator('li[data-mark="1"]')).toContainText('入口加雨棚');
  await list.getByRole('button', { name: '编辑', exact: true }).click();
  const editor = list.getByRole('dialog', { name: '编辑标注 1', exact: true });
  await editor.getByRole('textbox').fill('入口加深雨棚'); await editor.getByRole('textbox').press('Enter');
  await expect(editor).toHaveCount(0);
  await expect.poll(async () => (await boardOf(page)).annotations.map((value: { text?: string }) => value.text)).toEqual(['入口加深雨棚']);
  expect((await boardOf(page)).annotations[0].annotationId).toBe(created.annotationId);
  await expect(pin).toHaveAttribute('aria-label', '标注 1：入口加深雨棚');

  // Delete it, then one undo brings back the same annotation, text and number.
  await list.getByRole('button', { name: '删除标注 1', exact: true }).click();
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(0);
  await expect(image.locator('.annotation-pin')).toHaveCount(0);
  await expect(image.getByRole('button', { name: /处标注，打开标注列表$/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  const undo = page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true });
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(1);
  const [restored] = (await boardOf(page)).annotations;
  expect(restored).toMatchObject({ annotationId: created.annotationId, kind: 'text', text: '入口加深雨棚', position: created.position });
  await expect(pin).toHaveText('1人入口加深雨棚'); await expect(pin).toHaveAttribute('data-author', 'human'); await expect(pin).toHaveAttribute('aria-label', '标注 1：入口加深雨棚');
  await expect(badge).toHaveText('标注 1');
});

test('空白草图 from the canvas menu draws without a picture and places the sketch in view', async ({ page }) => {
  await openScenarioProject(page, 'Blank sketch');
  await page.locator('.react-flow__pane').click({ button: 'right', position: { x: 200, y: 200 } });
  await page.getByRole('menuitem', { name: '空白草图…', exact: true }).click();
  const pad = page.getByRole('dialog', { name: '空白草图' });
  await expect(pad).toBeVisible();
  const canvas = pad.locator('canvas.sketch-pad-canvas'), box = await canvas.boundingBox(); expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width * .3, box!.y + box!.height * .3); await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * .6, box!.y + box!.height * .5, { steps: 8 }); await page.mouse.up();
  await pad.getByRole('button', { name: '保存草图', exact: true }).click();
  await expect(pad).toHaveCount(0);
  await expect(page.locator('.design-toast')).toContainText('草图已放到画布');
  await expect(card(page, /草图-/)).toBeVisible();
});

test('便签 is created in place, an edit saves a new version, and it survives a reload', async ({ page }) => {
  await openScenarioProject(page, 'Tool rail note');
  await toolButton(page, '便签').click();
  await expectTool(page, '便签');
  await expect(page.locator('.canvas-tool-hint')).toContainText('点击画布空白处放置便签');
  const point = await emptyPanePoint(page); expect(point).toBeTruthy();
  await page.mouse.click(point!.x, point!.y);
  const draft = page.getByRole('article', { name: '新便签' });
  const field = draft.getByRole('textbox', { name: '便签内容' });
  await expect(field).toBeFocused();
  // Letters typed into the note never switch tools.
  await field.fill('立面方向\n改成竖向百叶');
  await field.press('v');
  await expectTool(page, '便签');
  await field.fill('立面方向\n改成竖向百叶');
  await draft.getByRole('button', { name: '保存', exact: true }).click();
  await expect(draft).toHaveCount(0);
  await expectTool(page, '选择');
  await expect(card(page, '改成竖向百叶')).toBeVisible();
  await saved(page);
  const first = (await projectArtifacts(page)).find((value: Artifact) => value.mediaType === NOTE_MEDIA_TYPE)!;
  expect(first.name).toBe('立面方向.md');
  const placement = (await areaOf(page)).placements.find(value => value.resourceRef.kind === 'artifact' && value.resourceRef.resourceId === first.artifactId)!;
  expect(placement).toBeTruthy();
  const note = page.locator(`.react-flow__node[data-id="${placement.placementId}"] .design-resource-card`);
  await expect(note.locator('.design-kind')).toHaveText('便签');

  // Edit in place: a new artifact derived from the shown one; the first version stays as it was.
  await note.getByRole('button', { name: '编辑', exact: true }).click();
  const editor = note.getByRole('textbox', { name: '编辑便签' });
  await expect(editor).toHaveValue('立面方向\n改成竖向百叶');
  await editor.fill('立面方向\n改成横向遮阳');
  await editor.press('Control+Enter');
  await expect(card(page, '改成横向遮阳')).toBeVisible();
  await expect(card(page, '改成竖向百叶')).toHaveCount(0);
  await saved(page);
  await expect.poll(async () => (await projectArtifacts(page)).filter((value: Artifact) => value.mediaType === NOTE_MEDIA_TYPE).length).toBe(2);
  const notes = (await projectArtifacts(page)).filter((value: Artifact) => value.mediaType === NOTE_MEDIA_TYPE);
  expect(notes).toHaveLength(2);
  const second = notes.find(value => value.artifactId !== first.artifactId)!;
  expect(second.parentRefs).toEqual([{ artifactId: first.artifactId, version: first.version }]);
  const moved = (await areaOf(page)).placements.find(value => value.placementId === placement.placementId)!;
  expect(moved.resourceRef).toMatchObject({ kind: 'artifact', resourceId: second.artifactId, version: second.version });
  expect(moved.position).toEqual(placement.position);

  await page.reload();
  await expect(card(page, '改成横向遮阳')).toBeVisible();
  await expect(card(page, '改成横向遮阳').locator('.design-kind')).toHaveText('便签');

  // Escape discards an unsaved new note and returns to 选择.
  await expect(page.locator('.stitch-transition-overlay')).toHaveCount(0);
  await page.keyboard.press('n');
  await expectTool(page, '便签');
  const below = await note.boundingBox(); expect(below).not.toBeNull();
  const again = { x: below!.x + below!.width / 2, y: below!.y + below!.height + 60 };
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.classList.contains('react-flow__pane'), [again.x, again.y])).toBe(true);
  await page.mouse.click(again.x, again.y);
  await expect(page.getByRole('article', { name: '新便签' })).toBeVisible();
  await page.getByRole('article', { name: '新便签' }).getByRole('textbox').press('Escape');
  await expect(page.getByRole('article', { name: '新便签' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expectTool(page, '选择');
});

test('double-click opens a card in every tool; after a box selection 画笔 still draws and double-click still opens; the canvas menu groups the selection', async ({ page }) => {
  await openScenarioProject(page, 'Open and draw after box select');
  await uploadThroughBrowser(page, '甲.png', 'image/png', scenarioPng('reference'));
  await uploadThroughBrowser(page, '乙.png', 'image/png', scenarioPng('revision-a'));
  await saved(page);
  const a = card(page, '甲.png'), b = card(page, '乙.png');
  await previewed(a); await previewed(b);
  await page.keyboard.press('Shift+1'); await settled(page);
  const viewer = page.locator('dialog.dialog[open]');
  // 画笔: a double-click on the picture opens it, and leaves no dots behind.
  await page.keyboard.press('p');
  await a.locator('.design-preview-frame').dblclick();
  await expect(viewer).toBeVisible();
  // A click outside the viewer closes it.
  await page.mouse.click(5, 5); await expect(viewer).toHaveCount(0);
  await page.waitForTimeout(500);
  expect((await boardOf(page)).annotations).toHaveLength(0);
  // A tap, then a drag that starts on the same spot at once: the dot and the line are both kept.
  const picture = (await a.locator('.design-preview-frame').boundingBox())!, cx = picture.x + picture.width / 2, cy = picture.y + picture.height / 2;
  await page.mouse.click(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 40, cy + 30, { steps: 6 }); await page.mouse.up();
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(2);
  await page.getByRole('status', { name: '刚画的标注' }).getByRole('button', { name: '关闭' }).click();
  // Box-select both cards, then draw on one of them with the pen: the selection frame does not get in the way.
  await page.keyboard.press('v');
  const empty = await emptyPanePoint(page); await page.mouse.click(empty!.x, empty!.y);
  // Drawing selected the first card and panned it clear of the properties panel. Fit both cards again before
  // measuring the selection rectangle; its old right edge can otherwise be outside the browser window.
  await page.locator('.react-flow__controls-fitview').click(); await settled(page);
  await expectTool(page, '选择');
  const [r1, r2] = [await a.boundingBox(), await b.boundingBox()];
  const L = Math.min(r1!.x, r2!.x) - 20, T = Math.min(r1!.y, r2!.y) - 20, R = Math.max(r1!.x + r1!.width, r2!.x + r2!.width) + 20, B = Math.max(r1!.y + r1!.height, r2!.y + r2!.height) + 20;
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.classList.contains('react-flow__pane'), [R, B]), 'the box selection starts on visible empty canvas').toBe(true);
  await page.mouse.move(R, B); await page.mouse.down(); await page.mouse.move(L, T, { steps: 8 }); await page.mouse.up();
  await expect(page.locator('.design-resource-card.is-selected')).toHaveCount(2);
  // The canvas menu acts on the selection first: 建组.
  await page.mouse.click(R + 40, B + 40, { button: 'right' });
  const menu = page.getByRole('menu', { name: '画布操作' });
  await expect(menu).toContainText('已选 2 项');
  await menu.getByRole('menuitem', { name: '建组…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '建组' });
  await dialog.getByLabel('分组名称').fill('右键组'); await dialog.getByRole('button', { name: '确认', exact: true }).click();
  const box = page.getByRole('region', { name: '分组 右键组', exact: true });
  await expect(box).toBeVisible(); await saved(page);
  // Opened by a double-click, the group folds again on a click on the canvas outside it; a click inside keeps it open.
  await box.locator('.design-group-title').dblclick(); await expect(a).toBeVisible();
  await a.locator('header').click(); await expect(a).toBeVisible();
  // A click on the group's own background (between its cards) keeps it open.
  const frame = (await box.boundingBox())!;
  await page.mouse.click(frame.x + frame.width - 8, frame.y + frame.height - 8);
  await expect(box).not.toHaveClass(/is-stacked/); await expect(a).toBeVisible();
  await page.keyboard.press('p');
  await expectTool(page, '画笔');
  const before = JSON.stringify(await a.boundingBox());
  await drawAcross(page, a, [.2, .3], [.6, .6]);
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(3);
  expect(JSON.stringify(await a.boundingBox())).toBe(before);
  await page.keyboard.press('v');
  const outside = await emptyPanePoint(page); await page.mouse.click(outside!.x, outside!.y);
  await expect(box).toHaveClass(/is-stacked/); await expect(a).toBeHidden();
});

test('a local draft opens the card view with its picture; a click outside closes it', async ({ page }) => {
  await openScenarioProject(page, 'Local card view');
  const library = page.getByRole('complementary', { name: '项目资料库' });
  await canvasMenu(page, '从资料库添加…');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), library.getByRole('button', { name: '添加资料', exact: true }).click()]);
  await chooser.setFiles({ name: '本机图.png', mimeType: 'image/png', buffer: scenarioPng('reference') });
  await library.getByRole('button', { name: '关闭资料库', exact: true }).click();
  const local = card(page, '本机图.png'); await expect(local.locator('img')).toBeVisible();
  await local.locator('header').dblclick();
  const view = page.getByRole('dialog', { name: '本机图.png' });
  await expect(view).toBeVisible();
  await expect(view.locator('.card-view-picture img')).toBeVisible();
  await expect(view.getByRole('region', { name: '本机图.png 本机资料操作' })).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(view).toHaveCount(0);
});

test('selection drags an annotated label without opening its actions; unselected lines and author filters leave the picture draggable', async ({ page }, testInfo) => {
  await openScenarioProject(page, 'Annotated card drag');
  await uploadThroughBrowser(page, 'drag-marks.png', 'image/png', scenarioPng('reference'));
  await saved(page);
  const image = card(page, 'drag-marks.png'); await previewed(image);
  const id = await image.locator('xpath=ancestor::*[contains(@class,"react-flow__node")][1]').getAttribute('data-id');
  const position = async () => (await areaOf(page)).placements.find(value => value.placementId === id)!.position;
  await page.keyboard.press('p'); await expectTool(page, '画笔');
  await drawAcross(page, image, [.2, .2], [.6, .3]);
  await drawAcross(page, image, [.2, .65], [.6, .75]);
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(2);
  await page.getByRole('status', { name: '刚画的标注' }).getByRole('button', { name: '关闭', exact: true }).click();
  await page.keyboard.press('Escape');
  const { cardMenu } = await import('./workflow-helpers.js');
  await cardMenu(page, image, '标注修改位置');
  const frame = (await image.locator('.design-preview-frame img').boundingBox())!;
  await page.mouse.click(frame.x + frame.width * .45, frame.y + frame.height * .45);
  await nameMark(image, 'drag this label');
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(3);
  const empty = await emptyPanePoint(page); await page.mouse.click(empty!.x, empty!.y);
  await expect(image).not.toHaveClass(/is-selected/);
  await expect(image.locator('.mark-author-filters')).toBeHidden();
  expect(await image.locator('.annotation-hit').first().evaluate(line => getComputedStyle(line).pointerEvents)).toBe('none');
  const before = await position(), label = (await image.locator('.annotation-label').last().boundingBox())!;
  expect(await image.locator('.annotation-label').last().evaluate(label => getComputedStyle(label).pointerEvents)).toBe('none');
  await page.mouse.move(label.x + label.width - 3, label.y + label.height / 2); await page.mouse.down();
  await page.mouse.move(label.x + label.width + 117, label.y + label.height / 2 + 25, { steps: 12 }); await page.mouse.up();
  await expect.poll(position).not.toEqual(before);
  await saved(page);
  await expect(page.locator('.mark-actions-popover')).toHaveCount(0);
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(3);
  await selectCard(image);
  expect(await image.locator('.annotation-hit').first().evaluate(line => getComputedStyle(line).pointerEvents)).toBe('stroke');
  await expect(image.locator('.mark-author-filters')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('annotated-label-drag.png') });
});

test('pen draws on a row output without moving it, and dragging another card ends menu marking', async ({ page }) => {
  await openScenarioProject(page, 'Row output pen');
  await uploadThroughBrowser(page, 'reference-drag.png', 'image/png', scenarioPng('reference'));
  await saved(page);
  const { submitIntent, cardMenu } = await import('./workflow-helpers.js');
  await submitIntent(page, '[E2E:report] 输出任务产出卡片并给出一段设计说明');
  await expect(page.locator('.task-output-chip')).toHaveText('1 项产出', { timeout: 20000 });
  await canvasMenu(page, '显示全部卡片'); await settled(page);
  const output = card(page, 'test-pi-revision-a.png'), reference = card(page, 'reference-drag.png');
  await previewed(output);
  const id = await output.locator('xpath=ancestor::*[contains(@class,"react-flow__node")][1]').getAttribute('data-id');
  const position = async () => (await areaOf(page)).placements.find(value => value.placementId === id)!.position;
  const before = await position(), marks = (await boardOf(page)).annotations.length;
  await page.keyboard.press('p'); await expectTool(page, '画笔');
  await expect(output.locator('.design-preview-frame')).toHaveClass(/nodrag/);
  await drawAcross(page, output, [.2, .3], [.7, .6]);
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(marks + 1);
  expect(await position()).toEqual(before);
  await page.getByRole('status', { name: '刚画的标注' }).getByRole('button', { name: '关闭', exact: true }).click();
  await page.keyboard.press('Escape');
  await cardMenu(page, reference, '标注修改位置');
  await expect(reference.locator('.design-mark-bar')).toBeVisible();
  const header = (await output.locator('header').boundingBox())!;
  await page.mouse.move(header.x + header.width * .45, header.y + header.height / 2); await page.mouse.down();
  await page.mouse.move(header.x + header.width * .45 + 80, header.y + header.height / 2 + 40, { steps: 8 }); await page.mouse.up();
  await expect(reference.locator('.design-mark-bar')).toHaveCount(0);
  await expect.poll(position).not.toEqual(before);
  await saved(page);
});

/** Drags across a box from one fraction of it to another with the mouse. */
async function dragOver(page: Page, target: Locator, from: [number, number], to: [number, number]) {
  const box = (await target.boundingBox())!;
  const a = { x: box.x + box.width * from[0], y: box.y + box.height * from[1] }, b = { x: box.x + box.width * to[0], y: box.y + box.height * to[1] };
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 6 }); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up();
}

test('any card is drawn on: an SVG result keeps the stroke as its mark, a task card gets an attached sketch that moves with it, and both survive a reload', async ({ page }, testInfo) => {
  await openScenarioProject(page, 'Draw anywhere');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300"><rect x="20" y="20" width="360" height="260" fill="none" stroke="black" stroke-width="4"/></svg>';
  await uploadThroughBrowser(page, '平面.svg', 'image/svg+xml', Buffer.from(svg));
  await saved(page);
  const plan = card(page, '平面.svg');
  await expect(plan.locator('.visual-preview img')).toBeVisible();
  const { submitIntent } = await import('./workflow-helpers.js');
  await submitIntent(page, '[E2E:report] 输出任务产出卡片并给出一段设计说明');
  const task = page.locator('.design-resource-card.kind-task').first();
  // The run places its outputs first, so the drawing below edits the settled area.
  await expect(page.locator('.task-output-chip')).toHaveText('1 项产出', { timeout: 20000 });
  await canvasMenu(page, '显示全部卡片'); await settled(page);
  const nodeId = (target: Locator) => target.locator('xpath=ancestor::*[contains(@class,"react-flow__node")][1]').getAttribute('data-id');
  const planId = await nodeId(plan), taskId = await nodeId(task);
  const placementOf = async (id: string | null) => (await areaOf(page)).placements.find(value => value.placementId === id)!;
  const planBefore = (await placementOf(planId)).position, marks = (await boardOf(page)).annotations.length;

  // SVG: the pen draws on the picture; the stroke is a mark on that version and the card does not move.
  await page.keyboard.press('p'); await expectTool(page, '画笔');
  await expect(plan.locator('.draw-surface.is-drawing')).toBeVisible();
  await page.mouse.move(1000, 750);
  // Right of the pen settings, which open over the canvas's left edge.
  await dragOver(page, plan.locator('.draw-surface'), [.75, .3], [.95, .7]);
  await expect.poll(async () => (await boardOf(page)).annotations.length).toBe(marks + 1);
  const stroke = (await boardOf(page)).annotations.at(-1);
  expect(stroke).toMatchObject({ kind: 'stroke', pageId: 'page-1' });
  expect(stroke.artifactRef.artifactId).toBe((await placementOf(planId)).resourceRef.resourceId);
  expect(stroke.points[0].x).toBeCloseTo(.75, 1);
  expect((await placementOf(planId)).position).toEqual(planBefore);
  const panel = page.getByRole('status', { name: '刚画的标注' });
  if (await panel.isVisible()) await panel.getByRole('button', { name: '关闭', exact: true }).click();

  // Task card: the stroke becomes a sketch attached to it, which takes no pointer and moves with the card.
  const placements = (await areaOf(page)).placements.length, taskBefore = (await placementOf(taskId)).position;
  await dragOver(page, task, [.3, .45], [.7, .6]);
  await expect.poll(async () => (await areaOf(page)).placements.length, { timeout: 8000 }).toBe(placements + 1);
  const sketch = (await areaOf(page)).placements.find(value => value.parentPlacementId === taskId)!;
  expect(sketch).toBeTruthy();
  expect((await placementOf(taskId)).position).toEqual(taskBefore);
  const attached = page.locator(`.react-flow__node.is-attached[data-id="${sketch.placementId}"]`);
  await expect(attached).toBeVisible();
  await expect(attached).toHaveCSS('pointer-events', 'none');
  await page.screenshot({ path: testInfo.outputPath('draw-anywhere.png') });

  await page.keyboard.press('Escape'); await expectTool(page, '选择');
  const sketchBox = (await attached.boundingBox())!, header = (await task.locator('header').boundingBox())!;
  await page.mouse.move(header.x + header.width * .5, header.y + header.height / 2); await page.mouse.down();
  await page.mouse.move(header.x + header.width * .5 + 90, header.y + header.height / 2 + 50, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => (await placementOf(taskId)).position).not.toEqual(taskBefore);
  await saved(page);
  const moved = (await attached.boundingBox())!;
  expect(moved.x - sketchBox.x).toBeGreaterThan(40);
  expect((await placementOf(sketch.placementId)).position).toEqual(sketch.position);

  // Reload: the mark on the SVG and the sketch on the task card are both where they were.
  await page.reload();
  await expect(card(page, '平面.svg').locator('.annotation-outlines polyline').first()).toBeAttached();
  await expect(page.locator(`.react-flow__node.is-attached[data-id="${sketch.placementId}"]`)).toBeVisible();
  expect((await placementOf(sketch.placementId)).parentPlacementId).toBe(taskId);

  // The task card's menu clears its sketches; undo brings them back.
  const { cardMenu } = await import('./workflow-helpers.js');
  await cardMenu(page, page.locator('.design-resource-card.kind-task').first(), '清除草图（1）');
  await expect.poll(async () => (await areaOf(page)).placements.some(value => value.placementId === sketch.placementId)).toBe(false);
  await page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true }).click();
  await expect.poll(async () => (await areaOf(page)).placements.some(value => value.placementId === sketch.placementId)).toBe(true);
});

test('a local HTML draft is drawn on and marked before upload; the marks stay with the draft and synchronising carries them to the board', async ({ page }) => {
  await openScenarioProject(page, 'Draw local draft');
  const library = page.getByRole('complementary', { name: '项目资料库' });
  if (!await library.isVisible()) await canvasMenu(page, '从资料库添加…');
  const html = '<!doctype html><title>t</title><h1>本机页面内容</h1><p>静态段落</p>';
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), library.getByRole('button', { name: '添加资料', exact: true }).click()]);
  await chooser.setFiles([{ name: 'page.html', mimeType: 'text/html', buffer: Buffer.from(html) }]);
  await expect(library.locator('.design-library-resource').filter({ hasText: 'page.html' })).toBeVisible();
  await library.getByRole('button', { name: '关闭资料库', exact: true }).click();
  const local = card(page, 'page.html').last();
  await expect(local.frameLocator('iframe.visual-preview.is-html').locator('h1')).toHaveText('本机页面内容');
  await settled(page);
  const draftMarks = () => page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => { const value = indexedDB.open('aimo-local-drafts'); value.onsuccess = () => resolve(value.result); value.onerror = () => reject(value.error); });
    try { return await new Promise<Array<{ points?: unknown[]; text?: string }>>((resolve, reject) => { const value = database.transaction('drafts').objectStore('drafts').getAll(); value.onsuccess = () => resolve(value.result.flatMap((entry: { record: { annotations?: Array<{ points?: unknown[]; text?: string }> } }) => entry.record.annotations ?? [])); value.onerror = () => reject(value.error); }); } finally { database.close(); }
  });

  // Pen: the stroke goes into the draft record; nothing is uploaded.
  let puts = 0; page.on('request', request => { if (request.method() === 'PUT' && new URL(request.url()).pathname.startsWith('/api/v1/uploads/')) puts++; });
  await page.keyboard.press('p'); await expectTool(page, '画笔');
  await page.mouse.move(1000, 750);
  await expect(local.locator('.draw-surface.is-drawing')).toBeVisible();
  await dragOver(page, local.locator('.draw-surface'), [.4, .3], [.9, .7]);
  await expect.poll(async () => (await draftMarks()).filter(mark => mark.points?.length).length).toBe(1);
  await expect(local.locator('.annotation-outlines:not(.is-live) polyline').first()).toBeAttached();
  const panel = page.getByRole('status', { name: '刚画的标注' });
  if (await panel.isVisible()) await panel.getByRole('button', { name: '关闭', exact: true }).click();
  await page.keyboard.press('Escape'); await expectTool(page, '选择');

  // Mark mode: a pin with its text, also kept with the draft.
  const { cardMenu } = await import('./workflow-helpers.js');
  await cardMenu(page, local, '标注修改位置');
  await expect(local.locator('.draw-surface.is-marking')).toBeVisible();
  const surface = (await local.locator('.draw-surface').boundingBox())!;
  await page.mouse.click(surface.x + surface.width * .7, surface.y + surface.height * .5);
  const prompt = local.getByRole('dialog');
  await prompt.getByRole('textbox').fill('标题改大'); await prompt.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(async () => (await draftMarks()).map(mark => mark.text)).toContain('标题改大');
  expect(puts).toBe(0);

  // Synchronising carries both to the board on the uploaded version.
  await selectCard(local);
  await page.getByRole('region', { name: 'page.html 本机资料操作', exact: true }).getByRole('button', { name: '同步到云端', exact: true }).click();
  await expect.poll(async () => (await boardOf(page)).annotations.length, { timeout: 15000 }).toBe(2);
  const uploaded = (await projectArtifacts(page)).find(artifact => artifact.name === 'page.html')!;
  const annotations = (await boardOf(page)).annotations;
  expect(annotations.every((mark: { artifactRef: { artifactId: string } }) => mark.artifactRef.artifactId === uploaded.artifactId)).toBe(true);
  expect(annotations.map((mark: { text?: string }) => mark.text)).toContain('标题改大');
  expect(annotations.some((mark: { kind: string; text?: string }) => mark.kind === 'stroke' && !mark.text)).toBe(true);
});

test('a host capture mark offers the object chip without adding a card layer', async ({ page }) => {
  const { connectViewCaptureDevice } = await import('./canvas-helpers.js');
  await openScenarioProject(page, 'Object-aware annotation tools');
  const host = await connectViewCaptureDevice(page);
  try {
    await page.reload(); await page.bringToFront();
    await expect(page.locator('.host-capture-status')).toContainText('截图送到这里'); host.pushCapture();
    const capture = page.locator('.design-resource-card').filter({ hasText: 'capture.png' });
    await expect(capture).toBeVisible();
    await capture.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '标注修改位置', exact: true }).click();
    await expect(capture.getByLabel('显示对象', { exact: true })).toBeChecked();
    const image = capture.locator('.annotation-box'); const box = await image.boundingBox(); expect(box).toBeTruthy();
    await page.mouse.click(box!.x + box!.width * .2, box!.y + box!.height * .45);
    await expect(capture.locator('.mark-text-prompt .object-chip-button')).toHaveText('圈中 1 个对象');
    await capture.locator('.mark-text-prompt .object-chip-button').click();
    await expect(capture.locator('.object-chip-list')).toContainText('Column A1');
    await nameMark(capture, 'This column');
    await expect(capture.locator('.annotation-pin')).toHaveCount(1);
  } finally { host.socket.close(); }
});
