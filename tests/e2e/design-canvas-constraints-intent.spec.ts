// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test as base, expect, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { AiMoSessionService } from '../../apps/cloud/src/sessions.js';
import { CloudHttp } from '../../apps/cloud/src/http.js';
import { credentialHash } from '../../apps/cloud/src/auth.js';
import { startBrowserDurable } from './durable-harness.js';
import { cardMenu, nameMark, projectArtifacts, settledTurns, signIn, submitIntent, uploadThroughBrowser, useAsInput } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';

// Isolated service, real HTTP and persistence, deterministic judge port. Requires the intent-cloud lane.
const test = base.extend<{}, { intentServer: { origin: string; service: AiMoSessionService; advise(persistent: boolean): void } }>({
  intentServer: [async ({}, use) => {
    const reservation = createServer(); await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
    const port = (reservation.address() as { port: number }).port; await new Promise<void>(resolve => reservation.close(() => resolve()));
    const origin = `http://127.0.0.1:${port}`, directory = mkdtempSync(join(tmpdir(), 'aimo-intent-e2e-'));
    let persistentAdvice = true;
    const intentScopeGate = async () => persistentAdvice ? JSON.stringify({ scope: 'persistent', confidence: .96, reason: '这是贯穿方案的设计意图' }) : undefined;
    const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: origin, taskProgress: true,
      intentScopeGate,
      piFactory: { history: () => [], async open() { throw Error('Legacy browser execution is forbidden'); } },
      accounts: [{ principalId: 'browser-test-designer', accountName: 'designer', displayName: 'Intent acceptance', credentialHash: credentialHash('test-only-browser-credential') }],
    });
    const harness = await startBrowserDurable(service, directory, origin, true);
    const server = new CloudHttp(service, { durable: harness.durable, publicUrl: origin, webRoot: resolve('apps/web/dist'), designWorkflows: true });
    const advise = (persistent: boolean) => {
      persistentAdvice = persistent;
      service.intentScope.configure(intentScopeGate);
    };
    advise(true); await server.listen(port);
    try { await use({ origin, service, advise }); }
    finally { await harness.close(); await server.close(); rmSync(directory, { recursive: true, force: true }); }
  }, { scope: 'worker' }],
  baseURL: async ({ intentServer }, use) => { await use(intentServer.origin); },
});

async function project(page: Page, name: string): Promise<void> {
  await page.goto('/'); await signIn(page);
  await page.getByRole('button', { name: '＋ 新建项目', exact: true }).click();
  await page.getByLabel('项目名称', { exact: true }).fill(name); await page.getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.getByLabel('当前任务区')).toHaveValue(/.+/);
}

