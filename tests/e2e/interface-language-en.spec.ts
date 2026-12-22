// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { deviceButton } from './workflow-helpers.js';
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

test.use({ locale: 'en-US' });

/** Account data and the scripted model reply are preserved verbatim by the interface. */
const userData = ['本机浏览器验收', '测试Pi（非真实模型供应商验收）：检查完成，没有生成文件。'];

/** Visible text plus accessible names and hints the interface authored, skipping content tagged as Chinese (the language switch label). */
async function chineseInterfaceText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const han = /\p{Script=Han}/u;
    const found = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || parent.closest('script, style, [hidden], [lang^="zh"]') || !parent.checkVisibility()) continue;
      if (han.test(node.textContent ?? '')) found.add(node.textContent!.trim());
    }
    for (const element of document.querySelectorAll('[aria-label], [title], [placeholder]')) {
      if (element.closest('[lang^="zh"]')) continue;
      for (const name of ['aria-label', 'title', 'placeholder']) {
        const value = element.getAttribute(name);
        if (value && han.test(value)) found.add(`${name}=${value}`);
      }
    }
    return [...found];
  }).then(found => found.filter(text => !userData.some(data => text.includes(data) || data.startsWith(text))));
}

async function signInEnglish(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  expect(await chineseInterfaceText(page)).toEqual([]);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  expect(await chineseInterfaceText(page)).toEqual([]);
  await page.getByLabel('Account', { exact: true }).fill('english-designer');
  await page.getByLabel('Password', { exact: true }).fill('test-only-browser-credential');
  await page.getByRole('button', { name: 'Enter workspace →' }).click();
  await expect(page.getByRole('heading', { name: 'How can AiMo help you?' })).toBeVisible();
}

test('an English browser sees the landing, sign-in and project library in English', async ({ page }) => {
  await signInEnglish(page);
  expect(await chineseInterfaceText(page)).toEqual([]);
  await page.getByRole('button', { name: '＋ New project', exact: true }).click();
  await expect(page.getByLabel('Project name', { exact: true })).toBeVisible();
  expect(await chineseInterfaceText(page)).toEqual([]);
});

test('the language switch persists Chinese across reloads and switches back', async ({ page }) => {
  await signInEnglish(page);
  await page.getByRole('button', { name: 'Switch to Chinese' }).first().click();
  await expect(page.getByRole('heading', { name: 'AiMo 可以如何帮你？' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'AiMo 可以如何帮你？' })).toBeVisible();
  await page.getByRole('button', { name: '切换到英文' }).first().click();
  await expect(page.getByRole('heading', { name: 'How can AiMo help you?' })).toBeVisible();
});

async function openEnglishProject(page: Page, name: string): Promise<void> {
  await signInEnglish(page);
  await page.getByRole('button', { name: '＋ New project', exact: true }).click();
  await page.getByLabel('Project name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.locator('.design-project-name')).toHaveText(name);
}

test('an English browser sees the canvas, task drawer and devices in English', async ({ page }) => {
  await openEnglishProject(page, 'English walk');
  await expect(page.getByLabel('Design intent', { exact: true })).toBeVisible();
  expect(await chineseInterfaceText(page)).toEqual([]);
  await page.screenshot({ path: '.aimo-build/e2e-results/interface-language-en-canvas.png' });
  await page.locator('.design-status-bar .status-run').click();
  await expect(page.getByRole('complementary', { name: 'Tasks and files', exact: true })).toBeVisible();
  expect(await chineseInterfaceText(page)).toEqual([]);
  await deviceButton(page).click();
  await expect(page.getByRole('dialog', { name: 'My devices' })).toBeVisible();
  expect(await chineseInterfaceText(page)).toEqual([]);
  await page.screenshot({ path: '.aimo-build/e2e-results/interface-language-en-devices.png' });
});

test('an English browser sees a finished task and its details in English', async ({ page }) => {
  await openEnglishProject(page, 'English task');
  await page.getByLabel('Design intent', { exact: true }).fill('[E2E:no-file] Check the English interface');
  await page.getByRole('button', { name: /^(Say|Interject)$/ }).click();
  await page.locator('.design-status-bar .status-run').click();
  const tasks = page.getByRole('complementary', { name: 'Tasks and files', exact: true });
  await expect(tasks.locator('details.design-task-counts')).toBeVisible();
  await tasks.locator('details.design-task-counts > summary').click();
  await expect(tasks.locator('[data-task-group="ended"]')).toContainText('Check the English interface', { timeout: 15000 });
  await tasks.getByText('Deliverables and explanations', { exact: true }).click();
  await expect(tasks.locator('.design-task-details-body')).toBeVisible();
  expect(await chineseInterfaceText(page)).toEqual([]);
});
