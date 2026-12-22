// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import type { ArtifactRef } from '@aimo/contracts';
import { authenticatedMutation, currentProjectId, uploadThroughBrowser } from './workflow-helpers.js';
import { boxGlb } from './parameter-fixture.js';
import { workspace } from './canvas-helpers.js';

/*
 * Design-workflow 5.3 on the canvas: a plan representation saved for one exact model version is listed where that
 * model is shown, with its source version, view, level, units and "visual reference only"; an annotation is stored
 * on that exact representation version and view and, after a reload, restored by the service to the same world point.
 * The representation itself is saved through the canonical route as a producer would; everything here is real service state.
 */
const plane = { system: 'view_2d', unit: 'm', dimension: 2, name: 'plan' };
const world = { system: 'world_3d', unit: 'mm', dimension: 3 };
const plan = (source: ArtifactRef) => {
  const transform = { fromFrame: plane, toFrame: world, matrix: [1, 0, 0, 100, 0, 1, 0, 200, 0, 0, 1, 7500, 0, 0, 0, 1], unitScale: 1000 };
  const view = { viewId: 'level-2', viewVersion: 1, viewName: '二层平面', viewType: 'plan', sourceModelRef: source, camera: { position: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 }, level: { levelName: 'L2', elevation: 7200, elevationUnit: 'mm', sourceModelRef: source }, transformToWorld: transform };
  return { representationId: 'plan-l2', kind: 'plan', sourceRef: { sourceModelRef: source }, coordinateFrame: plane, viewBinding: view, coordinateTransform: transform, elementMapping: { meaning: 'visual_reference', hasObjectMapping: false } };
};

test('a model card lists its saved plan representation and stores an annotation on that exact version that survives a reload', async ({ page }) => {
  await workspace(page, 'Model representations');
  const model = await uploadThroughBrowser(page, '楼层模型.glb', 'model/gltf-binary', boxGlb());
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const projectId = await currentProjectId(page);
  const saved = await authenticatedMutation(page, `/api/v1/projects/${projectId}/design-representations`, 'POST', { clientRequestId: 'plan-save', representation: plan({ artifactId: model.artifactId, version: model.version }) });
  expect(saved.ok(), await saved.text()).toBeTruthy();

  await page.reload();
  const card = page.locator('.design-resource-card').filter({ hasText: '楼层模型.glb' });
  await card.locator('header').click();
  const view = page.getByLabel('模型视角', { exact: true });
  const panel = view.getByRole('region', { name: '平面与剖面表示' });
  const item = panel.getByRole('list', { name: '已保存的表示' }).getByRole('listitem', { name: '平面 · 二层平面' });
  await expect(item).toContainText('平面 · 二层平面 · v1');
  await expect(item).toContainText(`来源 楼层模型.glb v${model.version}`);
  await expect(item).toContainText('视图 二层平面 · level-2@1');
  await expect(item).toContainText('标高 L2 · 7200 mm');
  await expect(item).toContainText('坐标 view_2d (m) → world_3d (mm) · 单位换算 ×1000');
  await expect(item).toContainText('仅视觉参考：没有已验证的构件映射，批注不会修改原构件');
  // Restoring a view needs the model viewer; once it is open the stored camera is applied to it.
  await expect(item.getByRole('button', { name: '转到此视图', exact: true })).toBeDisabled();
  await view.getByRole('button', { name: '展开模型视图', exact: true }).click();
  await expect(view.locator('.model-viewer')).toHaveAttribute('data-state', 'ready');
  await expect(item.getByRole('button', { name: '转到此视图', exact: true })).toBeEnabled();
  await item.getByRole('button', { name: '转到此视图', exact: true }).click();

  // An annotation at plane (1, 2) m on this exact version: stored once, even on a double click.
  await item.getByRole('button', { name: '批注', exact: true }).click();
  await expect(item).toContainText('此表示版本还没有批注。');
  let saves = 0;
  page.on('request', request => { if (request.method() === 'POST' && /\/design-representations\/plan-l2\/versions\/1\/annotations$/.test(new URL(request.url()).pathname)) saves++; });
  await item.getByLabel('批注 X').fill('1');
  await item.getByLabel('批注 Y').fill('2');
  await item.getByLabel('批注内容').fill('开窗位置');
  await item.getByRole('button', { name: '保存批注', exact: true }).dblclick();
  await expect(item.locator('.design-representation-annotations').getByRole('status')).toHaveText('批注已保存在此表示 v1 的视图 level-2@1 上：世界坐标 (1100, 2200, 7500) mm。');
  const annotations = item.getByRole('list', { name: '表示 plan-l2 v1 的批注' });
  await expect(annotations.getByRole('listitem')).toHaveCount(1);
  expect(saves, 'one annotation request').toBe(1);
  const stored = await (await page.request.get(`/api/v1/projects/${projectId}/design-representations/plan-l2/versions/1/annotations`)).json();
  expect(stored.annotations).toHaveLength(1);
  expect(stored.annotations[0].annotation).toMatchObject({ targetViewId: 'level-2', targetViewVersion: 1, sourceModelRef: { artifactId: model.artifactId, version: model.version }, positionFrame: plane, position2D: [1, 2], note: '开窗位置' });

  // After a reload the service restores the annotation from the stored representation version.
  await page.reload();
  await card.locator('header').click();
  await item.getByRole('button', { name: '批注', exact: true }).click();
  await expect(annotations.getByRole('listitem', { name: '开窗位置' })).toContainText('视图 level-2@1 · 平面 (1, 2) m');
  await expect(annotations.getByRole('listitem', { name: '开窗位置' })).toContainText('世界坐标 (1100, 2200, 7500) mm');
});