/** 14.6: a copied image region → real suggestion port → badge → scripted AI judgment → descendant review. */
test('image-region intent receives persistent advice; an AI judgment becomes stale after a descendant result', async ({ page, intentServer }) => {
  intentServer.advise(true); await project(page, 'Persistent image intent');
  const picture = await uploadThroughBrowser(page, 'rhythm-reference.png', 'image/png', scenarioPng('reference'));
  const imageCard = page.locator('.design-resource-card').filter({ hasText: 'rhythm-reference.png' });
  await cardMenu(page, imageCard, '标注修改位置');
  const box = await imageCard.locator('img').boundingBox(); expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width * .2, box!.y + box!.height * .2); await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * .7, box!.y + box!.height * .7, { steps: 5 }); await page.mouse.up();
  await nameMark(imageCard, '保持立面竖向节奏', '区域标注内容');
  await imageCard.locator('.annotation-pin').first().click();
  await page.locator('.mark-actions-popover').getByRole('button', { name: '设为约束', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '设为约束', exact: true });
  await expect(dialog.getByRole('status')).toHaveText('AI 建议：持久 · 这是贯穿方案的设计意图');
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill('立面节奏');
  await expect(dialog.getByRole('radio', { name: '持久', exact: true })).toBeChecked();
  await dialog.getByRole('button', { name: '设为约束', exact: true }).click(); await expect(dialog).toHaveCount(0);
  const badge = imageCard.locator('.constraint-badge');
  await expect(badge).toHaveClass(/is-intent/); await expect(badge).toContainText('立面节奏 保持立面竖向节奏 · 未验证');
  const head = (await projectArtifacts(page)).find(value => value.mediaType === 'application/vnd.aimo.anchor+json')!;
  const parentAnchorRef = { artifactId: head.artifactId, version: head.version }, content = JSON.parse(readFileSync(intentServer.service.artifacts.path(parentAnchorRef), 'utf8'));
  expect(content.target).toMatchObject({ type: 'artifact.region', artifactRef: { artifactId: picture.artifactId, version: picture.version }, pageId: 'page-1' });
  expect(content.target.box.w).toBeGreaterThan(0); expect(content).not.toHaveProperty('scope');
  // The scripted model invokes the real tool in an admitted run, judging an actual result artifact.
  await useAsInput(page, imageCard);
  await submitIntent(page, '[E2E:intent-observation] ' + JSON.stringify({ parentAnchorRef }));
  await settledTurns(page, 1, page.locator('.design-resource-card.kind-task'));
  await page.reload(); await expect(badge).toContainText('立面节奏 保持立面竖向节奏 · 满足');
  const artifacts = await projectArtifacts(page), judged = artifacts.find(value => value.name === 'E2E-intent-judgment.svg')!;
  expect(judged.sourceRunId).toBeTruthy();
  const observedArtifact = artifacts.find(value => value.mediaType === head.mediaType && value.artifactId !== head.artifactId)!;
  const observed = JSON.parse(readFileSync(intentServer.service.artifacts.path(observedArtifact), 'utf8'));
  expect(observed.parentAnchorRef).toEqual(parentAnchorRef);
  expect(observed.state).toMatchObject({ status: 'observed', value: true, sourceRunId: judged.sourceRunId, confidence: .95, evidenceRefs: [{ kind: 'artifact', artifactRef: { artifactId: judged.artifactId, version: judged.version } }] });
  expect(observed.authors).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'agent', runId: judged.sourceRunId })]));
  await useAsInput(page, page.locator('.design-resource-card').filter({ hasText: 'E2E-intent-judgment.svg' }));
  await submitIntent(page, '[E2E:report] 保持竖向节奏并生成下一版立面');
  await settledTurns(page, 2, page.locator('.design-resource-card.kind-task'));
  await expect(badge).toHaveClass(/is-stale/); await expect(badge).toContainText('待复核');
  const descendants = (await projectArtifacts(page)).filter(value => value.parentRefs.some(ref => ref.artifactId === judged.artifactId && ref.version === judged.version));
  expect(descendants.length).toBeGreaterThan(0);
  await badge.hover(); await expect(badge.locator('.constraint-badge-detail')).toContainText('依据已变 · 第 2 轮');
});

test('unavailable judge defaults to turn; selected text and its reference freeze into the next run without an anchor', async ({ page, intentServer }) => {
  intentServer.advise(false); await project(page, 'Turn text intent');
  const brief = await uploadThroughBrowser(page, 'intent-brief.md', 'text/markdown', Buffer.from('任务书\n\n首层退台不小于三米，保留入口广场。'));
  const textCard = page.locator('.design-resource-card').filter({ hasText: 'intent-brief.md' });
  await expect(textCard).toContainText('首层退台不小于三米');
  // The form also permits entering an excerpt if a browser/React Flow gesture clears the DOM selection.
  await cardMenu(page, textCard, '设为约束');
  const dialog = page.getByRole('dialog', { name: '设为约束', exact: true });
  await dialog.getByRole('combobox', { name: '目标', exact: true }).selectOption({ label: '文字选段' });
  await dialog.getByRole('textbox', { name: '文字摘录', exact: true }).fill('首层退台不小于三米');
  await dialog.getByRole('textbox', { name: '要求', exact: true }).fill('本轮检查首层退台');
  await expect(dialog.getByRole('status')).toHaveText('仅本轮（默认）');
  await dialog.getByRole('button', { name: '送入对话坞', exact: true }).click(); await expect(dialog).toHaveCount(0);
  await expect(page.locator('.aimo-dock-textarea')).toHaveValue('按「首层退台不小于三米」：本轮检查首层退台');
  expect((await projectArtifacts(page)).filter(value => value.mediaType === 'application/vnd.aimo.anchor+json')).toHaveLength(0);
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const draft = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  expect(draft.draft.references).toEqual(expect.arrayContaining([expect.objectContaining({ artifactRef: { artifactId: brief.artifactId, version: brief.version } })]));
  await submitIntent(page, '[E2E:no-file] 按「首层退台不小于三米」：本轮检查首层退台');
  await settledTurns(page, 1, page.locator('.design-resource-card.kind-task'));
  const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  const run = await (await page.request.get(`/api/v1/runs/${area.runRefs[0]}`)).json();
  expect(run.frozenInput.inputArtifactRefs).toContainEqual({ artifactId: brief.artifactId, version: brief.version });
  expect(run.frozenInput.intent).toContain('首层退台不小于三米');
  expect((await projectArtifacts(page)).filter(value => value.mediaType === 'application/vnd.aimo.anchor+json')).toHaveLength(0);
});
