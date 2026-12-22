// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { dockReferenceNames, openDockReferences } from './canvas-helpers.js';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deviceButton, canvasMenu, openScenarioProject, selectCard, uploadThroughBrowser } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';
import { finishJourney, startJourney } from './d10-journey.js';

const REPORT_DIR = resolve('.aimo-build/canvas-d10');
// Redesigned canvas: card actions appear only after selecting the card, so the same journey is
// Selecting a card adds its reference; saying it completes the two-click journey (budget remains three).
const CLICK_BUDGET = 3;
const viewports = [
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 800, height: 600 },
] as const;

type ActionTrace = { index: number; label: string; element: string; elapsedMs: number };
type Meter = { startedAt: string; startedMs: number; clickCount: number; historyExpansions: number; deviceSettingsVisits: number; actions: ActionTrace[] };

async function installMeter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const state = { startedAt: new Date().toISOString(), startedMs: performance.now(), clickCount: 0, historyExpansions: 0, deviceSettingsVisits: 0, actions: [] as ActionTrace[] };
    (window as unknown as { __aimoCanvasD10: Meter }).__aimoCanvasD10 = state;
    document.addEventListener('click', event => {
      const raw = event.target instanceof Element ? event.target : null;
      const target = raw?.closest('button,a,summary,input,select,[role="button"]') ?? raw;
      const label = ((target?.getAttribute('aria-label') || target?.textContent || target?.getAttribute('alt') || target?.tagName || 'unknown').trim().replace(/\s+/g, ' ')).slice(0, 160);
      state.clickCount++;
      state.actions.push({ index: state.clickCount, label, element: target?.tagName.toLowerCase() ?? 'unknown', elapsedMs: Math.round(performance.now() - state.startedMs) });
      if (/原始对话|在原始记录中打开|对话面板/.test(label)) state.historyExpansions++;
      if (/设备设置|设备与连接设置|我的设备|执行设备与目标/.test(label)) state.deviceSettingsVisits++;
    }, true);
  });
}

async function resetMeter(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.assign((window as unknown as { __aimoCanvasD10: Meter }).__aimoCanvasD10, { startedAt: new Date().toISOString(), startedMs: performance.now(), clickCount: 0, historyExpansions: 0, deviceSettingsVisits: 0, actions: [] });
  });
}

/** Let the library drawer finish sliding in before the shared helper clicks inside it; clicking during
 * the transition scrolls the overflow:hidden `.design-stage` by the off-canvas drawer width (see report). */
async function upload(page: Page, name: string, mimeType: string, buffer: Buffer) {
  const library = page.getByRole('complementary', { name: '项目资料库' });
  if (!await library.isVisible()) await canvasMenu(page, '从资料库添加…');
  await expect(library).toBeInViewport({ ratio: 1 });
  return uploadThroughBrowser(page, name, mimeType, buffer);
}

async function primaryAction(page: Page, name: string, locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  const reachable = !!box && !!viewport && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height && await locator.isEnabled();
  return { name, reachable, box };
}

