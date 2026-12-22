// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect, type Locator, type Page } from '@playwright/test';
import { crc32, deflateSync } from 'node:zlib';
import { cardMenu, currentProjectId, openScenarioProject, uploadThroughBrowser } from './workflow-helpers.js';
import { FAKE_TRIPO_REFUSE_MARKER, FAKE_TRIPO_SLOW_MARKER } from '../../packages/hybrid-modeling/test/support/fake-tripo.js';

// Canvas 11.8: direct Tripo 3D generation from an image card, against the offline fake provider started by
// tests/e2e/server.ts when AIMO_E2E_HYBRID_TRIPO=1 (no real provider call is ever made by e2e). The generation_options
// gate is scripted there too (a component at 150k with a size hint); no model is called.
test.skip(process.env.AIMO_E2E_HYBRID_TRIPO !== '1', 'needs AIMO_E2E_HYBRID_TRIPO=1 (offline fake Tripo)');

const MENU = '生成三维模型（Tripo）…';
/** A valid 16x16 grey PNG; an optional trailer after IEND lets the fake provider refuse it as content. */
function png(trailer = ''): Buffer {
  const chunk = (type: string, data: Buffer) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); data.copy(out, 8); out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(16, 0); ihdr.writeUInt32BE(16, 4); ihdr.set([8, 0, 0, 0, 0], 8);
  const raw = Buffer.alloc(16 * 17, 0x80); for (let y = 0; y < 16; y++) raw[y * 17] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)), Buffer.from(trailer)]);
}
/** The confirm step before paying: opened from the card menu, pre-filled by the gate, submitted with 「生成」. */
async function openOptions(page: Page, source: Locator): Promise<Locator> {
  await cardMenu(page, source, MENU);
  const popover = page.getByRole('dialog', { name: /^生成三维模型（Tripo）：/ });
  await expect(popover).toBeVisible();
  await expect(popover.getByRole('note').first()).toContainText('模型判断：组件 · 组件 15 万面，置信 90%');
  return popover;
}
async function generate(page: Page, source: Locator): Promise<void> {
  const popover = await openOptions(page, source);
  await popover.getByRole('button', { name: '生成', exact: true }).click();
  await expect(popover).toHaveCount(0);
}

test('an image card generates a 3D model once: progress and credits on the card, the GLB card beside it linked back', async ({ page }) => {
  await openScenarioProject(page, 'Tripo generation');
  await uploadThroughBrowser(page, 'facade-sketch.png', 'image/png', png());
  const source = page.locator('.design-resource-card').filter({ hasText: 'facade-sketch.png' });
  await expect(source).toBeVisible();
  await generate(page, source);
  await expect(source.locator('.card-generation-status')).toHaveText('三维生成：完成 · 20 credits', { timeout: 20_000 });
  const result = page.locator('.design-resource-card').filter({ hasText: 'facade-sketch · 三维模型.glb' });
  await expect(result).toHaveCount(1);
  await expect(page.getByRole('button', { name: '连线用途：迭代自，编辑' })).toHaveCount(1);
  // Starting again for the same card version reuses the finished job: no second paid job, no second card.
  await generate(page, source);
  await expect(source.locator('.card-generation-status')).toHaveText('三维生成：完成 · 20 credits');
  const projectId = await currentProjectId(page);
  const list = await (await page.request.get(`/api/v1/projects/${projectId}/model-generations`)).json() as { available: boolean; jobs: { state: string; options: Record<string, unknown>; decision?: { faceTier: number; fallback: boolean } }[] };
  expect(list.available).toBe(true); expect(list.jobs).toHaveLength(1);
  expect(list.jobs[0]!.options).toEqual({ faceLimit: 150000, autoSize: true, texture: false });
  expect(list.jobs[0]!.decision).toMatchObject({ faceTier: 150000, fallback: false });
  await expect(result).toHaveCount(1);
});

