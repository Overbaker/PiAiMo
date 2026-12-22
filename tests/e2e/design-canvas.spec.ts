// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { provisionFixtureScope } from './scope-fixture.js';
import { test, expect } from '@playwright/test';
import { authenticatedMutation, canvasMenu, cardMenu, currentProjectId, details, emptyPanePoint, openAttentionFolds, openScenarioProject, openTaskDrawer, nameMark, projectArtifacts, removeCard, selectCard, settledTurns, submitIntent, uploadThroughBrowser, useAsInput } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';
import type { Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { assertContract, type CanvasTaskArea } from '@aimo/contracts';
import { boxGlb, parameterExecutor } from './parameter-fixture.js';
import { dockReferenceNames, openDockReferences, connectDocumentDevice, connectRelatedDocumentDevice, twoPagePdf, workspace } from './canvas-helpers.js';

// Inside a workflow the selection has no details panel; the selected node card is the visible selection.
const selectedCard = (page: Page) => page.locator('.design-resource-card.is-selected');
const draftReferences = async (page: Page) => (await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json() as CanvasTaskArea).draft.references;
const card = (page: Page, title: string) => page.locator('.design-resource-card').filter({ hasText: title });
const inputPills = async (page: Page) => (await openDockReferences(page)).getByRole('listitem');
const comparison = (page: Page) => page.locator('.stitch-compare-drawer');
/** The canvas menu has no compare entry (it had no target); comparison opens from an artifact card's menu. */
const openComparison = async (page: Page, title: string) => { await cardMenu(page, card(page, title), '方案版本对比'); await expect(page.getByRole('complementary', { name: '版本对比与变体评估', exact: true })).toBeVisible(); };
const findDrawer = async (page: Page) => { await canvasMenu(page, '查找与关系…'); const drawer = page.getByRole('complementary', { name: '查找与关系', exact: true }); await expect(drawer).toBeVisible(); return drawer; };
const createWorkflow = async (page: Page, title: string) => {
  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill(title);
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText(title);
};
// The breadcrumb's root button carries the current task-area title and returns to the area's root canvas.
const toAreaRoot = async (page: Page) => {
  const title = (await page.getByLabel('当前任务区').locator('option:checked').textContent())!;
  await page.getByRole('navigation', { name: '画布层级' }).getByRole('button', { name: title, exact: true }).click();
};
const submitAction = async (page: Page, text: string) => {
  const action = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
  await submitIntent(page, text);
  return await action;
};

test('visible preview loads beyond the first hundred placements without fetching offscreen images', async ({ page }) => {
  await openScenarioProject(page, 'Visible previews');
  const hidden = await uploadThroughBrowser(page, '远处参考.png', 'image/png', scenarioPng('reference'));
  const visible = await uploadThroughBrowser(page, '当前成果.png', 'image/png', scenarioPng('revision-a'));
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
  await expect(page.getByLabel('当前任务区')).toHaveValue(/.+/);
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea;
  const board = await (await page.request.get(`/api/v1/boards/${area.boardId}`)).json();
  const source = area.placements.find((value) => value.resourceRef.resourceId === hidden.artifactId);
  const last = area.placements.find((value) => value.resourceRef.resourceId === visible.artifactId);
  const placements = [...Array.from({ length: 100 }, (_, index) => ({ ...source, placementId: randomUUID(), position: { x: 10000 + index * 400, y: 10000 } })), { ...last, position: { x: 0, y: 0 } }];
  const { areaId: _id, projectId: _project, boardId: _board, revision, boardRevision: _br, createdAt: _created, updatedAt: _updated, ...fields } = area;
  const saved = await authenticatedMutation(page, `/api/v1/task-areas/${areaId}`, 'PATCH', { ...fields, placements, viewport: { x: 0, y: 0, zoom: 1 }, expectedRevision: revision, expectedBoardRevision: board.revision });
  expect(saved.status()).toBe(200);
  // The canvas loaded before the PATCH still shows both uploads and may be fetching their previews.
  // Leave it for a blank page first so only the reloaded canvas's requests are counted.
  const canvasUrl = page.url();
  await page.goto('about:blank');
  const requested: string[] = [];
  page.on('request', request => { if (request.url().includes('/download-ticket')) requested.push(request.url()); });
  await page.goto(canvasUrl);
  await expect(page.locator('.design-resource-card').filter({ hasText: '当前成果.png' }).locator('img')).toBeVisible();
  // Let any further preview request the canvas would make start before counting.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 300)))));
  expect(requested).toHaveLength(1); expect(requested[0]).toContain(visible.artifactId);
  await expect(page.locator('.design-resource-card').filter({ hasText: '远处参考.png' })).toHaveCount(0);
});

test('root card drag is visible before release and preserves its input after save and reload', async ({ page }) => {
  await workspace(page, 'Root gesture', true);
  const card = page.locator('.design-resource-card').filter({ hasText: '场地参考.png' });
  await expect(card.locator('img')).toBeVisible();
  await useAsInput(page, card);
  await expect(card.getByRole('checkbox', { name: '移出引用', exact: true })).toBeChecked();
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const before = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea;
  const node = page.locator(`.react-flow__node[data-id="${before.placements[0]!.placementId}"]`);
  const initial = await node.evaluate(element => (element as HTMLElement).style.transform);
  const header = await card.locator('header').boundingBox(); expect(header).not.toBeNull();
  await page.mouse.move(header!.x + 50, header!.y + 15); await page.mouse.down();
  await page.mouse.move(header!.x + 130, header!.y + 75, { steps: 15 });
  await expect.poll(() => node.evaluate(element => (element as HTMLElement).style.transform)).not.toBe(initial);
  const during = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea;
  expect(during.placements[0]!.position).toEqual(before.placements[0]!.position);
  await page.mouse.up(); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  await expect.poll(async () => (await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()).placements[0].position).not.toEqual(before.placements[0]!.position);
  const saved = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea;
  expect(saved.draft.references).toEqual(before.draft.references); expect(saved.runRefs).toEqual([]);
  const moved = await node.evaluate(element => (element as HTMLElement).style.transform);
  await page.reload(); await expect(node).toBeVisible();
  await expect.poll(() => node.evaluate(element => (element as HTMLElement).style.transform)).toBe(moved);
  await expect(await dockReferenceNames(page)).toContainText(['场地参考.png']);
});

test('individual card collapse preserves placement and explicit task input across refresh', async ({ page }) => {
  await workspace(page, 'Collapse one card', true);
  const card = page.locator('.design-resource-card').filter({ hasText: '场地参考.png' });
  await useAsInput(page, card);
  await expect(card.getByRole('checkbox', { name: '移出引用', exact: true })).toBeChecked();
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const before = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  await cardMenu(page, card, '折叠卡片');
  await expect(card).toHaveClass(/is-collapsed/);
  await expect(card.locator('img')).toHaveCount(0);
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
  let previewRequests = 0;
  page.on('request', request => { if (request.url().includes('/download-ticket')) previewRequests++; });
  await page.reload(); await expect(card).toHaveClass(/is-collapsed/);
  expect(previewRequests).toBe(0);
  const after = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  expect(after.placements[0].position).toEqual(before.placements[0].position);
  expect(after.draft.references).toEqual(before.draft.references);
  await cardMenu(page, card, '展开卡片'); await expect(card.locator('img')).toBeVisible();
});

test('local layout worker preserves saved nodes and undo restores presentation only', async ({ page }) => {
  await workspace(page, 'Local layout');
  await createWorkflow(page, '布局流程');
  for (const title of ['固定步骤', '待整理步骤']) {
    await page.getByRole('button', { name: '＋ 设计动作', exact: true }).click();
    await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill(title);
    await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
    await expect(page.locator('.design-resource-card').filter({ hasText: title })).toBeVisible();
  }
  const fixed = page.locator('.design-resource-card').filter({ hasText: '固定步骤' }).locator('header');
  const box = await fixed.boundingBox(); expect(box).not.toBeNull();
  await page.mouse.move(box!.x + 40, box!.y + 20); await page.mouse.down(); await page.mouse.move(box!.x + 100, box!.y + 90, { steps: 5 }); await page.mouse.up();
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const read = async () => (await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json());
  await expect.poll(async () => (await read()).workflowLayouts?.[0]?.nodes.length).toBe(1);
  const before = await read();
  await canvasMenu(page, '整理未放置节点');
  await expect.poll(async () => (await read()).workflowLayouts?.[0]?.nodes.length).toBe(2);
  const arranged = await read();
  expect(arranged.workflowLayouts[0].nodes.find((node: { instanceId: string }) => node.instanceId === before.workflowLayouts[0].nodes[0].instanceId)).toEqual(before.workflowLayouts[0].nodes[0]);
  expect(arranged.runRefs).toEqual([]);
  await canvasMenu(page, '撤销自动布局');
  await expect.poll(async () => (await read()).workflowLayouts?.[0]?.nodes.length).toBe(1);
  expect((await read()).workflowLayouts).toEqual(before.workflowLayouts);
});

test('comparison loads PDF pages and GLB only while expanded', async ({ page }) => {
  await openScenarioProject(page, 'Compare drawing and model');
  const pdf = await uploadThroughBrowser(page, '比较图纸.pdf', 'application/pdf', twoPagePdf());
  const model = await uploadThroughBrowser(page, '比较模型.glb', 'model/gltf-binary', boxGlb());
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
  // The canvas menu no longer offers a target-less 「方案版本对比…」.
  await expect(card(page, '比较图纸.pdf')).toBeVisible(); await expect(page.locator('.stitch-transition-overlay')).toHaveCount(0);
  await expect.poll(() => emptyPanePoint(page)).toBeTruthy();
  const point = (await emptyPanePoint(page))!; await page.mouse.click(point.x, point.y, { button: 'right' });
  const canvasActions = page.getByRole('menu', { name: '画布操作' }); await expect(canvasActions).toBeVisible();
  await expect(canvasActions.getByRole('menuitem', { name: /方案版本对比/ })).toHaveCount(0); await page.keyboard.press('Escape'); await expect(canvasActions).toHaveCount(0);
  await openComparison(page, '比较图纸.pdf');
  const drawer = page.getByRole('complementary', { name: '版本对比与变体评估', exact: true });
  await expect(drawer).toBeVisible();
  await drawer.getByLabel('方案 A', { exact: true }).selectOption(`${pdf.artifactId}@${pdf.version}`);
  await drawer.getByLabel('方案 B', { exact: true }).selectOption(`${model.artifactId}@${model.version}`);
  await expect(drawer.locator('img')).toBeVisible();
  await expect(drawer.locator('.model-viewer')).toHaveAttribute('data-state', 'ready');
  await drawer.getByRole('button', { name: '▶', exact: true }).click();
  await expect(drawer.getByText('2 / 2', { exact: true })).toBeVisible();
  await drawer.getByRole('button', { name: '关闭方案对比', exact: true }).click();
  await expect(comparison(page)).toHaveClass(/is-closed/);
  await expect(comparison(page).locator('canvas')).toHaveCount(0);
  await openComparison(page, '比较图纸.pdf');
  await expect(drawer.locator('.model-viewer')).toHaveAttribute('data-state', 'ready');
  await expect(drawer.getByLabel('方案 B', { exact: true })).toHaveValue(`${model.artifactId}@${model.version}`);
});

test('comparison shares camera presets and image zoom without saving placement views', async ({ page }) => {
  test.setTimeout(90_000);
  await openScenarioProject(page, 'Shared comparison views');
  const a = await uploadThroughBrowser(page, 'Camera-A.glb', 'model/gltf-binary', boxGlb());
  const b = await uploadThroughBrowser(page, 'Camera-B.glb', 'model/gltf-binary', boxGlb());
  const imageA = await uploadThroughBrowser(page, 'Image-A.png', 'image/png', scenarioPng('revision-a'));
  const imageB = await uploadThroughBrowser(page, 'Image-B.png', 'image/png', scenarioPng('revision-b'));
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const read = async () => (await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()) as CanvasTaskArea;
  const before = await read();
  await openComparison(page, 'Image-B.png');
  const drawer = comparison(page);
  await drawer.getByLabel('方案 A', { exact: true }).selectOption(`${a.artifactId}@${a.version}`);
  await drawer.getByLabel('方案 B', { exact: true }).selectOption(`${b.artifactId}@${b.version}`);
  const models = drawer.locator('.model-viewer');
  await expect(models).toHaveCount(2);
  await expect(models.nth(0)).toHaveAttribute('data-state', 'ready');
  await expect(models.nth(1)).toHaveAttribute('data-state', 'ready');
  for (const preset of ['plan', 'section', 'elevation', 'axon', 'street']) {
    const previous = await models.evaluateAll(elements => elements.map(element => Number((element as HTMLElement).dataset.renderCount)));
    await drawer.locator(`[data-preset="${preset}"]`).click();
    await expect(drawer.locator(`[data-preset="${preset}"]`)).toHaveAttribute('aria-pressed', 'true');
    for (let column = 0; column < 2; column++) await expect.poll(async () => Number(await models.nth(column).getAttribute('data-render-count'))).toBeGreaterThan(previous[column]!);
  }
  for (const side of [0, 1]) {
    const peer = models.nth(1 - side), previous = Number(await peer.getAttribute('data-render-count'));
    await models.nth(side).locator('.model-surface').press('ArrowLeft');
    await expect.poll(async () => Number(await peer.getAttribute('data-render-count'))).toBeGreaterThan(previous);
  }
  await drawer.getByLabel('方案 A', { exact: true }).selectOption(`${imageA.artifactId}@${imageA.version}`);
  await drawer.getByLabel('方案 B', { exact: true }).selectOption(`${imageB.artifactId}@${imageB.version}`);
  const images = drawer.locator('.stitch-compare-img'); await expect(images).toHaveCount(2);
  await drawer.getByRole('button', { name: '放大图片', exact: true }).click();
  await expect(images.nth(0)).toHaveCSS('transform', 'matrix(1.25, 0, 0, 1.25, 0, 0)');
  await expect(images.nth(1)).toHaveCSS('transform', 'matrix(1.25, 0, 0, 1.25, 0, 0)');
  const host = drawer.locator('.stitch-compare-image-viewport').nth(1), box = (await host.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, -100);
  await expect.poll(async () => images.evaluateAll(elements => elements.map(element => getComputedStyle(element).transform)))
    .toEqual([expect.stringMatching(/^matrix\(1\.5/), expect.stringMatching(/^matrix\(1\.5/)]);
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 15); await page.mouse.up();
  const transforms = await images.evaluateAll(elements => elements.map(element => getComputedStyle(element).transform));
  expect(transforms[0]).toEqual(transforms[1]);
  // CSS percentage translations use fractional widths; clientWidth is rounded to whole pixels.
  const matrix = transforms[0]!.slice(7, -1).split(',').map(Number);
  expect(matrix[4]).toBeCloseTo(20, 0); expect(matrix[5]).toBeCloseTo(15, 0);
  await drawer.getByRole('button', { name: '重置图片视图', exact: true }).click();
  await expect(images.nth(0)).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  await expect(images.nth(1)).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  expect((await read()).placements).toEqual(before.placements);
  await drawer.getByRole('button', { name: '关闭方案对比', exact: true }).click();
  await expect(drawer.locator('canvas')).toHaveCount(0);
});

test('a composed compare group opens both exact results side by side and switches presets', async ({ page }) => {
  await openScenarioProject(page, 'Composed comparison');
  const admitted = await (await submitAction(page, '[E2E:compare] 比较两个方案')).json();
  await settledTurns(page, 1);
  await canvasMenu(page, '显示全部卡片');
  const group = page.locator('.react-flow__node.row-compare-group');
  await expect(group).toHaveCount(2);
  for (const node of await group.all()) await expect(node.getByRole('button', { name: '并置', exact: true })).toBeVisible();
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const read = async () => (await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()) as CanvasTaskArea;
  const before = await read();
  const run = await (await page.request.get(`/api/v1/runs/${admitted.receipt.runId}`)).json();
  await group.first().getByRole('button', { name: '并置', exact: true }).click();
  const drawer = comparison(page);
  await expect(drawer.getByLabel('方案 A', { exact: true })).toHaveValue(`${run.deliverableRefs[0].artifactId}@${run.deliverableRefs[0].version}`);
  await expect(drawer.getByLabel('方案 B', { exact: true })).toHaveValue(`${run.deliverableRefs[1].artifactId}@${run.deliverableRefs[1].version}`);
  await expect(drawer.locator('img')).toHaveCount(2);
  await expect(drawer.locator('[data-preset="plan"]')).toHaveAttribute('aria-pressed', 'true');
  await drawer.locator('[data-preset="elevation"]').click();
  await expect(drawer.locator('[data-preset="elevation"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(drawer.locator('[data-preset="plan"]')).toHaveAttribute('aria-pressed', 'false');
  await drawer.getByRole('button', { name: '关闭方案对比', exact: true }).click();
  // A second member also opens the composition's initial preset, rather than the last drawer state.
  await group.last().getByRole('button', { name: '并置', exact: true }).click();
  await expect(drawer.locator('[data-preset="plan"]')).toHaveAttribute('aria-pressed', 'true');
  expect((await read()).placements).toEqual(before.placements);
});

test('composition recommends a projection until it changes and labels only focused input edges', async ({ page }) => {
  await workspace(page, 'Composition display decisions', true);
  const basis = card(page, '场地参考.png');
  await useAsInput(page, basis);
  await submitAction(page, '[E2E:compose] 核对入口净宽');
  await settledTurns(page, 1);
  await canvasMenu(page, '显示全部卡片');
  const anchor = page.locator('.design-anchor-card[data-anchor-id="e2e-width"]');
  await expect(anchor).toHaveCount(1);
  await cardMenu(page, anchor, '换投影');
  await expect(page.getByRole('menuitemradio', { name: /表格.*AI 推荐/ })).toBeVisible();
  await page.getByRole('menuitemradio', { name: '平面', exact: true }).click();
  await expect(page.getByLabel('设计意图', { exact: true })).toHaveValue('把 入口净宽 换成 平面 投影');
  await expect(page.getByLabel('设计意图', { exact: true })).toBeFocused();
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const read = async () => (await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()) as CanvasTaskArea;
  expect((await read()).runRefs).toHaveLength(1); // Prefilling never submits a run.
  await page.getByLabel('设计意图', { exact: true }).fill('');

  const task = page.locator('.design-resource-card.kind-task');
  await selectCard(task);
  await expect(page.locator('.react-flow__edge.design-edge-reference')).toHaveCount(1);
  await expect(page.locator('.react-flow__edge.design-edge-reference')).toContainText('约束');
  const graphUrl = `/api/v1/projects/${await currentProjectId(page)}/design-resources`;
  const graphBefore = await (await page.request.get(graphUrl)).json();
  // Selecting a result that was not an input clears the focused reference edge.
  await selectCard(anchor);
  await expect(page.locator('.react-flow__edge.design-edge-reference')).toHaveCount(0);
  const first = (await projectArtifacts(page)).find(value => value.mediaType === 'application/vnd.aimo.anchor+json')!;
  await cardMenu(page, anchor, '添加引用');
  const changed = await (await submitAction(page, '[E2E:anchor] ' + JSON.stringify({ parentAnchorRef: { artifactId: first.artifactId, version: first.version }, projectionFormat: 'html' }))).json();
  await settledTurns(page, 2);
  await canvasMenu(page, '显示全部卡片');
  const changedRun = await (await page.request.get(`/api/v1/runs/${changed.receipt.runId}`)).json();
  const changedRef = changedRun.deliverableRefs[0];
  const changedPlacement = (await read()).placements.find(value => value.resourceRef.kind === 'artifact' && value.resourceRef.resourceId === changedRef.artifactId && value.resourceRef.version === changedRef.version)!;
  expect(changedPlacement).toBeDefined();
  // Immutable historical cards can share the anchor id; inspect this run's exact delivered version.
  const changedAnchor = page.locator(`.react-flow__node[data-id="${changedPlacement.placementId}"] .design-anchor-card[data-anchor-id="e2e-width"]`);
  await expect(changedAnchor.locator('iframe')).toHaveAttribute('sandbox', '');
  await cardMenu(page, changedAnchor, '换投影');
  await expect(page.getByRole('menu', { name: '卡片操作' })).not.toContainText('AI 推荐');
  await page.keyboard.press('Escape');
  expect((await (await page.request.get(graphUrl)).json()).relations.filter((relation: any) => relation.provenance === 'user')).toEqual(graphBefore.relations.filter((relation: any) => relation.provenance === 'user'));
});

test('an anchor addresses the dock, freezes its input, attaches a task and exposes history and symmetric assets', async ({ page }) => {
  await workspace(page, 'Anchor journey', true);
  const basis = card(page, '场地参考.png');
  await useAsInput(page, basis);
  await submitAction(page, '[E2E:anchor] {}');
  await settledTurns(page, 1);
  await canvasMenu(page, '显示全部卡片');
  const anchor = page.locator('.design-resource-card').filter({ has: page.locator('.design-anchor-card[data-anchor-id="e2e-width"]') });
  await selectCard(anchor.locator('.design-anchor-card'));
  await expect(basis.locator('xpath=..')).toHaveClass(/is-highlight-target/);
  await cardMenu(page, anchor.locator('.design-anchor-card'), '添加引用');
  await expect(page.locator('.aimo-dock-address')).toContainText('入口净宽');
  const ref = (await projectArtifacts(page)).find(value => value.mediaType === 'application/vnd.aimo.anchor+json')!;
  const accepted = await (await submitAction(page, '[E2E:no-file] 解释此约束')).json();
  await settledTurns(page, 2);
  const run = await (await page.request.get(`/api/v1/runs/${accepted.receipt.runId}`)).json();
  expect(run.frozenInput.inputArtifactRefs).toContainEqual({ artifactId: ref.artifactId, version: ref.version });
  await canvasMenu(page, '显示全部卡片');
  const attached = page.locator('.design-resource-card.kind-task').filter({ hasText: '解释此约束' });
  await expect(attached).toContainText('挂在：入口净宽');
  await selectCard(attached);
  await expect(page.locator('.design-edge-tension')).toHaveCount(1);
  await selectCard(basis);
  // Selecting the source can pan the anchor offscreen; restore the viewport before inspecting it.
  await canvasMenu(page, '显示全部卡片');
  await expect(anchor.locator('xpath=..')).toHaveClass(/is-highlight-target/);
  await expect(page.locator('.design-edge-tension')).toHaveCount(0);
  await selectCard(anchor.locator('.design-anchor-card'));
  await expect(details(page).getByRole('region', { name: '版本历史', exact: true }).getByRole('button')).toHaveCount(1);
  await details(page).getByRole('region', { name: '投影选项', exact: true }).getByRole('button', { name: '表格', exact: true }).click();
  await expect(page.getByLabel('设计意图', { exact: true })).toHaveValue('把 入口净宽 换成 表格 投影');
  await expect(page.getByLabel('设计意图', { exact: true })).toBeFocused();
  await page.getByLabel('设计意图', { exact: true }).fill('');
  await details(page).getByRole('button', { name: '确认', exact: true }).click();
  await expect(details(page).getByRole('region', { name: '版本历史', exact: true }).getByRole('button')).toHaveCount(2);
});

test('comparison adopts one exact version without submitting work or changing source artifacts', async ({ page }) => {
  await openScenarioProject(page, 'Compare options');
  const first = await uploadThroughBrowser(page, '方案A.png', 'image/png', scenarioPng('revision-a'));
  const second = await uploadThroughBrowser(page, '方案B.png', 'image/png', scenarioPng('revision-b'));
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
  await expect(page.getByLabel('当前任务区')).toHaveValue(/.+/);
  const areaId = await page.getByLabel('当前任务区').inputValue();
  await openComparison(page, '方案A.png');
  const drawer = page.getByRole('complementary', { name: '版本对比与变体评估', exact: true });
  await drawer.getByLabel('方案 A', { exact: true }).selectOption(`${first.artifactId}@${first.version}`);
  await drawer.getByLabel('方案 B', { exact: true }).selectOption(`${second.artifactId}@${second.version}`);
  await expect(drawer.locator('img')).toHaveCount(2);
  await drawer.getByRole('button', { name: '将 方案 B 设为唯一设计基准', exact: true }).click();
  await expect(drawer).toContainText('已采用 方案B.png');
  const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  expect(area.adoptedRefs).toEqual([{ artifactId: second.artifactId, version: second.version }]); expect(area.runRefs).toEqual([]);
  for (const original of [first, second]) {
    const current = await (await page.request.get(`/api/v1/artifacts/${original.artifactId}?version=${original.version}`)).json();
    expect(current.contentHash).toBe(original.contentHash); expect(current.name).toBe(original.name);
  }
  await page.reload();
  expect((await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()).adoptedRefs).toEqual(area.adoptedRefs);
  await openComparison(page, '方案A.png');
  await drawer.getByLabel('方案 A', { exact: true }).selectOption(`${first.artifactId}@${first.version}`);
  await drawer.getByLabel('方案 B', { exact: true }).selectOption(`${second.artifactId}@${second.version}`);
  const baseline = drawer.locator('.stitch-compare-card').filter({ has: page.locator('.stitch-compare-current-badge') });
  await expect(baseline).toHaveCount(1);
  await expect(baseline.getByRole('combobox')).toHaveValue(`${second.artifactId}@${second.version}`);
  await expect(baseline.locator('.stitch-compare-meta')).toContainText('不可变版本 v1');
  await expect(baseline.getByRole('button', { name: '✓ 当前已作为基准', exact: true })).toBeDisabled();
  await drawer.getByRole('button', { name: '关闭方案对比', exact: true }).click();
  const receipt = await (await submitAction(page, '[E2E:no-file] 说明当前基准')).json();
  const run = await (await page.request.get(`/api/v1/runs/${receipt.receipt.runId}`)).json();
  expect(run.frozenInput.inputArtifactRefs).toEqual(area.adoptedRefs);
});

test('canvas parameter sidebar runs against task documents and returns the run to its area', async ({ page }) => {
  test.setTimeout(90_000);
  await openScenarioProject(page, 'Canvas parameter run');
  const executor = await parameterExecutor(page);
  let alternative: Awaited<ReturnType<typeof connectDocumentDevice>> | undefined;
  try {
    const template = await uploadThroughBrowser(page, 'canvas-template.cs', 'text/plain', Buffer.from('var height = {{aimo:height}};'));
    await uploadThroughBrowser(page, 'canvas-program.json', 'application/json', Buffer.from(JSON.stringify({ schemaVersion: 'aimo/parameter-program/v1', title: '[E2E:program] 画布参数方案', execution: { kind: 'code', lane: 'CSharpCode', templateRef: { artifactId: template.artifactId, version: template.version } }, parameters: [{ name: 'height', label: '高度', type: 'number', default: 12, minimum: 1, maximum: 50, step: .5, unit: 'm' }], values: { height: 12 }, inputBindings: [] })));
    await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
    const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
    await expect(page.getByLabel('当前任务区')).toHaveValue(/.+/);
    const areaId = await page.getByLabel('当前任务区').inputValue();
    alternative = await connectDocumentDevice(page, 1, false, '另一台设计电脑');
    await provisionFixtureScope(page, [...executor.targets, alternative.target]);
    const card = page.locator('.design-resource-card').filter({ hasText: 'canvas-program.json' });
    await cardMenu(page, card, '全部参数');
    await expect(page.getByRole('dialog', { name: 'canvas-program.json' })).toBeVisible();
    await expect(page.getByLabel('高度', { exact: true })).toHaveValue('12');
    await expect(page.getByLabel('参数运行文档').locator('option')).toHaveCount(3);
    await expect(page.getByLabel('参数运行文档')).toHaveValue('');
    const chosen = await page.getByLabel('参数运行文档').locator('option').filter({ hasText: executor.targets[0]!.documentId.slice(0, 8) }).getAttribute('value');
    await page.getByLabel('参数运行文档').selectOption(chosen!);
    await page.getByLabel('高度', { exact: true }).fill('18.5');
    expect(executor.submissions).toHaveLength(0);
    let loseReceipt = true;
    const submittedBodies: unknown[] = [];
    await page.route('**/api/v1/task-areas/*/actions', async route => {
      submittedBodies.push(route.request().postDataJSON());
      if (loseReceipt) { loseReceipt = false; await route.fetch(); await route.abort('failed'); }
      else await route.continue();
    });
    await page.getByRole('button', { name: '运行此版本', exact: true }).click();
    await expect.poll(() => executor.submissions.length).toBe(1);
    await expect.poll(() => executor.submissions[0]!.code).toBe('var height = 18.5d;');
    const runId = executor.submissions[0]!.submit.runId;
    await expect.poll(async () => {
      expect(executor.errors.map(String)).toEqual([]);
      return (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).outcome;
    }, { timeout: 30_000 }).toBe('succeeded');
    await page.reload();
    const recovery = await openTaskDrawer(page);
    await recovery.getByRole('button', { name: '核查参数运行', exact: true }).click();
    await expect(page.getByRole('button', { name: '核查参数运行', exact: true })).toHaveCount(0);
    expect(submittedBodies).toHaveLength(2); expect(submittedBodies[1]).toEqual(submittedBodies[0]);
    expect(executor.submissions).toHaveLength(1);
    const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
    expect(area.runRefs).toContain(runId);
    expect(executor.errors.map(String)).toEqual([]);
  } finally { executor.close(); alternative?.socket.terminate(); }
});

test('canvas model camera and note survive refresh without native editing claims', async ({ page }) => {
  await openScenarioProject(page, 'Saved model view');
  await uploadThroughBrowser(page, '视角模型.glb', 'model/gltf-binary', boxGlb());
  await page.keyboard.press('Control+s');
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
  const card = page.locator('.design-resource-card').filter({ hasText: '视角模型.glb' });
  await card.locator('header').click();
  const view = page.getByLabel('模型视角', { exact: true });
  await expect(view.locator('canvas')).toHaveCount(0);
  await view.getByRole('button', { name: '展开模型视图', exact: true }).click();
  await expect(view.locator('.model-viewer')).toHaveAttribute('data-state', 'ready');
  await expect(view).toContainText('没有已验证的宿主构件映射');
  await view.getByRole('button', { name: '放大', exact: true }).click();
  await view.getByRole('button', { name: '标记视图区域', exact: true }).click();
  const overlay = view.getByLabel('模型视图区域标记');
  const box = await overlay.boundingBox(); expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width * .2, box!.y + box!.height * .25); await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * .7, box!.y + box!.height * .75, { steps: 4 }); await page.mouse.up();
  await expect(view.getByLabel('已保存视图区域')).toBeVisible();
  await view.getByLabel('模型视图备注').fill('从此角度检查入口');
  await view.getByRole('button', { name: '保存当前视角', exact: true }).click();
  await expect(view).toContainText('视角与备注已保存');
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const saved = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  const camera = saved.placements[0].modelView;
  expect(camera.note).toBe('从此角度检查入口'); expect(camera.meaning).toBe('visual_reference');
  expect(camera.region.x).toBeCloseTo(.2, 2); expect(camera.region.y).toBeCloseTo(.25, 2);
  expect(camera.region.width).toBeCloseTo(.5, 2); expect(camera.region.height).toBeCloseTo(.5, 2);
  await view.getByRole('button', { name: '引用这个视角', exact: true }).click();
  await expect(view).toContainText('这个视角与备注已加入本次输入');
  await view.getByRole('button', { name: '缩小', exact: true }).click();
  await expect(await dockReferenceNames(page)).toContainText(['视角模型.glb']);
  const accepted = await (await submitAction(page, '[E2E:preview-hold] 检查模型入口')).json();
  const run = await (await page.request.get(`/api/v1/runs/${accepted.receipt.runId}`)).json();
  expect(run.frozenInput.modelViews).toEqual([camera]);
  // Sending freezes the view and clears the turn's draft references (D3).
  await expect(page.locator('.aimo-dock-ref-count')).toHaveCount(0);
  const removed = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  expect(removed.draft.modelViews).toEqual([]);
  expect(removed.placements[0].modelView).toEqual(camera);
  expect((await (await page.request.get(`/api/v1/runs/${accepted.receipt.runId}`)).json()).frozenInput.modelViews).toEqual([camera]);
  await page.setViewportSize({ width: 800, height: 600 });
  await page.reload(); await card.locator('header').click();
  await view.getByRole('button', { name: '展开模型视图', exact: true }).click();
  await expect(view.locator('.model-viewer')).toHaveAttribute('data-state', 'ready');
  await expect(view.getByLabel('模型视图备注')).toHaveValue(camera.note);
  await expect(view.getByLabel('已保存视图区域')).toBeVisible();
  await view.getByRole('button', { name: '回放标记区域', exact: true }).click();
  await expect(view.getByLabel('模型标记区域回放')).toBeVisible();
  const replayBox = await view.getByLabel('模型标记区域回放').boundingBox();
  const canvasBox = await view.locator('canvas').boundingBox();
  expect(replayBox!.width / canvasBox!.width).toBeCloseTo(camera.region.width, 2);
  expect(replayBox!.height / canvasBox!.height).toBeCloseTo(camera.region.height, 2);
  await view.getByRole('button', { name: '放大', exact: true }).click();
  await expect(view.getByLabel('模型标记区域回放')).toHaveCount(0);
  await view.getByRole('button', { name: '回放标记区域', exact: true }).click();
  await view.getByRole('button', { name: '保存当前视角', exact: true }).click();
  await expect(view).toContainText('视角与备注已保存');
  const restored = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  expect(restored.placements[0].modelView.camera.aspect).toBeCloseTo(camera.camera.aspect, 8);
  for (const key of ['position', 'target', 'up']) camera.camera[key].forEach((value: number, index: number) => expect(restored.placements[0].modelView.camera[key][index]).toBeCloseTo(value, 8));
});


test('single project canvas restores area drafts and references without reading chat', async ({ page }, testInfo) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await workspace(page, 'Canvas project', true);
  await expect(page.locator('.react-flow')).toHaveCount(1);
  await expect(page.locator('.design-resource-card').first()).toBeVisible({ timeout: 5000 }).catch(async error => {
    const diagnostic = await page.locator('.react-flow').evaluate(element => {
      const key = Object.keys(element).find(value => value.startsWith('__reactFiber'));
      let fiber = key ? (element as unknown as Record<string, any>)[key] : undefined;
      const stores = [];
      while (fiber) {
        let hook = fiber.memoizedState;
        while (hook && typeof hook === 'object' && 'memoizedState' in hook) {
          const state = hook.memoizedState;
          if (state && typeof state.getState === 'function') {
            const value = state.getState();
            if (value.nodeLookup) stores.push({ width: value.width, height: value.height, transform: value.transform, nodes: value.nodes, internals: [...value.nodeLookup.values()] });
          }
          hook = hook.next;
        }
        fiber = fiber.return;
      }
      return { rect: element.getBoundingClientRect().toJSON(), stores };
    });
    await testInfo.attach('canvas-initialization.json', { body: JSON.stringify(diagnostic), contentType: 'application/json' });
    throw error;
  });
  await useAsInput(page, page.locator('.design-resource-card'));
  await expect(await dockReferenceNames(page)).toContainText(['场地参考.png']);
  const first = await page.getByLabel('当前任务区').inputValue();
  const intent = page.getByLabel('设计意图', { exact: true });
  await intent.fill('保留首个方案的草稿');
  await canvasMenu(page, '新建任务区…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('立面方案 B');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.getByLabel('当前任务区')).not.toHaveValue(first);
  await expect(intent).toHaveValue('');
  await expect(page.locator('.aimo-dock-ref-count')).toHaveCount(0);
  await page.getByLabel('当前任务区').selectOption(first);
  await expect(intent).toHaveValue('保留首个方案的草稿');
  await expect(await inputPills(page)).toHaveCount(1);
  await page.reload();
  await expect(intent).toHaveValue('保留首个方案的草稿');
  await expect(await inputPills(page)).toHaveCount(1);
  await expect(page.locator('.conversation-panel')).toBeHidden();
  expect(errors).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('design-canvas.png') });
});

