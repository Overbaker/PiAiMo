// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { canvasMenu, cardMenu, openScenarioProject, projectArtifacts, settledTurns, submitIntent, uploadThroughBrowser, useAsInput } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';

// canvas-visual-artifacts: SVG, HTML and Mermaid files render on their cards; nothing in them runs on the app origin.
const card = (page: Page, name: string) => page.locator('.design-resource-card').filter({ hasText: name });
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="10" y="10" width="80" height="80" fill="currentColor"/></svg>';

test('SVG, HTML and Mermaid files show on their cards; HTML scripts and loads never run; bad Mermaid shows its source', async ({ page }) => {
  // Chrome reports a CSP-blocked load as a failed request (blocked:csp); only a load that got a response left the page.
  const outside: string[] = [], blocked: string[] = [];
  page.on('response', response => { if (new URL(response.url()).hostname === 'example.com') outside.push(response.url()); });
  page.on('requestfailed', request => { if (new URL(request.url()).hostname === 'example.com') blocked.push(request.failure()?.errorText ?? ''); });
  await openScenarioProject(page, 'Visual artifacts');

  await uploadThroughBrowser(page, 'plan.svg', 'image/svg+xml', Buffer.from(svg));
  const drawing = card(page, 'plan.svg').locator('.visual-preview.is-image img');
  await expect(drawing).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => drawing.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(200);

  await uploadThroughBrowser(page, 'table.html', 'text/html', Buffer.from('<p id="t">静态内容</p><img src="https://example.com/a.png"><script>document.getElementById("t").textContent="脚本运行了"</script>'));
  const frame = card(page, 'table.html').locator('iframe.visual-preview');
  await expect(frame).toHaveAttribute('sandbox', '');
  await expect(page.frameLocator('iframe.visual-preview').locator('#t')).toHaveText('静态内容');

  await uploadThroughBrowser(page, '流程.mmd', 'application/octet-stream', Buffer.from('flowchart LR\n  A[需求] --> B[方案]'));
  const flow = card(page, '流程.mmd').locator('.visual-preview.is-image img');
  await expect(flow).toHaveAttribute('src', /^blob:/, { timeout: 20_000 });
  await expect.poll(() => flow.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);

  await uploadThroughBrowser(page, '坏图.mmd', 'application/octet-stream', Buffer.from('flowchart LR\n  A -->'));
  const broken = card(page, '坏图.mmd').locator('.visual-preview.is-error');
  await expect(broken).toContainText('流程图语法有误', { timeout: 20_000 });
  await expect(broken.locator('.visual-preview-source')).toContainText('A -->');

  expect(outside).toEqual([]);
  expect(blocked.length).toBeGreaterThan(0);
  expect(blocked.every(reason => reason === 'csp')).toBe(true);
});

for (const projectionFormat of ['svg', 'html', 'png'] as const) test(`format anchor is created and delivered with a ${projectionFormat} projection`, async ({ page }) => {
  await openScenarioProject(page, `Anchor ${projectionFormat}`);
  const basis = await uploadThroughBrowser(page, 'anchor-basis.png', 'image/png', scenarioPng('reference'));
  await useAsInput(page, card(page, basis.name));
  await submitIntent(page, '[E2E:anchor] ' + JSON.stringify({ projectionFormat }));
  await settledTurns(page, 1);
  await canvasMenu(page, '显示全部卡片');
  const anchor = page.locator('.design-anchor-card[data-anchor-id="e2e-width"]');
  await expect(anchor).toHaveClass(/is-satisfied/);
  await expect(anchor).toContainText('AI 起草 · 待确认');
  const projection = anchor.locator('.design-anchor-card-projection');
  if (projectionFormat === 'html') {
    await expect(projection.locator('iframe')).toHaveAttribute('sandbox', '');
    await expect(projection.frameLocator('iframe').locator('td')).toHaveText('E2E static projection');
  } else {
    const image = projection.locator('img');
    await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  }
  const artifacts = await projectArtifacts(page), delivered = artifacts.find(value => value.mediaType === 'application/vnd.aimo.anchor+json')!;
  expect(delivered).toMatchObject({ kind: 'json', origin: 'generated', name: '入口净宽.anchor.json' });
  const run = await (await page.request.get(`/api/v1/runs/${delivered.sourceRunId}`)).json();
  expect(run.deliverableRefs).toEqual([{ artifactId: delivered.artifactId, version: delivered.version }]);
  const conversation = await (await page.request.get(`/api/v1/conversations/${run.conversationId}`)).json();
  expect(conversation.messages.some((message: any) => message.tool?.name === 'aimo_create_visual')).toBe(true);
});

test('anchor resolution states keep the requirement, and failed resolution greys the projection', async ({ page }) => {
  await openScenarioProject(page, 'Anchor resolution states');
  const states = ['tension', 'satisfied', 'unverified', 'failed'];
  for (const [index, options] of [{ value: 2.2 }, { value: 2.6 }, { status: 'unverified' }, { status: 'failed' }].entries()) {
    const accepted = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
    await submitIntent(page, '[E2E:anchor] ' + JSON.stringify({ ...options, anchorId: `state-${index}` }));
    const { receipt } = await (await accepted).json();
    // Earlier rows can be folded or outside React Flow's viewport; their DOM count is not run status.
    await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${receipt.runId}`)).json()).phase, { timeout: 30_000 }).toBe('terminal');
    await canvasMenu(page, '显示全部卡片');
    await expect(page.locator(`.design-anchor-card[data-anchor-id="state-${index}"]`)).toHaveClass(new RegExp(`is-${states[index]}`));
  }
  const failed = page.locator('.design-anchor-card[data-anchor-id="state-3"]');
  // Focus restores detail zoom after fitting all four rows.
  await cardMenu(page, failed, '聚焦');
  await expect(failed).toContainText('≥ 2.4 m');
  await expect(failed).toContainText('测试目标暂不可解析');
  await expect(failed.locator('.design-anchor-card-projection')).toHaveCSS('opacity', '0.55');
});