test('the gate choice can be overridden before paying; the placeholder shows the parameters, the result card its dimensions; a reseed is a second paid job', async ({ page }) => {
  await openScenarioProject(page, 'Tripo options');
  await uploadThroughBrowser(page, 'entrance.png', 'image/png', png());
  const source = page.locator('.design-resource-card').filter({ hasText: 'entrance.png' });
  await expect(source).toBeVisible();
  const popover = await openOptions(page, source);
  await expect(popover.getByRole('note').nth(1)).toContainText('估计尺寸约 12 × 8 × 6 m（置信 70%');
  await expect(popover.getByRole('button', { name: '组件 15 万面' })).toHaveAttribute('aria-pressed', 'true');
  await expect(popover.getByRole('status')).toHaveText('将发送：组件 · 15 万面 · 真实尺度 · 20 credits');
  // Nothing has been paid yet: the person picks the fine tier, the summary follows, then 「生成」 submits.
  await popover.getByRole('button', { name: '精细 30 万面' }).click();
  await expect(popover.getByRole('status')).toHaveText('将发送：精细 · 30 万面 · 真实尺度 · 20 credits（已改自模型判断）');
  const projectId = await currentProjectId(page);
  expect(((await (await page.request.get(`/api/v1/projects/${projectId}/model-generations`)).json()) as { jobs: unknown[] }).jobs).toHaveLength(0);
  await popover.getByRole('button', { name: '生成', exact: true }).click();
  const placeholder = page.locator('.design-generation-card');
  await expect(placeholder).toHaveCount(1);
  await expect(placeholder.locator('.generation-params')).toHaveText('精细 · 30 万面 · 真实尺度 · 20 credits');
  // The fixture GLB is a 2 x 1 x 3 box (Y-up) auto-sized in metres: Z-up width 2, depth 3, height 1, next to the gate's hint.
  const result = page.locator('.design-resource-card').filter({ hasText: 'entrance · 三维模型.glb' });
  await expect(result).toHaveCount(1, { timeout: 30_000 });
  await expect(result.locator('.card-generation-dimensions')).toHaveText('尺寸约 2 × 3 × 1 m（真实尺度为估计，请核对） · 模型判断约 12 × 8 × 6 m（置信 70%）');
  const first = (await (await page.request.get(`/api/v1/projects/${projectId}/model-generations`)).json()) as { jobs: { jobId: string; state: string; options: Record<string, unknown>; dimensions?: unknown; decision?: { faceTier: number } }[] };
  expect(first.jobs).toHaveLength(1);
  expect(first.jobs[0]!.options).toEqual({ faceLimit: 300000, autoSize: true, texture: false });
  expect(first.jobs[0]!.decision?.faceTier).toBe(150000);
  expect(first.jobs[0]!.dimensions).toEqual({ width: 2, depth: 3, height: 1, unit: 'm', estimated: true });
  // 换种子重新生成 on the result card: an explicit confirm with the cost, then a new paid job with a seed.
  await cardMenu(page, result, '换种子重新生成…');
  const reseed = page.getByRole('dialog', { name: /^换种子重新生成：/ });
  await expect(reseed).toBeVisible();
  await expect(reseed.getByRole('note').first()).toHaveText('上次参数：精细 · 30 万面 · 真实尺度 · 20 credits');
  await expect(reseed.getByRole('status')).toHaveText('将发送：精细 · 30 万面 · 真实尺度 · 新种子 · 20 credits（已改自模型判断）');
  await reseed.getByRole('button', { name: '生成（20 credits）', exact: true }).click();
  await expect(reseed).toHaveCount(0);
  await expect(page.locator('.design-generation-card .generation-params')).toHaveText('精细 · 30 万面 · 真实尺度 · 新种子 · 20 credits');
  await expect.poll(async () => ((await (await page.request.get(`/api/v1/projects/${projectId}/model-generations`)).json()) as { jobs: { state: string }[] }).jobs.length).toBe(2);
  const second = (await (await page.request.get(`/api/v1/projects/${projectId}/model-generations`)).json()) as { jobs: { jobId: string; options: { seed?: number; faceLimit?: number } }[] };
  const newer = second.jobs.find(job => job.jobId !== first.jobs[0]!.jobId)!;
  expect(Number.isInteger(newer.options.seed)).toBe(true); expect(newer.options.faceLimit).toBe(300000);
  await expect(page.locator('.design-resource-card').filter({ hasText: 'entrance · 三维模型.glb' })).toHaveCount(2, { timeout: 30_000 });
});