for (const viewport of viewports) {
  test.describe(`D10 ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('reference-to-submit stays within the learning-load budget', async ({ page }) => {
      test.setTimeout(60_000);
      await installMeter(page);
      await openScenarioProject(page, `D10 ${viewport.width}x${viewport.height}`);
      await upload(page, '场地参考.png', 'image/png', scenarioPng('reference'));
      const card = page.locator('.design-resource-card').filter({ hasText: '场地参考.png' });
      await expect(card.locator('img')).toBeVisible();
      // Begin the measured journey without a selected reference.
      await expect(page.locator('.aimo-dock-ref-count')).toHaveCount(0);

      // Login, project creation, upload and the native file chooser are fixture setup.
      // D10 counts only the design path beginning after the upload is visibly ready.
      await resetMeter(page);
      const journey = await startJourney(page, 'reference-to-submit');
      await selectCard(card);
      await expect(card.getByRole('checkbox', { name: '移出引用', exact: true })).toBeChecked();
      await expect(page.locator('.aimo-dock-ref-count')).toHaveText('引用 1');
      await expect(page.locator('.aimo-dock-ref-count')).toHaveAttribute('title', '场地参考.png · v1');
      await page.getByLabel('设计意图', { exact: true }).fill('[E2E:no-file] 基于场地参考生成概念方案');

      const primaryActions = await Promise.all([
        primaryAction(page, '说', page.getByRole('button', { name: /^(说|插话)$/ })),
        // D2 leaves sending in the dock; run and device access stay in the status bar.
        // The library's menu entry was exercised by the upload fixture.
        primaryAction(page, '轮状态', page.locator('.design-status-bar .status-run')),
        primaryAction(page, '设备状态', deviceButton(page)),
      ]);
      const accepted = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
      await page.getByRole('button', { name: /^(说|插话)$/ }).click();
      expect((await accepted).status()).toBe(200);
      await expect(page.locator('.conversation-panel')).toBeHidden();

      const overflow = await page.evaluate(() => {
        const workspace = document.querySelector<HTMLElement>('.design-workspace');
        return {
          document: Math.max(0, document.documentElement.scrollWidth - innerWidth),
          workspace: workspace ? Math.max(0, workspace.scrollWidth - workspace.clientWidth) : -1,
        };
      });
      const meter = await page.evaluate(() => structuredClone((window as unknown as { __aimoCanvasD10: Meter }).__aimoCanvasD10));
      mkdirSync(REPORT_DIR, { recursive: true });
      const screenshotPath = resolve(REPORT_DIR, `${viewport.width}x${viewport.height}.png`);
      await page.screenshot({ path: screenshotPath });
      const report = {
        schemaVersion: 'aimo/canvas-d10/v1',
        generatedAt: new Date().toISOString(),
        journey: 'reference-to-submit',
        viewport,
        measurementScope: 'upload visibly complete -> select card (automatic reference) -> fill intent -> say',
        excludedSetup: ['login', 'project creation', 'upload', 'native file chooser', 'intent text entry'],
        clickBudget: CLICK_BUDGET,
        ...meter,
        primaryActions,
        horizontalOverflowPx: overflow,
        screenshotPath,
        fixtureEvidence: true,
        limitations: ['Browser fixture only; it does not prove design quality or a real Windows/Rhino/GH host (the three-person study was dropped on 2026-09-22).'],
      };
      writeFileSync(resolve(REPORT_DIR, `${viewport.width}x${viewport.height}.json`), JSON.stringify(report, null, 2) + '\n');

      expect(report.schemaVersion).toBe('aimo/canvas-d10/v1');
      expect(meter.actions).toHaveLength(2);
      expect(meter.actions.slice(1).map(action => action.label)).toEqual(['说']);
      expect(meter.clickCount).toBeLessThanOrEqual(CLICK_BUDGET);
      expect(meter.historyExpansions).toBe(0);
      expect(meter.deviceSettingsVisits).toBe(0);
      expect(primaryActions.every(action => action.reachable)).toBe(true);
      expect(overflow.document).toBeLessThanOrEqual(1);
      expect(overflow.workspace).toBeLessThanOrEqual(1);
      await finishJourney(journey, {
        d10: '0 次设备/路由表单访问、0 次历史聊天展开；选好参考后至提交不超过 2 个显式动作，不计文件选择器与输入意图',
        checks: m => {
          return [
            { name: 'actionsAfterReferencePicked', measured: m.actions.length - 1, max: 2 },
            { name: 'actionsFromUploadedCard', measured: m.actions.length, max: CLICK_BUDGET },
          ];
        },
        evidence: { primaryActions },
        notes: ['Selecting the card automatically adds its reference; selection and 说 are the counted D10 actions.'],
      });
      // Expanded names and exact versions are a separate guard after the measured two-action path.
      await selectCard(card);
      await openDockReferences(page);
      await expect(await dockReferenceNames(page)).toHaveText(['场地参考.png']);
      await expect((await openDockReferences(page)).getByRole('listitem')).toHaveAttribute('title', '场地参考.png · v1');
    });
  });
}
