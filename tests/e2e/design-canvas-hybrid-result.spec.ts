// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { openScenarioProject, uploadThroughBrowser } from './workflow-helpers.js';
import { boxGlb } from './parameter-fixture.js';

// Canvas 11.5: a hybrid-modeling result card shows reference vs current, per-part representation stage, controls,
// residual mesh, errors and unmet items, and never calls a partially editable result fully parametric.
test('hybrid result card shows reference and current previews, residuals and unmet items for a partially editable result', async ({ page }) => {
  await openScenarioProject(page, 'Hybrid result card');
  const reference = await uploadThroughBrowser(page, 'survey-reference.glb', 'model/gltf-binary', boxGlb(3));
  const current = await uploadThroughBrowser(page, 'fitted-current.glb', 'model/gltf-binary', boxGlb(4));
  const result = {
    schemaVersion: 'aimo/hybrid-result/v1', title: '展亭屋盖混合结果', assemblyRevision: 'a2', intentRevision: 'raise-entrance-1',
    profile: { id: 'roof-eval', version: 2, hash: 'sha256:' + 'b'.repeat(64), unit: 'm' },
    previews: { reference: { artifactId: reference.artifactId, version: reference.version }, current: { artifactId: current.artifactId, version: current.version } },
    parts: [
      { partId: 'roof', label: '屋盖', required: true, representation: 'differentiable', derivative: 'analytic', residualMesh: false,
        parameters: [{ name: 'rise', value: 4.2, unit: 'm', min: 0.5, max: 8, affects: ['屋盖', '入口'] }], unmet: [], metrics: [{ id: 'edit.entrance', value: 0.01, threshold: 0.2, unit: 'm', passed: true }] },
      { partId: 'ornament', label: '檐口装饰', required: true, representation: 'mesh', derivative: 'none', residualMesh: true, parameters: [], unmet: ['required_edit_capability_missing'],
        metrics: [{ id: 'protected.p95', value: 0.08, threshold: 0.04, unit: 'm', passed: false }] },
    ],
    metrics: [{ id: 'surface.p95', value: 0.12, threshold: 0.3, unit: 'm', passed: true }], unmet: ['ornament:required_edit_capability_missing', 'metric:protected.p95'],
    evaluationPassed: false, fullyParametric: false, status: 'partial',
    convergence: [{ round: 1, score: 0.4 }, { round: 2, score: 0.12 }, { round: 3, score: 0.1 }],
    candidates: [{ id: 'c1', label: '候选 A', score: 0.1, accepted: true }], stop: { reason: 'no_progress', usage: { solverIterations: 1200, modelCalls: 1 } },
    provenance: { sources: [reference.artifactId], generator: null, bypass: true },
  };
  await uploadThroughBrowser(page, 'hybrid-result.json', 'application/json', Buffer.from(JSON.stringify(result)));
  const card = page.locator('.design-resource-card').filter({ hasText: 'hybrid-result.json' });
  const view = card.getByRole('region', { name: '混合建模结果 展亭屋盖混合结果' });
  await expect(view).toBeVisible();
  await expect(view.locator('.hybrid-status')).toHaveText('部分可编辑 · 1/2 个部位 · 未达成 2 项');
  await expect(view).not.toContainText('全部要求已满足');
  await expect(view.locator('.hybrid-preview .card-model-preview')).toHaveCount(2);
  await expect(view.getByRole('button', { name: 'survey-reference.glb 旋转预览' })).toBeVisible();
  await expect(view.getByRole('button', { name: 'fitted-current.glb 旋转预览' })).toBeVisible();
  const ornament = view.getByRole('article', { name: '部位 檐口装饰' });
  await expect(ornament).toHaveClass(/is-approximate/); await expect(ornament).toContainText('近似区域 · 仅网格'); await expect(ornament).toContainText('尚无可编辑参数');
  await expect(ornament.locator('.hybrid-metric.is-failed')).toContainText('protected.p95');
  const roof = view.getByRole('article', { name: '部位 屋盖' });
  await expect(roof.getByRole('list', { name: '屋盖可编辑参数' })).toContainText('影响 屋盖、入口');
  await expect(roof.locator('.hybrid-stages li.is-reached')).toHaveCount(4);
  await expect(view.getByRole('region', { name: '未达成项' })).toContainText('ornament:required_edit_capability_missing');
  await expect(view.getByRole('img', { name: /收敛曲线：3 轮/ })).toBeVisible();
  await expect(view).toContainText('几何检查未通过');
  // 采用: the current version becomes an outcome card linked back to the reference as “迭代自”.
  await view.getByRole('button', { name: '采用当前版本', exact: true }).click();
  await expect(view.getByRole('button', { name: '已采用', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '连线用途：迭代自，编辑' })).toHaveCount(1);
  await expect(page.locator('.design-resource-card').filter({ hasText: 'fitted-current.glb' })).toHaveCount(1);
  await expect(page.locator('.design-resource-card').filter({ hasText: 'survey-reference.glb' })).toHaveCount(1);
});
