// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test';
import { signIn } from './workflow-helpers.js';

test('account avatar loads usage on hover and supports focus, errors and retry', async ({ page }) => {
  await page.goto('/');
  expect((await page.request.get('/api/v1/account/usage')).status()).toBe(401);
  await signIn(page);
  const avatar = page.getByRole('button', { name: /^账号用量：/ });
  await expect(avatar).toBeVisible();
  let requests = 0;
  await page.route('**/api/v1/account/usage', async route => {
    requests++;
    await route.fulfill({ json: {
      asOf: '2026-10-21T10:31:00Z', periodStart: null, periodEnd: null,
      scope: 'durable-assistant-and-workers', currency: 'USD', costBasis: 'recorded-catalog-estimate',
      calls: 2, inputTokens: 120, outputTokens: 30, cacheReadTokens: 300, cacheWriteTokens: 0, totalTokens: 450,
      estimatedCostUsd: 0.125, missingCostCalls: 0, excluded: ['auxiliary-model-calls', 'legacy-conversations'], models: [],
    } });
  });
  expect(requests).toBe(0);
  await avatar.hover();
  const popover = page.getByRole('dialog', { name: '账号用量', exact: true });
  await expect(popover).toContainText('$0.1250');
  await expect(popover).toContainText('450');
  await expect(popover).toContainText('不是实际扣款');
  await popover.hover();
  await expect(popover).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popover).not.toBeVisible();
  await page.unroute('**/api/v1/account/usage');
  await page.route('**/api/v1/account/usage', route => route.fulfill({ status: 503, json: {} }));
  await avatar.focus();
  await expect(popover).toContainText('暂时无法读取用量');
  await expect(popover).not.toContainText('$0.0000');
  await page.keyboard.press('Escape');
  await expect(popover).not.toBeVisible();
  await avatar.click();
  await expect(popover).toContainText('暂时无法读取用量');
});
