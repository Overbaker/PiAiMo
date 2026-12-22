// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { canvasMenu, openScenarioProject, uploadThroughBrowser } from './workflow-helpers.js';
import { twoPagePdf } from './canvas-helpers.js';
import { scenarioPng } from './scenario-assets.js';

test('fixed fixture upload baseline', async ({ page, browser }, info) => {
  test.skip(process.env.AIMO_LOCAL_DRAFT_BASELINE !== '1', 'Explicit pre-change baseline measurement.');
  await page.addInitScript(() => localStorage.setItem('aimo.localDraftAttachments', '0'));
  await openScenarioProject(page, 'Local draft baseline');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 50, downloadThroughput: 1_250_000, uploadThroughput: 625_000 });
  const fixtures = [{ name: 'baseline.png', mimeType: 'image/png', buffer: scenarioPng('reference') }, { name: 'baseline.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() }, { name: 'baseline.3dm', mimeType: 'application/octet-stream', buffer: Buffer.alloc(4 * 1024 * 1024, 23) }];
  let uploaded = 0, previewRequests = 0;
  const uploadObservations: Promise<void>[] = [];
  page.on('request', request => { if (request.method() === 'PUT' && /\/uploads\/[^/]+\/content/.test(request.url())) uploadObservations.push(request.allHeaders().then(headers => { uploaded += Number(headers['content-length'] ?? request.postDataBuffer()?.length ?? 0); })); if (/\/artifact-content\//.test(request.url())) previewRequests++; });
  const measurements: unknown[] = [];
  for (const fixture of fixtures) {
    const start = Date.now();
    await uploadThroughBrowser(page, fixture.name, fixture.mimeType, fixture.buffer);
    const card = page.locator('.design-resource-card').filter({ hasText: fixture.name }).last();
    let previewMs: number | undefined;
    if (fixture.mimeType !== 'application/octet-stream') { await expect(card.locator('img')).toBeVisible(); previewMs = Date.now() - start; }
    measurements.push({ name: fixture.name, bytes: fixture.buffer.length, firstCardMs: Date.now() - start, previewMs, heap: await cdp.send('Runtime.getHeapUsage') });
  }
  const beforeRepeat = previewRequests;
  await canvasMenu(page, '从资料库添加…');
  await page.getByRole('button', { name: '关闭资料库', exact: true }).click();
  await page.waitForTimeout(250);
  await Promise.all(uploadObservations);
  const report = { browser: browser.version(), network: { latencyMs: 50, downloadBytesPerSecond: 1_250_000, uploadBytesPerSecond: 625_000 }, originalBytesUploaded: uploaded, previewRequests, repeatPreviewRequests: previewRequests - beforeRepeat, measurements };
  expect(uploaded).toBe(fixtures.reduce((sum, fixture) => sum + fixture.buffer.length, 0));
  await info.attach('local-draft-baseline.json', { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
  console.log(JSON.stringify(report));
});
