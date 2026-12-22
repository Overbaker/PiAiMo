// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { assertContract, type CanvasTaskArea, type CanvasTaskAreaUpdate } from '@aimo/contracts/web';
import { authenticatedMutation, openScenarioProject, openTaskDrawer, submitIntent } from './workflow-helpers.js';

// Real draft/admission services; fixture model execution does not establish latency SLOs.
test('delivery profiles stay internal while admission preserves the saved policy', async ({ page }) => {
  await openScenarioProject(page, '分批交付目标');
  let drawer = await openTaskDrawer(page);
  const areaId = await page.getByLabel('当前任务区').inputValue();
  await expect(drawer.getByLabel('任务交付目标', { exact: true })).toHaveCount(0);
  const areaResponse = await page.request.get(`/api/v1/task-areas/${areaId}`);
  expect(areaResponse.ok()).toBeTruthy();
  const area = await areaResponse.json() as CanvasTaskArea;
  const boardResponse = await page.request.get(`/api/v1/boards/${area.boardId}`);
  expect(boardResponse.ok()).toBeTruthy();
  const board = await boardResponse.json();
  const { areaId: _id, projectId: _project, boardId: _board, revision: _revision, boardRevision: _boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  const update: CanvasTaskAreaUpdate = { ...fields, expectedRevision: area.revision, expectedBoardRevision: board.revision, draft: { ...area.draft, deliveryProfile: 'short' } };
  assertContract('CanvasTaskAreaUpdate', update);
  const saved = await authenticatedMutation(page, `/api/v1/task-areas/${areaId}`, 'PATCH', update);
  expect(saved.ok(), `PATCH ${saved.status()}: ${await saved.text()}`).toBeTruthy();
  await page.reload();
  drawer = await openTaskDrawer(page);
  await expect(drawer.getByLabel('任务交付目标', { exact: true })).toHaveCount(0);
  await expect(drawer).not.toContainText('短任务');
  await expect(drawer).not.toContainText('长任务');
  await drawer.getByRole('button', { name: '收起任务面板', exact: true }).click();
  await expect(drawer).toBeHidden();
  const accepted = page.waitForResponse(response => response.url().endsWith(`/api/v1/task-areas/${areaId}/actions`) && response.request().method() === 'POST');
  await submitIntent(page, '[E2E:no-file] 核查短任务交付设置');
  const response = await accepted;
  expect(response.ok()).toBeTruthy();
  expect(response.request().postDataJSON().intent.deliveryProfile).toBe('short');
  const receipt = await response.json();
  const runId = receipt.receipt.runId as string;
  expect(runId).toBeTruthy();
  drawer = await openTaskDrawer(page);
  await expect(drawer.getByLabel('任务交付目标', { exact: true })).toHaveCount(0);
  const runResponse = await page.request.get(`/api/v1/runs/${runId}`);
  expect(runResponse.ok()).toBeTruthy();
  expect((await runResponse.json()).frozenInput.deliveryProfile).toBe('short');
});
