// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect, type Page } from '@playwright/test';
import { authenticatedMutation, cardMenu, currentProjectId, openScenarioProject, settledTurns, submitIntent, uploadThroughBrowser, useAsInput } from './workflow-helpers.js';

const card = (page: Page, title: string) => page.locator('.design-resource-card').filter({ hasText: title });

/** constraint-authoring 12.7: 设为约束 → badge → a descendant result makes it 待复核 → 仍然成立 clears it. */
test('a person sets a JSON field as a constraint; a later result puts it under review and "still holds" clears it', async ({ page }) => {
  await openScenarioProject(page, 'Constraint authoring');
  const far = await uploadThroughBrowser(page, 'far.json', 'application/json', Buffer.from(JSON.stringify({ far: 3.2 })));
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  await page.reload();
  await expect(page.getByLabel('当前任务区')).toHaveValue(/.+/);
  const json = card(page, 'far.json');
  await expect(json).toBeVisible();

  // Cards without a measurable target show the item disabled with its reason; a JSON result opens the form.
  await cardMenu(page, json, '设为约束');
  const dialog = page.getByRole('dialog', { name: '设为约束' });
  await expect(dialog.getByRole('combobox', { name: '目标' })).toContainText('字段 /far = 3.2');
  await dialog.getByRole('textbox', { name: '名称' }).fill('容积率');
  await dialog.getByRole('combobox', { name: '条件' }).selectOption('lte');
  await dialog.getByRole('textbox', { name: '数值' }).fill('3.5');
  await dialog.getByRole('button', { name: '设为约束', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const badge = json.locator('.constraint-badge');
  await expect(badge).toHaveText('容积率 ≤ 3.5 · 未验证');
  // The first constraint explains itself once in the dock's address row.
  const hint = page.locator('.aimo-dock-constraint-hint').filter({ hasText: '约束贴在目标卡上' });
  await expect(hint).toBeVisible();
  await hint.getByRole('button', { name: '知道了' }).click();
  await expect(page.locator('.aimo-dock-constraint-count')).toHaveText('约束 1');

  // The next AI observation (scripted here through the same publication route) satisfies it.
  const anchorId = (await badge.getAttribute('data-anchor-id'))!, projectId = await currentProjectId(page);
  const artifacts = (await (await page.request.get(`/api/v1/projects/${projectId}/artifacts`)).json()).artifacts as Array<{ artifactId: string; version: number; mediaType: string }>;
  const head = artifacts.find(value => value.mediaType === 'application/vnd.aimo.anchor+json')!;
  const farRef = { artifactId: far.artifactId, version: far.version }, parentAnchorRef = { artifactId: head.artifactId, version: head.version };
  const observed = {
    schemaVersion: 'aimo/anchor-entity/v1', anchorId, title: '容积率', kind: 'metric',
    target: { type: 'artifact.scalar', artifactRef: farRef, jsonPointer: '/far', valueType: 'number', unit: null },
    constraint: { operator: 'lte', value: 3.5, unit: null, sourceRefs: [{ kind: 'artifact', artifactRef: farRef, locator: '/far' }] },
    state: { status: 'observed', value: 3.2, unit: null, observedAt: new Date().toISOString(), sourceRunId: 'manual-observation', sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: [{ kind: 'artifact', artifactRef: farRef }], error: null },
    projection: null, assetRefs: [], shared: [], parentAnchorRef, authors: [{ kind: 'human', principalId: 'placeholder', at: new Date().toISOString() }],
  };
  expect((await authenticatedMutation(page, `/api/v1/projects/${projectId}/anchors`, 'POST', { parentAnchorRef, content: JSON.stringify(observed) })).status()).toBe(200);
  await page.reload();
  await expect(badge).toHaveText('容积率 ≤ 3.5 · 满足');

  // A turn that reads far.json produces a descendant result: the constraint needs review.
  await useAsInput(page, json);
  const action = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
  await submitIntent(page, '[E2E:report] 提高容积率'); await action;
  await settledTurns(page, 1, page.locator('.design-resource-card.kind-task'));
  await expect(badge).toHaveClass(/is-stale/);
  await expect(badge.locator('.constraint-badge-text')).toHaveText('容积率 ≤ 3.5 · 待复核');
  await expect(page.locator('.aimo-dock-constraint-count')).toHaveClass(/is-stale/);

  // Hover explains why and offers both actions; "still holds" publishes a version resting on the new result.
  await badge.hover();
  const detail = badge.locator('.constraint-badge-detail');
  await expect(detail).toContainText('依据已变 · 第 1 轮');
  await expect(detail.getByRole('button', { name: '重新核对' })).toBeVisible();
  await detail.getByRole('button', { name: '仍然成立' }).click();
  await expect(badge).not.toHaveClass(/is-stale/);
  await expect(badge.locator('.constraint-badge-text')).toHaveText('容积率 ≤ 3.5 · 满足');
  await expect(page.locator('.design-anchor-card.is-stale')).toHaveCount(0);
});
