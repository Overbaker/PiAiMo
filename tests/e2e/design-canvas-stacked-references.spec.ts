// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { Page, Locator } from '@playwright/test';
import type { CanvasTaskArea, CanvasVisualAction, DesignResourceGraph } from '@aimo/contracts';
import { authenticatedMutation, currentProjectId, openScenarioProject, selectCard, submitIntent, uploadThroughBrowser } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';
import { dockReferenceNames, openDockReferences, connectRelatedDocumentDevice } from './canvas-helpers.js';

const areaOf = async (page: Page): Promise<CanvasTaskArea> => (await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json()) as CanvasTaskArea;
const saved = (page: Page) => expect(page.locator('.design-save-state')).toHaveText('已保存');
const chips = async (page: Page) => (await openDockReferences(page)).getByRole('listitem');
const multi = (page: Page) => page.getByRole('toolbar', { name: '多选操作' });
const clearInputs = async (page: Page) => {
  while (await page.locator('.aimo-dock-ref-count').isVisible()) { await (await chips(page)).first().getByRole('button').click(); await saved(page); }
};
const createGroup = async (page: Page, a: Locator, b: Locator, title: string) => {
  await selectCard(a); await b.locator('header').click({ modifiers: ['Shift'] });
  await multi(page).getByRole('button', { name: '建组…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '建组', exact: true });
  await dialog.getByLabel('分组名称').fill(title); await dialog.getByRole('button', { name: '确认', exact: true }).click();
  const group = page.getByRole('region', { name: `分组 ${title}`, exact: true });
  await expect(group).toHaveClass(/is-stacked/); await expect(group).toContainText('2 张'); await saved(page);
  return group;
};

test('Rhino and Grasshopper host document placements expose grouping in both multi-select and context menus', async ({ page }) => {
  await openScenarioProject(page, '宿主文档建组');
  const connection = await connectRelatedDocumentDevice(page);
  try {
    const area = await areaOf(page), board = await (await page.request.get(`/api/v1/boards/${area.boardId}`)).json();
    const { areaId: _area, projectId: _project, boardId: _board, revision, boardRevision: _revision, createdAt: _created, updatedAt: _updated, ...fields } = area;
    const documents = [{ placementId: 'rhino-card', target: connection.rhino, label: 'Massing.3dm' }, { placementId: 'gh-card', target: connection.grasshopper, label: 'Facade.gh' }];
    const placements = documents.map((document, index) => ({ placementId: document.placementId, resourceRef: { kind: 'document', resourceId: document.placementId, target: document.target, label: document.label }, position: { x: index * 380, y: 0 }, width: 340, height: 220, collapsed: false, locked: false }));
    const response = await authenticatedMutation(page, `/api/v1/task-areas/${area.areaId}`, 'PATCH', { ...fields, placements, viewport: { x: 400, y: 110, zoom: .8 }, expectedRevision: revision, expectedBoardRevision: board.revision });
    expect(response.status()).toBe(200); await page.reload();
    const rhino = page.locator('.design-resource-card').filter({ hasText: 'Massing.3dm' }), gh = page.locator('.design-resource-card').filter({ hasText: 'Facade.gh' });
    await expect(rhino).toBeVisible(); await expect(gh).toBeVisible();
    await selectCard(rhino); await gh.locator('header').click({ modifiers: ['Shift'] });
    await expect(multi(page).getByRole('button', { name: '建组…', exact: true })).toBeEnabled();
    await rhino.locator('header').click({ button: 'right' });
    const menuGroup = page.getByRole('menu', { name: '卡片操作' }).getByRole('menuitem', { name: '建组…', exact: true });
    await expect(menuGroup).toBeEnabled(); await menuGroup.click();
    const dialog = page.getByRole('dialog', { name: '建组', exact: true });
    await dialog.getByLabel('分组名称').fill('宿主文档组'); await dialog.getByRole('button', { name: '确认', exact: true }).click();
    const group = page.getByRole('region', { name: '分组 宿主文档组', exact: true });
    await expect(group).toHaveClass(/is-stacked/); await expect(group).toContainText('2 张'); await saved(page);
    const grouped = await areaOf(page), box = grouped.placements.find(value => value.resourceRef.kind === 'group')!;
    expect(grouped.placements.filter(value => value.parentPlacementId === box.placementId).map(value => value.resourceRef)).toEqual(placements.map(value => value.resourceRef));
    await group.getByRole('button', { name: '展开分组 宿主文档组', exact: true }).click();
    await expect(rhino).toBeVisible(); await expect(gh).toBeVisible(); await saved(page);
    await page.reload(); await expect(group).toBeVisible(); await expect(rhino).toBeVisible(); await expect(gh).toBeVisible();
    expect(connection.executionSubmissions()).toBe(0);
  } finally { connection.socket.terminate(); }
});

test('stacked groups preserve member layout and multi/group references keep ordered, deduplicated RunIntent inputs', async ({ page }) => {
  test.setTimeout(120_000);
  await openScenarioProject(page, '堆叠与多卡引用');
  const names = ['甲方案.png', '乙方案.png', '丙方案.png', '丁方案.png', '场地.png'];
  for (const [index, name] of names.entries()) await uploadThroughBrowser(page, name, 'image/png', Buffer.concat([scenarioPng('reference'), Buffer.from(`fixture-${index}`)]));
  await saved(page);
  let area = await areaOf(page);
  const board = await (await page.request.get(`/api/v1/boards/${area.boardId}`)).json();
  const { areaId: _area, projectId: _project, boardId: _board, revision, boardRevision: _revision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  const points = [{ x: 0, y: 0 }, { x: 380, y: 0 }, { x: 0, y: 330 }, { x: 380, y: 330 }, { x: 760, y: 0 }];
  const patched = await authenticatedMutation(page, `/api/v1/task-areas/${area.areaId}`, 'PATCH', { ...fields, placements: area.placements.map((value, index) => ({ ...value, position: points[index] })), viewport: { x: 400, y: 110, zoom: .75 }, expectedRevision: revision, expectedBoardRevision: board.revision });
  expect(patched.status()).toBe(200); await page.reload();
  const cards = names.map(name => page.locator('.design-resource-card').filter({ hasText: name }));
  await expect(cards[0]!).toBeVisible();

  await selectCard(cards[1]!); await cards[0]!.locator('header').click({ modifiers: ['Shift'] });
  await multi(page).getByRole('button', { name: '设为本次输入', exact: true }).click(); await saved(page);
  const original = await areaOf(page);
  expect(original.draft.references.map(value => value.cardId)).toEqual([original.placements[1]!.placementId, original.placements[0]!.placementId]);
  await expect(await chips(page)).toHaveCount(2);
  await cards[0]!.locator('header').click({ button: 'right' });
  await page.getByRole('menu', { name: '卡片操作' }).getByRole('menuitem', { name: '添加引用', exact: true }).click(); await saved(page);
  await expect(await chips(page)).toHaveCount(2); await clearInputs(page);

  await page.locator('.react-flow__pane').click({ position: { x: 10, y: 10 } });
  await page.keyboard.press('Control+a');
  await expect(multi(page)).toContainText('已选择 5 张卡片');
  await page.keyboard.press('Alt+c'); await expect(await chips(page)).toHaveCount(5); await saved(page); await clearInputs(page);

  const first = await createGroup(page, cards[0]!, cards[1]!, '立面组');
  await expect(first.locator('.design-group-cover')).toContainText('甲方案.png');
  await expect(first.locator('.design-group-layer')).toHaveCount(1);
  await expect(cards[0]!).toHaveCount(0); await expect(cards[1]!).toHaveCount(0);
  const grouped = await areaOf(page), member = grouped.placements.find(value => value.placementId === original.placements[0]!.placementId)!;
  await first.getByRole('button', { name: '展开分组 立面组', exact: true }).click();
  await expect(cards[0]!).toBeVisible(); await selectCard(cards[0]!);
  const header = await cards[0]!.locator('header').boundingBox(); expect(header).not.toBeNull();
  await page.mouse.move(header!.x + 60, header!.y + 12); await page.mouse.down();
  await page.mouse.move(header!.x + 100, header!.y + 36, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => (await areaOf(page)).placements.find(value => value.placementId === member.placementId)!.position).not.toEqual(member.position);
  await saved(page);
  const arranged = (await areaOf(page)).placements.find(value => value.placementId === member.placementId)!.position;
  await first.getByRole('button', { name: '收起分组 立面组', exact: true }).click(); await saved(page);
  await expect(cards[0]!).toHaveCount(0);
  const second = await createGroup(page, cards[2]!, cards[3]!, '屋顶组');

  const projectId = await currentProjectId(page), graphOf = async (): Promise<DesignResourceGraph> => (await (await page.request.get(`/api/v1/projects/${projectId}/design-resources`)).json()) as DesignResourceGraph;
  const suggested: Array<{ sourceResourceId: string; targetResourceId: string }> = [];
  await page.route('**/api/v1/projects/*/design-relations/suggestions', async route => {
    const body = route.request().postDataJSON() as { sourceResourceId: string; targetResourceId: string };
    suggested.push(body);
    const response = await authenticatedMutation(page, `/api/v1/projects/${projectId}/design-relations`, 'POST', { ...body, relationId: randomUUID(), kind: 'references', purpose: 'constraint', provenance: 'decision_gate' });
    expect(response.status()).toBe(200);
    await route.fulfill({ json: { relation: await response.json(), status: 'suggested', suggestion: { gate: 'link_purpose', purpose: 'constraint', fallback: false, confidence: .95, suggestedAt: new Date().toISOString() } } });
  });
  const dragLink = async (source: Locator, target: Locator, note: string) => {
    if (await source.locator('.design-group-title').count()) await source.locator('.design-group-title').hover(); else await source.hover();
    const from = await source.locator('.intent-handle.react-flow__handle-left').boundingBox(), to = await target.locator('.intent-handle.react-flow__handle-right').boundingBox();
    expect(from).not.toBeNull(); expect(to).not.toBeNull();
    await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2); await page.mouse.down();
    await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 10 }); await page.mouse.up();
    const editor = page.getByRole('dialog', { name: /^(确认连线|新连线)：/ });
    await expect(editor).toBeVisible(); await expect(editor).toContainText('建议用途：约束');
    await editor.getByLabel('连线说明').fill(note); await editor.getByRole('button', { name: '确认连线', exact: true }).click();
    await expect(editor).toHaveCount(0);
  };
  await dragLink(cards[4]!, first, '场地与立面组的约束');
  await dragLink(second, first, '屋顶组与立面组的约束');
  const linkedArea = await areaOf(page), firstRef = linkedArea.placements.find(value => value.resourceRef.label === '立面组')!.resourceRef, secondRef = linkedArea.placements.find(value => value.resourceRef.label === '屋顶组')!.resourceRef;
  expect(firstRef.kind).toBe('group'); expect(secondRef.kind).toBe('group');
  expect(suggested[0]!.targetResourceId).toBe(firstRef.resourceId);
  expect(suggested[1]).toEqual({ sourceResourceId: secondRef.resourceId, targetResourceId: firstRef.resourceId });
  const linked = (await graphOf()).relations;
  expect(linked).toHaveLength(2);
  let linkIds = linked.map(value => value.relationId).sort();
  const assertAttached = async () => {
    await expect.poll(async () => (await graphOf()).relations.map(value => value.relationId).sort()).toEqual(linkIds);
    for (const id of linkIds) await expect(page.locator(`.react-flow__edge[data-id="${id}"]`)).toHaveCount(1);
  };
  await first.getByRole('button', { name: '展开分组 立面组', exact: true }).click(); await saved(page); await assertAttached();
  await second.getByRole('button', { name: '展开分组 屋顶组', exact: true }).click(); await saved(page); await assertAttached();
  await expect(first.locator('.intent-handle')).toHaveCount(4);
  await dragLink(first, cards[4]!, '展开的组卡片也可以连接');
  expect(suggested[2]!.sourceResourceId).toBe(firstRef.resourceId);
  expect(suggested[2]!.targetResourceId).toBe(suggested[0]!.sourceResourceId);
  linkIds = (await graphOf()).relations.map(value => value.relationId).sort(); expect(linkIds).toHaveLength(3);
  await first.getByRole('button', { name: '收起分组 立面组', exact: true }).click(); await saved(page); await assertAttached();
  await second.getByRole('button', { name: '收起分组 屋顶组', exact: true }).click(); await saved(page); await assertAttached();
  await page.locator('.react-flow__pane').click({ position: { x: 10, y: 10 } });
  await page.getByRole('button', { name: '连线用途：约束，编辑', exact: true }).nth(1).click({ timeout: 10_000 });
  const linkEditor = page.getByRole('dialog', { name: /^连线：/ });
  await linkEditor.getByLabel('连线说明').fill('修改后的组端点说明'); await linkEditor.getByRole('button', { name: '确认连线', exact: true }).click();
  await expect(linkEditor).toHaveCount(0);
  await expect.poll(async () => (await graphOf()).relations.some(value => value.note === '修改后的组端点说明')).toBe(true);
  // Double-clicking the title bar opens a closed group and closes an open one; renaming is on the menu.
  await first.locator('.design-group-title').dblclick(); await saved(page);
  await expect(first.getByRole('button', { name: '收起分组 立面组', exact: true })).toBeVisible();
  await first.locator('.design-group-title').dblclick(); await saved(page);
  await expect(first.getByRole('button', { name: '展开分组 立面组', exact: true })).toBeVisible(); await assertAttached();
  const renameFrom = async (group: typeof first) => { await group.locator('.design-group-title').click({ button: 'right' }); await page.getByRole('menu', { name: '卡片操作' }).getByRole('menuitem', { name: '重命名分组…', exact: true }).click(); };
  await renameFrom(first);
  const rename = page.getByRole('dialog', { name: '重命名分组', exact: true });
  await rename.getByLabel('分组名称').fill('立面 B'); await rename.getByRole('button', { name: '确认', exact: true }).click(); await saved(page); await assertAttached();
  const renamed = page.getByRole('region', { name: '分组 立面 B', exact: true });
  await expect(renamed).toBeVisible();
  await renameFrom(renamed);
  await rename.getByLabel('分组名称').fill('立面组'); await rename.getByRole('button', { name: '确认', exact: true }).click(); await saved(page);
  const beforeUngroup = (await graphOf()).relations.map(value => ({ relationId: value.relationId, sourceResourceId: value.sourceResourceId, targetResourceId: value.targetResourceId, purpose: value.purpose, note: value.note })).sort((a, b) => a.relationId.localeCompare(b.relationId));
  await first.locator('.design-group-title').click({ button: 'right' });
  await page.getByRole('menu', { name: '卡片操作' }).getByRole('menuitem', { name: '解除分组', exact: true }).click();
  await expect(first).toHaveCount(0); await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(async () => (await graphOf()).relations.length).toBe(0); await saved(page);
  await page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true }).click();
  await expect(first).toHaveClass(/is-stacked/); await saved(page); await assertAttached();
  expect((await graphOf()).relations.map(value => ({ relationId: value.relationId, sourceResourceId: value.sourceResourceId, targetResourceId: value.targetResourceId, purpose: value.purpose, note: value.note })).sort((a, b) => a.relationId.localeCompare(b.relationId))).toEqual(beforeUngroup);

  // Earlier selections now auto-reference cards; start this ordering check with an empty draft.
  await clearInputs(page);
  await selectCard(cards[4]!);
  await second.locator('.design-group-title').click({ modifiers: ['Shift'] });
  await first.locator('.design-group-title').click({ modifiers: ['Shift'] });
  await multi(page).getByRole('button', { name: '设为本次输入', exact: true }).click(); await saved(page);
  await expect(await chips(page)).toHaveCount(3);
  expect(await (await dockReferenceNames(page)).allTextContents()).toEqual(['场地.png', '屋顶组 · 2 张', '立面组 · 2 张']);
  await page.keyboard.press('Alt+c'); await saved(page); await expect(await chips(page)).toHaveCount(3);
  area = await areaOf(page); expect(area.draft.references).toHaveLength(5);
  const ordered = [original.placements[4]!, original.placements[2]!, original.placements[3]!, original.placements[0]!, original.placements[1]!].map(value => ({ artifactId: value.resourceRef.resourceId, version: value.resourceRef.version! }));
  expect(area.draft.references.map(value => value.artifactRef)).toEqual(ordered);
  await page.reload();
  await expect(page.locator('.design-group-box.is-stacked')).toHaveCount(2); await expect(await chips(page)).toHaveCount(3);
  expect((await areaOf(page)).placements.find(value => value.placementId === member.placementId)!.position).toEqual(arranged);

  await page.getByRole('button', { name: '移出引用：屋顶组 · 2 张', exact: true }).click(); await saved(page);
  await expect(await chips(page)).toHaveCount(2);
  expect((await areaOf(page)).draft.references.map(value => value.artifactRef)).toEqual([ordered[0], ordered[3], ordered[4]]);
  await page.getByRole('region', { name: '分组 屋顶组', exact: true }).locator('.design-group-title').click();
  await page.keyboard.press('Alt+c'); await saved(page); await expect(await chips(page)).toHaveCount(3);

  const submitted: CanvasVisualAction[] = [];
  const actionEndpoint = '**/api/v1/task-areas/*/actions';
  await page.route(actionEndpoint, async route => {
    const body = route.request().postDataJSON() as CanvasVisualAction;
    const response = await route.fetch(); await route.fulfill({ response });
    expect(response.status()).toBe(200);
    submitted.push(body);
  });
  await submitIntent(page, '[E2E:canvas] 比较分组与场地');
  await expect.poll(() => submitted.length).toBe(1);
  expect(submitted[0]!.intent.inputArtifactRefs).toEqual([ordered[0], ordered[3], ordered[4], ordered[1], ordered[2]]);
  expect(submitted[0]!.intent.selectionRefs).toHaveLength(5);
  expect(submitted[0]!.intent).not.toHaveProperty('groups');
  expect(submitted[0]!.intent).not.toHaveProperty('referenceGroups');
  await page.unrouteAll({ behavior: 'wait' });
});
