// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { authenticatedMutation, currentProjectId, openScenarioProject } from './workflow-helpers.js';

test('the canvas offers OpenRouter workers and sends the selected model only to worker configuration', async ({ page }) => {
  const models = ['deepseek/deepseek-v4.1-flash-1017', 'xiaomi/mimo-v2.6-pro', 'xiaomi/mimo-v2.6-pro-ultraspeed'].map(id => ({ provider: 'openrouter', id }));
  await page.route('**/api/v1/worker-models', route => route.fulfill({ json: { enabled: true, models, defaultModel: models[0] } }));
  await openScenarioProject(page, 'OpenRouter worker choices');
  const project = await currentProjectId(page);
  const profile = await authenticatedMutation(page, `/api/v1/projects/${project}/extension-profile`, 'PUT', { expectedRevision: 0, extensions: ['aimo-core', 'workers'] });
  expect(profile.ok()).toBe(true);
  await page.reload();
  const selector = page.getByRole('combobox', { name: '子任务模型', exact: true });
  await expect(selector).toBeVisible();
  for (const name of ['DeepSeek Flash · 1017', 'MiMo V2.6 Pro', 'MiMo V2.6 Pro UltraSpeed']) await expect(selector.getByRole('option', { name, exact: true })).toHaveCount(1);
  await selector.selectOption('openrouter/xiaomi/mimo-v2.6-pro-ultraspeed');
  await page.reload();
  await expect(selector).toHaveValue('openrouter/xiaomi/mimo-v2.6-pro-ultraspeed');
  // UI payload acceptance only. Cloud admission and actual owned-child selection have separate integration tests.
  let submitted: any;
  await page.route('**/api/v1/task-areas/*/actions', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    submitted = route.request().postDataJSON();
    await route.fulfill({ status: 409, json: { error: { code: 'fixture_stopped', category: 'conflict', message: 'Synthetic selection test ends before model execution.', retryPolicy: 'never', traceId: 'worker-model-selection' } } });
  });
  await page.locator('.aimo-dock-textarea').fill('验证子任务模型选择');
  await page.getByRole('button', { name: '说', exact: true }).click();
  await expect.poll(() => submitted?.intent?.workerConfig).toEqual({ allowedModels: [models[2]] });
  expect(submitted.intent.parentModel).toBeUndefined();
});