test('a transformed model representation box opens a world region constraint form and publishes it', async ({ page }) => {
  await workspace(page, 'Model region constraint');
  const model = await uploadThroughBrowser(page, '区域模型.glb', 'model/gltf-binary', boxGlb());
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const projectId = await currentProjectId(page);
  const saved = await authenticatedMutation(page, `/api/v1/projects/${projectId}/design-representations`, 'POST', { clientRequestId: 'region-plan-save', representation: plan({ artifactId: model.artifactId, version: model.version }) });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  await page.reload();
  const card = page.locator('.design-resource-card').filter({ hasText: '区域模型.glb' });
  await card.locator('header').click();
  const item = page.getByLabel('模型视角', { exact: true }).getByRole('listitem', { name: '平面 · 二层平面', exact: true });
  await item.getByRole('button', { name: '框选区域设为约束', exact: true }).click();
  const preview = item.locator('.card-model-preview');
  await expect(preview.locator('.model-viewer')).toHaveAttribute('data-state', 'ready');
  await preview.getByRole('button', { name: '框选区域设为约束', exact: true }).click();
  const overlay = preview.getByLabel('约束区域框选', { exact: true });
  await expect(overlay).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(overlay).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: '设为约束' })).toHaveCount(0);
  await preview.getByRole('button', { name: '框选区域设为约束', exact: true }).click();
  const box = (await overlay.boundingBox())!;
  // Reverse drag exercises rectangle normalization and live feedback.
  await page.mouse.move(box.x + box.width * .7, box.y + box.height * .7);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .3, box.y + box.height * .3, { steps: 5 });
  await expect(overlay.locator('div')).toHaveCount(1);
  await page.mouse.up();
  const dialog = page.getByRole('dialog', { name: '设为约束' });
  await expect(dialog.getByRole('combobox', { name: '目标' })).toContainText('世界区域');
  await expect(dialog.getByRole('combobox', { name: '目标' })).toContainText('mm');
  await expect(dialog.getByRole('combobox', { name: '条件' })).toHaveValue('');
  await dialog.getByRole('textbox', { name: '名称' }).fill('入口范围');
  const publication = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/v1/projects/${projectId}/anchors`);
  await dialog.getByRole('button', { name: '设为约束', exact: true }).click();
  const response = await publication;
  expect(response.ok(), await response.text()).toBeTruthy();
  const content = JSON.parse(response.request().postDataJSON().content);
  expect(content).toMatchObject({ kind: 'region', title: '入口范围', target: { type: 'world.aabb', unit: 'mm', match: 'intersects' }, constraint: null, parentAnchorRef: null, state: { status: 'unverified' } });
  // The matrix adds (100, 200, 7500) after scaling metres to millimetres.
  expect(content.target.min[0]).toBeGreaterThanOrEqual(-900.00001);
  expect(content.target.max[0]).toBeLessThanOrEqual(1100.00001);
  expect(content.target.min[1]).toBeCloseTo(200, 5);
  expect(content.target.min[2]).toBeCloseTo(6500, 5);
  expect(content.target.max[2]).toBeCloseTo(8500, 5);
  await expect(dialog).toHaveCount(0);
});