test('artifact cards drag into the exact input slot and image marks create a versioned modify-here input without dispatch', async ({ page }) => {
  await workspace(page, 'Visual inputs', true);
  const card = page.locator('.design-resource-card').filter({ hasText: '场地参考.png' });
  await expect(card.locator('img')).toBeVisible();
  await useAsInput(page, card);
  await expect(await dockReferenceNames(page)).toContainText(['场地参考.png']);
  await expect(await inputPills(page)).toHaveAttribute('title', '场地参考.png · v1');
  await expect.poll(async () => (await draftReferences(page)).map(value => [value.artifactRef.version, value.pageId])).toEqual([[1, 'page-1']]);
  await expect(page.locator('.design-task-row')).toHaveCount(0);
  await page.getByRole('button', { name: '移出引用：场地参考.png', exact: true }).click();
  await expect(page.locator('.aimo-dock-ref-count')).toHaveCount(0);
  await expect.poll(async () => (await draftReferences(page)).length).toBe(0);
  await cardMenu(page, card, '标注修改位置');
  await expect(card.locator('.design-mark-bar')).toContainText('点击位置或拖出区域以标记');
  const image = card.locator('img'), box = await image.boundingBox(); expect(box).not.toBeNull();
  await image.click({ position: { x: box!.width / 2, y: box!.height / 2 } });
  // Nothing is saved before the mark's text is entered.
  await expect(card.getByRole('dialog', { name: '标注内容', exact: true })).toBeVisible();
  const boardId = (await (await page.request.get('/api/v1/projects/' + await currentProjectId(page))).json()).defaultBoardId;
  expect((await (await page.request.get(`/api/v1/boards/${boardId}`)).json()).annotations).toHaveLength(0);
  await nameMark(card, '入口改为双开门');
  await expect(card.locator('.design-mark-bar')).toHaveCount(0);
  await expect(await dockReferenceNames(page)).toContainText(['场地参考.png']);
  await expect(await inputPills(page)).toHaveAttribute('title', '场地参考.png · v1');
  await expect.poll(async () => (await draftReferences(page)).map(value => [value.artifactRef.version, value.pageId])).toEqual([[1, 'page-1']]);
  await expect.poll(async () => (await (await page.request.get(`/api/v1/boards/${boardId}`)).json()).annotations.length).toBe(1);
  const board = await (await page.request.get(`/api/v1/boards/${boardId}`)).json();
  expect(board.annotations).toHaveLength(1); expect(board.annotations[0]).toMatchObject({ artifactRef: { version: 1 }, pageId: 'page-1', kind: 'text', text: '入口改为双开门' });
  expect(board.annotations[0].position.x).toBeCloseTo(.5, 2); expect(board.annotations[0].position.y).toBeCloseTo(.5, 2);
  await expect(page.locator('.design-task-row')).toHaveCount(0);
  await page.reload();
  await expect(await inputPills(page)).toHaveAttribute('title', '场地参考.png · v1');
  await expect.poll(async () => (await draftReferences(page)).map(value => [value.artifactRef.version, value.pageId])).toEqual([[1, 'page-1']]);
  expect((await (await page.request.get(`/api/v1/boards/${boardId}`)).json()).annotations).toEqual(board.annotations);
  await expect(page.locator('.conversation-panel')).toBeHidden();
});