test('a placeholder appears at once, survives a reload and is replaced in place by the model card with the link saved by the service', async ({ page }) => {
  await openScenarioProject(page, 'Tripo placeholder');
  await uploadThroughBrowser(page, 'slow-facade.png', 'image/png', png(FAKE_TRIPO_SLOW_MARKER));
  const source = page.locator('.design-resource-card').filter({ hasText: 'slow-facade.png' });
  await expect(source).toBeVisible();
  await generate(page, source);
  const placeholder = page.locator('.design-generation-card');
  await expect(placeholder).toHaveCount(1);
  await expect(placeholder).toContainText('正在生成三维模型…');
  await expect(placeholder).toContainText('提交后无法取消');
  await expect(placeholder.locator('.generation-params')).toHaveText('组件 · 15 万面 · 真实尺度 · 20 credits');
  await expect(page.getByRole('button', { name: '连线用途：迭代自（生成中），编辑' })).toHaveCount(1);
  const sourceBox = (await source.boundingBox())!, placeholderBox = (await placeholder.boundingBox())!;
  expect(placeholderBox.x).toBeGreaterThan(sourceBox.x + sourceBox.width - 1);
  expect(Math.abs(placeholderBox.y - sourceBox.y)).toBeLessThan(2);
  // The placeholder comes from the service job list, not from this tab: a reload keeps it.
  await page.reload();
  await expect(page.locator('.design-generation-card')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator('.design-generation-card')).toContainText(/排队中|生成中/);
  // The fake provider finishes; without another reload the model card takes the placeholder's place, linked back.
  const result = page.locator('.design-resource-card').filter({ hasText: 'slow-facade · 三维模型.glb' });
  await expect(result).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.design-generation-card')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '连线用途：迭代自，编辑' })).toHaveCount(1);
  const resultBox = (await result.boundingBox())!;
  expect(Math.abs(resultBox.x - placeholderBox.x)).toBeLessThan(2); expect(Math.abs(resultBox.y - placeholderBox.y)).toBeLessThan(2);
  // The service saved the link and the placement once, with the job.
  const projectId = await currentProjectId(page);
  const list = await (await page.request.get(`/api/v1/projects/${projectId}/model-generations`)).json() as { jobs: { jobId: string; state: string; placement?: { state: string; relationId?: string } }[] };
  expect(list.jobs[0]!.state).toBe('succeeded');
  expect(list.jobs[0]!.placement).toMatchObject({ state: 'placed', relationId: `model-generation-${list.jobs[0]!.jobId}` });
});

test('a provider refusal is shown on the source card and no result card is placed', async ({ page }) => {
  await openScenarioProject(page, 'Tripo refusal');
  await uploadThroughBrowser(page, 'refused.png', 'image/png', png(FAKE_TRIPO_REFUSE_MARKER));
  const source = page.locator('.design-resource-card').filter({ hasText: 'refused.png' });
  await generate(page, source);
  await expect(source.getByRole('alert')).toHaveText('三维生成：内容未通过 Tripo 审核', { timeout: 20_000 });
  await expect(page.locator('.design-resource-card').filter({ hasText: '三维模型.glb' })).toHaveCount(0);
  // The placeholder shows the reason with 重试 / 移除; 移除 takes it off the canvas (for every device).
  const placeholder = page.locator('.design-generation-card');
  await expect(placeholder.getByRole('alert')).toContainText('内容未通过 Tripo 审核');
  await expect(placeholder.getByRole('button', { name: '重试' })).toBeVisible();
  await placeholder.getByRole('button', { name: '移除' }).click();
  await expect(placeholder).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.design-resource-card').filter({ hasText: 'refused.png' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.design-generation-card')).toHaveCount(0);
});