test('root canvas renders version-bound resource relations and keeps ledger provenance read-only', async ({ page }) => {
  await openScenarioProject(page, 'Root resource relations');
  const input = await uploadThroughBrowser(page, '源图.png', 'image/png', scenarioPng('reference'));
  const output = await uploadThroughBrowser(page, '成果图.png', 'image/png', scenarioPng('revision-a'));
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const projectId = await currentProjectId(page);
  const source = await authenticatedMutation(page, `/api/v1/projects/${projectId}/design-resources`, 'POST', { resourceId: 'source-wrapper', kind: 'artifact', title: '源图', artifactRef: { artifactId: input.artifactId, version: input.version } }); expect(source.status()).toBe(200);
  const result = await authenticatedMutation(page, `/api/v1/projects/${projectId}/design-resources`, 'POST', { resourceId: 'result-wrapper', kind: 'artifact', title: '成果图', artifactRef: { artifactId: output.artifactId, version: output.version } }); expect(result.status()).toBe(200);
  // Ledger projection fixture: the service's evidence checks are covered by design-provenance.test.ts.
  await page.route(/\/api\/v1\/projects\/[^/]+\/(?:design-resources|design-relations\/remove)$/, async route => {
    const response = await route.fetch(), value = await response.json();
    value.relations.push({ relationId: 'verified-provenance', projectId, kind: 'derived_from', sourceResourceId: 'source-wrapper', targetResourceId: 'result-wrapper', owner: 'ledger', evidenceRef: 'fixture-execution', revision: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    await route.fulfill({ response, json: value });
  });
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
  await expect(page.locator('.design-edge-derived_from')).toHaveCount(1);
  const drawer = await findDrawer(page);
  await drawer.getByText('添加资料关系', { exact: true }).click();
  await drawer.getByLabel('关系起点', { exact: true }).selectOption('source-wrapper');
  await drawer.getByLabel('关系终点', { exact: true }).selectOption('result-wrapper');
  await drawer.getByRole('button', { name: '保存资料关系', exact: true }).click();
  await expect(page.locator('.design-edge-references')).toHaveCount(1);
  await drawer.getByText('关系 · 2/2', { exact: true }).click();
  const listing = drawer.getByRole('list', { name: '关系列表', exact: true });
  await expect(listing).toContainText('只读'); await expect(listing.getByRole('button', { name: /移除/ })).toHaveCount(1);
  const kindEditor = listing.getByRole('combobox', { name: '修改关系用途 源图.png → 成果图.png', exact: true });
  await expect(listing.getByRole('combobox')).toHaveCount(1);
  const firstUpdate = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/design-relations'));
  await kindEditor.selectOption('navigates_to');
  const firstBody = (await firstUpdate).postDataJSON();
  await expect(page.locator('.design-edge-navigates_to')).toHaveCount(1);
  await expect(page.locator('.design-edge-references')).toHaveCount(0);
  const secondUpdate = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/design-relations'));
  await kindEditor.selectOption('references');
  const secondBody = (await secondUpdate).postDataJSON();
  expect(secondBody.relationId).toBe(firstBody.relationId);
  expect(secondBody.expectedRevision).toBe(firstBody.expectedRevision + 1);
  await expect(page.locator('.design-edge-references')).toHaveCount(1);
  await listing.getByRole('button', { name: '移除参考关系 源图.png → 成果图.png', exact: true }).click();
  await expect(page.locator('.design-edge-references')).toHaveCount(0);
  await expect(listing.getByRole('button', { name: /移除/ })).toHaveCount(0);
  const filter = drawer.getByRole('group', { name: '关系显示', exact: true }).getByRole('checkbox', { name: /历史证据/ });
  await filter.uncheck(); await expect(page.locator('.design-edge-derived_from')).toHaveCount(0);
  await filter.check(); await expect(page.locator('.design-edge-derived_from')).toHaveCount(1);
  await listing.getByRole('button', { name: '成果图.png', exact: true }).click(); await expect(details(page)).toContainText('成果图.png');
  await expect(page.locator('.design-task-row')).toHaveCount(0);
});

test('relationship filters are presentation-only and keyboard data links use explicit public ports', async ({ page }) => {
  await workspace(page, 'Relationship controls');
  const create = (title: string) => createWorkflow(page, title);
  await create('关系研究');
  const projectId = await currentProjectId(page), list = await (await page.request.get(`/api/v1/projects/${projectId}/design-workflows`)).json(), id = list.workflows[0].workflowId;
  const schema = { dataType: 'number', collection: 'single', schemaVersion: 'v1', unit: 'm' };
  const relations = ['references', 'navigates_to', 'contains', 'depends_on'].map(kind => ({ relationId: kind, kind, source: { nodeId: 'a' }, target: { nodeId: 'b' } }));
  const seeded = await authenticatedMutation(page, `/api/v1/design-workflows/${id}`, 'PATCH', { expectedRevision: 0, title: '关系研究', nodes: [{ instanceId: 'a', kind: 'action', title: '源步骤', ports: [{ portId: 'out', direction: 'output', schema }] }, { instanceId: 'b', kind: 'action', title: '目标步骤', ports: [{ portId: 'in', direction: 'input', schema }] }], relations, publicPorts: [] });
  expect(seeded.status()).toBe(200);
  await toAreaRoot(page); await cardMenu(page, card(page, '关系研究'), '进入流程');
  let drawer = await findDrawer(page);
  await drawer.getByText('关系 · 4/4', { exact: true }).click();
  const filters = drawer.getByRole('group', { name: '关系显示', exact: true });
  await expect(filters.getByRole('checkbox')).toHaveCount(6);
  const references = filters.getByRole('checkbox', { name: /参考资料/ }); await references.uncheck();
  await expect(page.locator('.react-flow__edge.design-edge-references')).toHaveCount(0);
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  const afterFilter = await (await page.request.get(`/api/v1/design-workflows/${id}`)).json();
  expect(afterFilter.draft.revision).toBe(1); expect(afterFilter.draft.relations).toHaveLength(4);
  await references.focus(); await page.keyboard.press('Space'); await expect(references).toBeChecked();
  await drawer.getByRole('button', { name: '关闭查找与关系', exact: true }).click();
  await page.locator('.react-flow__node[data-id="a"] header').click();
  await page.getByLabel('关系用途', { exact: true }).selectOption('data_binding');
  await page.getByLabel('关联步骤', { exact: true }).selectOption('b');
  await expect(page.getByRole('button', { name: '建立关系', exact: true })).toBeDisabled();
  await page.getByLabel('输出端口', { exact: true }).selectOption('out'); await page.getByLabel('输入端口', { exact: true }).selectOption('in');
  await page.getByRole('button', { name: '建立关系', exact: true }).click(); await expect(page.locator('.design-edge-data_binding')).toHaveCount(1);
  drawer = await findDrawer(page);
  if (!await drawer.getByRole('list', { name: '关系列表', exact: true }).isVisible()) await drawer.getByText('关系 · 5/5', { exact: true }).click();
  await drawer.getByRole('button', { name: '移除参考关系 源步骤 → 目标步骤', exact: true }).click(); await expect(page.locator('.design-edge-references')).toHaveCount(0);
  await drawer.getByRole('button', { name: '关闭查找与关系', exact: true }).click();
  const saved = await (await page.request.get(`/api/v1/design-workflows/${id}`)).json();
  expect(saved.draft.relations.find((value: any) => value.kind === 'data_binding')).toMatchObject({ source: { nodeId: 'a', portId: 'out' }, target: { nodeId: 'b', portId: 'in' } });
  await page.getByRole('button', { name: '保存为版本', exact: true }).click(); await expect(page.getByText('已保存版本 v1', { exact: true })).toBeVisible();
  await create('关系容器'); await page.getByLabel('已发布子流程', { exact: true }).selectOption({ label: '关系研究 · v1' }); await page.getByRole('button', { name: '加入子流程', exact: true }).click();
  await cardMenu(page, card(page, '关系研究'), '进入流程');
  await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText('关系研究 · v1');
  drawer = await findDrawer(page);
  await drawer.getByText('关系 · 4/4', { exact: true }).click();
  await expect(drawer.getByRole('list', { name: '关系列表', exact: true }).getByText('只读', { exact: true })).toHaveCount(4);
  await expect(page.getByRole('button', { name: /移除.*关系/ })).toHaveCount(0);
  await expect(page.locator('.design-task-row')).toHaveCount(0);
});

test('workflow cards enter a reusable flow and return to the same task area', async ({ page }) => {
  await workspace(page, 'Nested workflow');
  const area = await page.getByLabel('当前任务区').inputValue();
  await createWorkflow(page, '立面生成流程');
  const projectId = await currentProjectId(page);
  const listing = await (await page.request.get(`/api/v1/projects/${projectId}/design-workflows`)).json();
  const workflowId = listing.workflows.find((value: { title: string }) => value.title === '立面生成流程').workflowId;
  const schema = { dataType: 'geometry', collection: 'single', schemaVersion: 'geometry.v1', unit: 'm' };
  const updated = await authenticatedMutation(page, `/api/v1/design-workflows/${workflowId}`, 'PATCH', { expectedRevision: 0, title: '立面生成流程', nodes: [{ instanceId: 'source', kind: 'action', title: '生成体量', ports: [{ portId: 'mesh', direction: 'output', schema }] }, { instanceId: 'analysis', kind: 'action', title: '分析体量', ports: [{ portId: 'model', direction: 'input', schema }] }], relations: [{ relationId: 'geometry', kind: 'data_binding', source: { nodeId: 'source', portId: 'mesh' }, target: { nodeId: 'analysis', portId: 'model' } }], publicPorts: [] });
  expect(updated.status()).toBe(200);
  await toAreaRoot(page);
  await expect(page.locator('.design-resource-card')).toContainText('立面生成流程');
  await cardMenu(page, card(page, '立面生成流程'), '进入流程');
  await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText('立面生成流程');
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
  await expect(page.locator('.design-resource-card')).toContainText(['生成体量', '分析体量']);
  await expect(page.getByLabel('当前任务区')).toHaveValue(area);
  const source = page.locator('.react-flow__node[data-id="source"]');
  const before = await source.evaluate(element => (element as HTMLElement).style.transform);
  const box = await source.locator('header').boundingBox(); expect(box).not.toBeNull();
  await page.mouse.move(box!.x + 120, box!.y + 20);
  await page.mouse.down(); await page.mouse.move(box!.x + 220, box!.y + 100, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => {
    const saved = await (await page.request.get(`/api/v1/task-areas/${area}`)).json();
    return saved.workflowLayouts?.[0]?.nodes?.[0]?.instanceId;
  }).toBe('source');
  await expect(source).toBeVisible();
  const moved = await source.evaluate(element => (element as HTMLElement).style.transform); expect(moved).not.toBe(before);
  await expect(selectedCard(page)).toContainText('生成体量');
  await toAreaRoot(page);
  await selectCard(card(page, '立面生成流程'));
  await expect(details(page)).toContainText('立面生成流程');
  await card(page, '立面生成流程').locator('header').dblclick();
  await expect(selectedCard(page)).toContainText('生成体量');
  await toAreaRoot(page);
  await expect(details(page)).toContainText('立面生成流程');
  await page.reload();
  await cardMenu(page, card(page, '立面生成流程'), '进入流程');
  await expect(source).toBeVisible();
  await expect.poll(() => source.evaluate(element => (element as HTMLElement).style.transform)).toBe(moved);
  const persisted = await (await page.request.get(`/api/v1/design-workflows/${workflowId}`)).json();
  expect(persisted.draft.revision).toBe(1); // Layout edits cannot revise the execution graph.
  await source.locator('header').click();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await canvasMenu(page, '复制草稿链接');
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(new URL(link).searchParams.has('canvasResource')).toBe(true);
  await page.goto(link);
  await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText('立面生成流程');
  await expect(selectedCard(page)).toContainText('生成体量');
  const analysisLink = new URL(link);
  const destination = JSON.parse(analysisLink.searchParams.get('canvasResource')!); destination.instancePath = ['analysis'];
  analysisLink.searchParams.set('canvasResource', JSON.stringify(destination));
  await page.evaluate(url => { history.pushState(null, '', url); window.dispatchEvent(new PopStateEvent('popstate')); window.dispatchEvent(new HashChangeEvent('hashchange')); }, analysisLink.href);
  await expect(selectedCard(page)).toContainText('分析体量');
  await page.goBack(); await expect(selectedCard(page)).toContainText('生成体量');
  await page.goForward(); await expect(selectedCard(page)).toContainText('分析体量');
  await toAreaRoot(page);
  const search = await findDrawer(page);
  await search.getByRole('searchbox', { name: '搜索当前层级', exact: true }).fill('生成体量');
  await expect(search.getByRole('list', { name: '画布搜索结果', exact: true }).getByRole('button')).toHaveCount(0);
  await search.getByRole('button', { name: '搜索项目流程', exact: true }).click();
  const projectMatches = search.getByRole('list', { name: '项目流程搜索结果', exact: true });
  await expect(projectMatches).toContainText('立面生成流程');
  await projectMatches.getByRole('button', { name: '生成体量', exact: true }).click();
  await expect(selectedCard(page)).toContainText('生成体量');
  await expect(page.locator('.react-flow__node[data-id="source"]')).toBeInViewport();
  let releaseOld!: () => void, observedOld!: () => void;
  const held = new Promise<void>(resolve => { releaseOld = resolve; });
  const observed = new Promise<void>(resolve => { observedOld = resolve; });
  await page.route('**/api/v1/design-resource-links/resolve', async route => {
    const body = route.request().postDataJSON();
    if (body.instancePath?.[0] !== 'missing-node') { await route.continue(); return; }
    const response = await route.fetch(); expect(response.status()).toBe(404);
    observedOld(); await held; await route.fulfill({ response });
  });
  const badLink = new URL(link), badDestination = JSON.parse(badLink.searchParams.get('canvasResource')!);
  badDestination.instancePath = ['missing-node']; badLink.searchParams.set('canvasResource', JSON.stringify(badDestination));
  await page.evaluate(url => { history.pushState(null, '', url); window.dispatchEvent(new PopStateEvent('popstate')); }, badLink.href);
  await observed;
  await page.evaluate(url => { history.pushState(null, '', url); window.dispatchEvent(new PopStateEvent('popstate')); }, analysisLink.href);
  await expect(selectedCard(page)).toContainText('分析体量');
  const oldResponse = page.waitForResponse(response => response.url().endsWith('/design-resource-links/resolve') && response.status() === 404);
  releaseOld(); await (await oldResponse).finished();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.locator('.design-error')).toHaveCount(0);
  await expect(selectedCard(page)).toContainText('分析体量');
  await expect(page.locator('.design-task-row')).toHaveCount(0);
});

test('visual task submission is saved to the originating area and exposes real status', async ({ page }) => {
  await workspace(page, 'Visual admission');
  const response = await submitAction(page, '[E2E:no-file] 说明这个方案的设计原则'); expect(response.status()).toBe(200);
  const value = await response.json(); expect(value.area.runRefs).toContain(value.receipt.runId);
  expect(value.area.placements.filter((placement: { resourceRef: { kind: string; resourceId: string } }) => placement.resourceRef.kind === 'task' && placement.resourceRef.resourceId === value.receipt.runId)).toHaveLength(1);
  await expect(page.locator('.design-resource-card').filter({ hasText: '说明这个方案的设计原则' })).toBeVisible();
  const tasks = await openTaskDrawer(page);
  await expect(tasks.locator('.design-task-row')).toContainText('说明这个方案的设计原则');
  await expect(tasks.locator('[data-task-group="ended"]')).toContainText('说明这个方案的设计原则', { timeout: 15000 });
  await expect(page.locator('.conversation-panel')).toBeHidden();
});

test('task panel follows authoritative Durable status instead of completion prose and ordinary chat stays outside the area', async ({ page }) => {
  await workspace(page, 'Authoritative task panel');
  const accepted = await (await submitAction(page, '[E2E:progress-claim] 核验此方案')).json(), runId = accepted.receipt.runId;
  const tasks = await openTaskDrawer(page);
  const attention = tasks.locator('[data-task-group="waiting"]');
  await expect(attention).toContainText('核验此方案', { timeout: 15000 });
  await expect(attention).toContainText('等待你');
  await expect(tasks.locator('.design-task-counts > summary')).toContainText('等待你 1');
  await expect(tasks.locator('[data-task-group="ended"]')).toHaveCount(0);
  await expect(page.locator('.design-task-panel')).not.toContainText('文字声称：全部完成');
  const run = await (await page.request.get(`/api/v1/runs/${runId}`)).json();
  expect(run.phase).toBe('waiting_input'); expect(run.outcome).toBeNull(); expect(run.taskPlan).toBeUndefined();
  const decision = tasks.locator('.design-task-actions');
  await expect(decision).toContainText('补充任务信息');
  await decision.getByRole('group', { name: '确认是否继续核验' }).getByRole('button', { name: '继续核验', exact: true }).click();
  await expect(page.locator('[data-task-group="ended"]')).toContainText('核验此方案', { timeout: 15000 });
  await expect(page.locator('[data-task-group="ended"]')).toContainText('已结束');
  await expect(attention).toHaveCount(0);
  await expect(tasks.locator('.design-task-counts > summary')).toContainText('等待你 0');
  const projectId = await currentProjectId(page), project = await (await page.request.get(`/api/v1/projects/${projectId}`)).json();
  const conversation = await authenticatedMutation(page, `/api/v1/projects/${projectId}/conversations`, 'POST', { title: '普通问答' }); expect(conversation.status()).toBe(201);
  const ordinary = await authenticatedMutation(page, `/api/v1/conversations/${(await conversation.json()).conversationId}/runs`, 'POST', { clientRequestId: randomUUID(), intent: '[E2E:no-file] 普通问答', boardId: project.defaultBoardId, expectedBoardRevision: (await (await page.request.get(`/api/v1/boards/${project.defaultBoardId}`)).json()).revision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  expect(ordinary.status()).toBe(202); const ordinaryRun = await ordinary.json();
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${ordinaryRun.runId}`)).json()).phase).toBe('terminal');
  await page.waitForTimeout(4200);
  await expect(page.locator('.design-task-row')).toHaveCount(1);
  await expect(page.locator('.design-task-panel')).not.toContainText('普通问答');
  await expect(page.locator('.conversation-panel')).toBeHidden();
});

test('task details expose visual results, complete written delivery, raw conversation and execution evidence without opening history', async ({ page }) => {
  await workspace(page, 'Task disclosure');
  const accepted = await (await submitAction(page, '[E2E:report] 输出完整设计说明与成果')).json(), runId = accepted.receipt.runId;
  const tasks = await openTaskDrawer(page);
  await expect(tasks.locator('[data-task-group="ended"]')).toContainText('输出完整设计说明与成果', { timeout: 15000 });
  await expect(page.locator('.conversation-panel')).toBeHidden();
  await tasks.getByText('成果与说明', { exact: true }).click();
  const details = tasks.locator('.design-task-details');
  await expect(details.getByRole('button', { name: /test-pi-revision-a\.png · v1/ })).toBeVisible();
  await expect(details.locator('.design-written-delivery')).toContainText('设计说明开始');
  await expect(details.locator('.design-written-delivery')).toContainText('设计说明结束');
  await details.getByText(/^原始对话 ·/).click();
  await expect(details.locator('.design-raw-conversation')).toContainText('[E2E:report] 输出完整设计说明与成果');
  await expect(details.locator('.design-raw-conversation')).toContainText('设计说明结束');
  await details.getByText(/^执行详情 ·/).click();
  await expect(details.locator('.design-diagnostics')).toContainText('模型回合');
  const body = details.locator('.design-task-details-body');
  await body.evaluate(element => { element.scrollTop = 120; });
  const before = await body.evaluate(element => element.scrollTop); expect(before).toBeGreaterThan(0);
  await page.waitForTimeout(4200);
  await expect(details).toHaveAttribute('open', '');
  expect(await body.evaluate(element => element.scrollTop)).toBe(before);
  // The raw record is read on the task card; there is no separate conversation panel to open.
  await expect(page.locator('.conversation-panel')).toHaveCount(0);
  await expect(details.getByRole('button', { name: '在原始记录中打开', exact: true })).toHaveCount(0);
  await details.getByRole('button', { name: /test-pi-revision-a\.png · v1/ }).click();
  await expect(page.getByRole('dialog')).toContainText('test-pi-revision-a.png');
  await page.keyboard.press('Escape');
  const run = await (await page.request.get(`/api/v1/runs/${runId}`)).json();
  expect(run.deliverableRefs).toHaveLength(1);
});

test('a turn places its result in a row and opens the complete text delivery', async ({ page }) => {
  await workspace(page, 'Task outputs');
  await submitAction(page, '[E2E:report] 输出任务产出卡片');
  const taskCard = page.locator('.design-resource-card.kind-task').filter({ hasText: '输出任务产出卡片' });
  const chip = taskCard.locator('.task-output-chip');
  await expect(chip).toHaveText('1 项产出', { timeout: 15000 });
  await canvasMenu(page, '显示全部卡片');
  const result = card(page, 'test-pi-revision-a.png'), output = page.locator('.react-flow__edge.design-edge-output');
  await expect(result).toHaveCount(1); await expect(output).toHaveCount(1);
  // The output link is drawn from run state: it is neither an intent link nor a stored relation.
  expect(await page.locator('.react-flow__edge-intent').count()).toBe(0);
  const area = await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json() as CanvasTaskArea;
  expect(area.placements.filter(placement => placement.resourceRef.kind === 'artifact')).toHaveLength(1);
  // A removed result stays reachable from the tray and returns to the same row.
  await removeCard(page, result); await expect(result).toHaveCount(0); await expect(output).toHaveCount(0);
  await expect(chip).toHaveClass(/is-unplaced/);
  await chip.click();
  await expect(result).toHaveCount(1); await expect(output).toHaveCount(1);
  await expect(chip).not.toHaveClass(/is-unplaced/);
  // Compare stored positions: the chip also pans to the result, so on-screen boxes move while it animates.
  const areaId = await page.getByLabel('当前任务区').inputValue();
  await expect.poll(async () => {
    const placements = ((await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()) as CanvasTaskArea).placements;
    const task = placements.find(placement => placement.resourceRef.kind === 'task'), placed = placements.find(placement => placement.resourceRef.kind === 'artifact');
    return !!task && !!placed && placed.position.y === task.position.y && placed.position.x >= task.position.x + task.width + 30;
  }).toBe(true);
  // The written delivery is a text result card (first line in its header); its "expand" opens the complete text (D16 3.2).
  await expect(taskCard).not.toContainText('结论：');
  const textCard = page.locator('.row-output-slot.is-text');
  await expect(textCard).toHaveCount(1); await expect(textCard.locator('.card-title')).toContainText('设计说明开始');
  await textCard.locator('.row-text-expand').click();
  const expanded = page.getByRole('dialog', { name: '文字成果', exact: true });
  await expect(expanded.locator('.row-full-text')).toContainText('设计说明开始');
  await expect(expanded.locator('.row-full-text')).toContainText('设计说明结束');
  await expect(page.locator('.conversation-panel')).toBeHidden();
  await page.keyboard.press('Escape'); await expect(expanded).toHaveCount(0);
  // Both the file and derived text card return to the exact producing turn, opening its mounted log.
  const source = result.locator('.result-source-chip');
  await expect(source).toHaveText(/^第 1 轮 · \d{2}:\d{2}$/);
  await expect(source).toHaveAttribute('title', /输出任务产出卡片/);
  await expect(textCard.locator('.result-source-chip')).toHaveText(/^第 1 轮/);
  await submitAction(page, '[E2E:report] 第二轮来源检查');
  // The first turn may fold into an attention strip once the second finishes; open it to reach its result.
  await settledTurns(page, 2, page.locator('.design-resource-card.kind-task'));
  await canvasMenu(page, '显示全部卡片');
  // Both turns now show a result of the same name; the first turn's chip is the one under test.
  await source.filter({ hasText: /^第 1 轮/ }).click();
  await expect(taskCard).toHaveClass(/is-selected/);
  await expect(page.locator('.aimo-dock-address')).toContainText('输出任务产出卡片');
  await expect(taskCard.locator('.task-card-log')).toHaveAttribute('open', '');
  await expect(taskCard.locator('.task-card-log-content')).toBeVisible();
  await taskCard.locator('.task-card-log > summary').click();
  await expect(taskCard.locator('.task-card-log')).not.toHaveAttribute('open', '');
  await canvasMenu(page, '显示全部卡片');
  await textCard.locator('.result-source-chip').filter({ hasText: /^第 1 轮/ }).click();
  await expect(taskCard.locator('.task-card-log')).toHaveAttribute('open', '');
});

test('an intent link carries a sketch drawn over the source card and keeps it through confirmation', async ({ page }) => {
  await openScenarioProject(page, 'Intent link sketch');
  await uploadThroughBrowser(page, '场地照片.png', 'image/png', scenarioPng('reference'));
  await uploadThroughBrowser(page, '体块模型.png', 'image/png', scenarioPng('reference'));
  let sketchOriginalBytes = 0; const observations: Promise<void>[] = [];
  page.on('request', request => { if (request.method() === 'PUT' && /\/uploads\/[^/]+\/content/.test(request.url())) observations.push(request.allHeaders().then(headers => { sketchOriginalBytes += Number(headers['content-length'] ?? 0); })); });
  const source = page.locator('.react-flow__node').filter({ hasText: '场地照片.png' }), target = page.locator('.react-flow__node').filter({ hasText: '体块模型.png' });
  await source.hover();
  const from = await source.locator('.intent-handle.react-flow__handle-right').boundingBox(), to = await target.locator('.intent-handle.react-flow__handle-left').boundingBox();
  await page.mouse.move(from!.x + 6, from!.y + 6); await page.mouse.down(); await page.mouse.move(to!.x + 6, to!.y + 6, { steps: 10 }); await page.mouse.up();
  const editor = page.getByRole('dialog', { name: /^(确认连线|新连线)：/ }); await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: '约束', exact: true }).click();
  await editor.getByRole('button', { name: '画草图说明', exact: true }).click();
  const pad = page.getByRole('dialog', { name: /^草图说明：/ }); await expect(pad).toBeVisible();
  const surface = await pad.locator('canvas').boundingBox();
  await page.mouse.move(surface!.x + surface!.width * .3, surface!.y + surface!.height * .3); await page.mouse.down();
  await page.mouse.move(surface!.x + surface!.width * .6, surface!.y + surface!.height * .5, { steps: 8 }); await page.mouse.up();
  await pad.getByRole('button', { name: '保存草图', exact: true }).click();
  await expect(pad).toHaveCount(0);
  const reopened = page.getByRole('dialog', { name: /^(确认连线|新连线)：/ });
  await expect(reopened.getByRole('img', { name: '连线草图说明' })).toBeVisible();
  await reopened.getByRole('button', { name: '确认连线', exact: true }).click();
  await expect(page.getByRole('button', { name: '连线用途：约束 · 本机草图，编辑', exact: true })).toBeVisible();
  await Promise.all(observations); expect(sketchOriginalBytes).toBe(0);
  const areaId = await page.getByLabel('当前任务区').inputValue(), { projectId } = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  const graph = await (await page.request.get(`/api/v1/projects/${projectId}/design-resources`)).json();
  const link = graph.relations.find((relation: { purpose?: string }) => relation.purpose === 'constraint');
  expect(link.provenance).toBe('user'); expect(link.sketchAnnotationRef).toBeUndefined();
  await canvasMenu(page, '从资料库添加…');
  await page.getByRole('complementary', { name: '项目资料库' }).getByRole('region', { name: '本机资料' }).locator('.design-library-resource').filter({ hasText: '连线草图-' }).getByRole('button', { name: '同步到云端', exact: true }).click();
  await expect.poll(async () => (await (await page.request.get(`/api/v1/projects/${projectId}/design-resources`)).json()).relations.find((value: { relationId: string }) => value.relationId === link.relationId)?.sketchAnnotationRef?.artifactId).toBeTruthy();
  await Promise.all(observations); expect(sketchOriginalBytes).toBeGreaterThan(0);
});

test('dropped and pasted files show a local card at once that the uploaded card replaces in place', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('aimo.localDraftAttachments', '0'));
  await openScenarioProject(page, 'Drop and paste upload');
  const areaId = await page.getByLabel('当前任务区').inputValue();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/uploads/*/complete', async route => { const response = await route.fetch(); await held; await route.fulfill({ response }); });
  const png = [...scenarioPng('reference')];
  const surface = page.getByRole('region', { name: '分层设计画布' }), box = (await surface.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await surface.evaluate((element, { png, at }) => {
    const data = new DataTransfer(); data.items.add(new File([new Uint8Array(png)], '拖入参考.png', { type: 'image/png' }));
    element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data, clientX: at.x, clientY: at.y }));
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data, clientX: at.x, clientY: at.y }));
  }, { png, at });
  const local = page.locator('.design-upload-card').filter({ hasText: '拖入参考.png' });
  await expect(local.locator('img')).toHaveAttribute('src', /^blob:/);
  // The local card is never saved to the task area.
  expect((await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea).placements).toHaveLength(0);
  const localBox = (await local.boundingBox())!;
  release();
  await expect(card(page, '拖入参考.png')).toBeVisible();
  await expect(local).toHaveCount(0);
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const placed = (await card(page, '拖入参考.png').boundingBox())!;
  expect(Math.abs(placed.x - localBox.x)).toBeLessThan(2); expect(Math.abs(placed.y - localBox.y)).toBeLessThan(2);
  await page.unroute('**/api/v1/uploads/*/complete');
  // A paste outside any text field lands next to the selected card.
  await card(page, '拖入参考.png').locator('header').click();
  await expect(card(page, '拖入参考.png')).toHaveClass(/is-selected/);
  await page.evaluate(png => {
    const data = new DataTransfer(); data.items.add(new File([new Uint8Array(png)], 'image.png', { type: 'image/png' }));
    document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, png);
  await expect(card(page, '粘贴图片-')).toBeVisible();
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const saved = (await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea).placements;
  expect(saved).toHaveLength(2); expect(saved[1]!.position.x).toBeGreaterThan(saved[0]!.position.x);
});

/** An observed metric anchor resting on `basis`; uploaded through the library like any file (aimo-canvas-attention-decay 6.5). */
const entranceAnchor = (basis: { artifactId: string; version: number }, parentAnchorRef: { artifactId: string; version: number } | null = null) => JSON.stringify({
  schemaVersion: 'aimo/anchor-entity/v1', anchorId: 'entrance-width', title: '入口净宽 ≥ 2.4 m', kind: 'metric',
  target: { type: 'artifact.scalar', artifactRef: basis, jsonPointer: '/entrance/width', valueType: 'number', unit: 'm' },
  constraint: { operator: 'gte', value: 2.4, unit: 'm', sourceRefs: [{ kind: 'artifact', artifactRef: basis }] },
  state: { status: 'observed', value: 2.6, unit: 'm', observedAt: '2026-10-14T08:00:00Z', sourceRunId: 'manual-observation', sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: [{ kind: 'artifact', artifactRef: basis }], error: null },
  projection: null, assetRefs: [], shared: [], parentAnchorRef, authors: [{ kind: 'human', principalId: 'designer', at: '2026-10-14T08:00:00Z' }],
});
async function uploadAnchor(page: Page, name: string, content: string) {
  const library = page.getByRole('complementary', { name: '项目资料库' });
  if (!await library.isVisible()) await canvasMenu(page, '从资料库添加…');
  const upload = library.getByRole('button', { name: /^(添加资料|上传资料)$/ });
  await expect(upload).toBeEnabled();
  const complete = page.waitForResponse(response => response.request().method() === 'POST' && /\/api\/v1\/uploads\/[^/]+\/complete$/.test(response.url()));
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()]);
  await chooser.setFiles({ name, mimeType: 'application/vnd.aimo.anchor+json', buffer: Buffer.from(content) });
  const sync = library.locator('.design-library-resource').filter({ hasText: name }).getByRole('button', { name: '同步到云端', exact: true });
  if (await sync.isVisible().catch(() => false)) await sync.click();
  const response = await complete; expect(response.status()).toBe(200);
  await library.getByRole('button', { name: '关闭资料库', exact: true }).click();
  return ((await response.json()) as { artifact: { artifactId: string; version: number } }).artifact;
}

test('a descendant result makes an old anchor need review, and a new observation clears it', async ({ page }) => {
  await workspace(page, 'Stale anchor', true);
  const image = card(page, '场地参考.png');
  const basis = (await (await page.request.get(`/api/v1/projects/${await currentProjectId(page)}/artifacts`)).json()).artifacts.find((value: { name: string }) => value.name === '场地参考.png');
  const first = await uploadAnchor(page, 'entrance.anchor.json', entranceAnchor({ artifactId: basis.artifactId, version: basis.version }));
  const anchorCard = page.locator('.design-anchor-card[data-anchor-id="entrance-width"]');
  await expect(anchorCard).toHaveCount(1); await expect(anchorCard).not.toHaveClass(/is-stale/);
  // The turn freezes the image; the scripted device derives its result from the frozen inputs (parentRefs).
  await useAsInput(page, image);
  await submitAction(page, '[E2E:report] 加宽入口');
  await settledTurns(page, 1, page.locator('.design-resource-card.kind-task'));
  const result = (await (await page.request.get(`/api/v1/projects/${await currentProjectId(page)}/artifacts`)).json()).artifacts.find((value: { name: string; parentRefs: unknown[] }) => value.name === 'test-pi-revision-a.png');
  expect(result.parentRefs).toContainEqual({ artifactId: basis.artifactId, version: basis.version });
  await expect(anchorCard).toHaveClass(/is-stale/);
  await expect(anchorCard.locator('.design-anchor-card-stale')).toHaveText('待复核');
  const reason = anchorCard.locator('.design-anchor-card-reason');
  await expect(reason).toHaveText('依据已变 · 第 1 轮〈[E2E:report] 加宽入口〉');
  const taskCard = page.locator('.design-resource-card.kind-task').filter({ hasText: '加宽入口' });
  await reason.click();
  await expect(taskCard).toHaveClass(/is-selected/);
  await expect(taskCard.locator('.task-card-log')).toHaveAttribute('open', '');
  // A new observed version resting on the new result clears the derived state; nothing was rerun.
  await uploadAnchor(page, 'entrance-2.anchor.json', entranceAnchor({ artifactId: result.artifactId, version: result.version }, { artifactId: first.artifactId, version: first.version }));
  await expect(page.locator('.design-anchor-card.is-stale')).toHaveCount(0);
  await expect(anchorCard.first()).toBeVisible();
});
