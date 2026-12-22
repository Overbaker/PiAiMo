// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { canvasMenu, openScenarioProject, currentProjectId, submitIntent, projectArtifacts, signIn, selectCard } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';
test.skip(process.env.AIMO_DEVICE_E2E !== '1', 'Requires the isolated opt-in Connector fixture.');

const fixture = { name: 'device-only.3dm', mimeType: 'application/octet-stream', buffer: Buffer.alloc(32 * 1024, 49) };
const card = (page: Page) => page.locator('.design-resource-card').filter({ hasText: fixture.name }).last();
/** The draft's transfer, source, sync and remove actions: in the details panel of the selected card. */
async function controls(page: Page) { await selectCard(card(page)); return page.getByRole('region', { name: `${fixture.name} 本机资料操作`, exact: true }); }
async function stage(page: Page, file = fixture): Promise<void> {
  await canvasMenu(page, '从资料库添加…');
  const library = page.getByRole('complementary', { name: '项目资料库' }), button = library.getByRole('button', { name: '添加资料', exact: true });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]); await chooser.setFiles(file); await expect(button).toBeEnabled(); await library.getByRole('button', { name: '关闭资料库', exact: true }).click();
}
async function delayMetadataCompletion(page: Page): Promise<void> {
  await page.evaluate(() => {
    const prototype = IDBTransaction.prototype, descriptor = Object.getOwnPropertyDescriptor(prototype, 'oncomplete')!;
    (window as any).restoreMetadataCompletion = () => Object.defineProperty(prototype, 'oncomplete', descriptor);
    Object.defineProperty(prototype, 'oncomplete', { ...descriptor, set(this: IDBTransaction, handler: ((event: Event) => void) | null) { const transaction = this; descriptor.set!.call(this, handler && this.mode === 'readwrite' ? function (event: Event) { setTimeout(() => handler.call(transaction, event), 500); } : handler); } });
  });
}

test('real browser transfers device-only bytes and freezes a retained same-device task input', async ({ page }, info) => {
  await openScenarioProject(page, 'Device-only browser task'); await stage(page);
  let cloudOriginalBytes = 0, localOriginalBytes = 0; const observations: Promise<void>[] = [];
  page.on('request', request => { if (request.method() === 'PUT') observations.push(request.allHeaders().then(headers => { const size = Number(headers['content-length'] ?? 0); if (/\/api\/v1\/uploads\//.test(request.url())) cloudOriginalBytes += size; if (/\/v1\/transfers\//.test(request.url())) localOriginalBytes += size; })); });
  await (await controls(page)).getByRole('button', { name: '传到 本机文件验收电脑', exact: true }).click(); await expect(card(page)).toContainText('设计电脑已保存');
  await page.evaluate(async () => { const database = await new Promise<IDBDatabase>(resolve => { const value = indexedDB.open('aimo-local-drafts'); value.onsuccess = () => resolve(value.result); }); const transaction = database.transaction('blobs', 'readwrite'); transaction.objectStore('blobs').clear(); await new Promise<void>(resolve => { transaction.oncomplete = () => resolve(); }); database.close(); });
  await page.reload(); await expect(card(page)).toContainText('需重新选择');
  await delayMetadataCompletion(page);
  await (await controls(page)).getByLabel(fixture.name + ' 使用设计电脑原件').selectOption({ label: '本机模型文档' });
  const accepted = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
  await submitIntent(page, '[E2E:preview-hold] Use the retained device original'); const response = await accepted; expect(response.status()).toBe(200);
  const action = response.request().postDataJSON(), receipt = await response.json(); expect(action.intent.inputArtifactRefs).toHaveLength(0); expect(action.intent.inputDeviceFileRefs).toHaveLength(1); expect(action.intent.deviceInputLeaseId).toBeTruthy();
  await page.evaluate(() => (window as any).restoreMetadataCompletion());
  expect(action.intent.selectedTarget.deviceId).toBe(action.intent.inputDeviceFileRefs[0].deviceId); await Promise.all(observations); expect(cloudOriginalBytes).toBe(0); expect(localOriginalBytes).toBe(fixture.buffer.length);
  const ref = action.intent.inputDeviceFileRefs[0]; expect(ref.contentHash).toBe('sha256:' + createHash('sha256').update(fixture.buffer).digest('hex'));
  const api = page.context().request, projectId = await currentProjectId(page);
  expect(await projectArtifacts(page)).toHaveLength(0); await page.close();
  const run = await (await api.get(`/api/v1/runs/${receipt.receipt.runId}`)).json(); expect(run.frozenDeviceFileRefs).toEqual([ref]);
  const runtime = JSON.parse(readFileSync(resolve('.aimo-build/local-draft-device-runtime.json'), 'utf8')), database = new DatabaseSync(join(runtime.directory, 'transfers.sqlite'), { readOnly: true });
  try {
    const row = JSON.parse((database.prepare('SELECT record FROM transfers WHERE id=?').get(ref.fileId) as { record: string }).record); expect(row.state).toBe('registered'); expect(readFileSync(join(runtime.directory, row.filename))).toEqual(fixture.buffer);
    const lease = JSON.parse((database.prepare('SELECT record FROM local_file_leases WHERE id=?').get(action.intent.deviceInputLeaseId) as { record: string }).record); expect(lease.state).toBe('pinned'); expect(lease.payload.fileRefs).toEqual([ref]);
  } finally { database.close(); }
  await info.attach('device-only-transfer.json', { body: JSON.stringify({ cloudOriginalBytes, localOriginalBytes, projectId, taskAccepted: true, immutableDeviceInputCount: run.frozenDeviceFileRefs.length, durableConnectorPin: true }), contentType: 'application/json' });
});

test('forged endpoint proof sends no original bytes and explicit Cloud fallback retains the browser file', async ({ page }) => {
  await openScenarioProject(page, 'Device proof fallback'); await stage(page);
  let localPuts = 0, cloudPuts = 0;
  page.on('request', request => { if (request.method() !== 'PUT') return; if (/\/v1\/transfers\//.test(request.url())) localPuts++; if (/\/api\/v1\/uploads\//.test(request.url())) cloudPuts++; });
  await page.route('**/v1/transfers/*/proof', async route => { const response = await route.fetch(); const body = await response.json(); await route.fulfill({ response, json: { ...body, proof: '0'.repeat(64) } }); });
  await (await controls(page)).getByRole('button', { name: '传到 本机文件验收电脑', exact: true }).click(); await expect(page.getByRole('alert').first()).toContainText(/proof|身份|端点|selected Connector/); expect(localPuts).toBe(0); expect(cloudPuts).toBe(0);
  await (await controls(page)).getByRole('button', { name: '同步到云端', exact: true }).click(); await expect.poll(async () => (await projectArtifacts(page)).length).toBe(1); expect(localPuts).toBe(0); expect(cloudPuts).toBe(1);
});

test('rapid remove then send waits for IndexedDB removal and excludes the removed device reference', async ({ page }) => {
  await openScenarioProject(page, 'Rapid device removal'); await stage(page);
  await (await controls(page)).getByRole('button', { name: '传到 本机文件验收电脑', exact: true }).click(); await expect(card(page)).toContainText('设计电脑已保存');
  await (await controls(page)).getByLabel(fixture.name + ' 使用设计电脑原件').selectOption({ label: '本机模型文档' }); await expect(page.getByRole('list', { name: '本轮引用' })).toContainText(fixture.name);
  await delayMetadataCompletion(page);
  await (await controls(page)).getByRole('button', { name: '移除本机资料', exact: true }).click();
  const accepted = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
  await submitIntent(page, '[E2E:no-file] The unused reference was removed'); const response = await accepted; expect(response.status()).toBe(200);
  const action = response.request().postDataJSON(); expect(action.intent.inputArtifactRefs).toHaveLength(0); expect(action.intent.inputDeviceFileRefs ?? []).toHaveLength(0); await expect(card(page)).toHaveCount(0);
  await page.evaluate(() => (window as any).restoreMetadataCompletion()); expect(await projectArtifacts(page)).toHaveLength(0);
});

test('logout revokes active previews and another authenticated account cannot restore retained drafts', async ({ page }) => {
  await page.addInitScript(() => { const revoke = URL.revokeObjectURL; (window as any).revokedUrls = []; URL.revokeObjectURL = function (url: string) { (window as any).revokedUrls.push(url); revoke.call(this, url); }; });
  await openScenarioProject(page, 'Private local draft'); const originalUrl = page.url();
  await stage(page, { name: 'private-local.png', mimeType: 'image/png', buffer: scenarioPng('reference') });
  const preview = page.locator('.design-resource-card').filter({ hasText: 'private-local.png' }).locator('img'); await expect(preview).toBeVisible(); const imageUrl = await preview.getAttribute('src');
  await page.getByRole('button', { name: '返回项目列表', exact: true }).click(); await expect(page.getByRole('heading', { name: 'AiMo 可以如何帮你？' })).toBeVisible();
  expect(await page.evaluate(url => (window as any).revokedUrls.includes(url), imageUrl)).toBe(true);
  await page.getByRole('button', { name: '退出', exact: true }).click(); await signIn(page, 'other', 'test-only-other-credential');
  await page.getByRole('button', { name: '＋ 新建项目', exact: true }).click(); await page.getByLabel('项目名称', { exact: true }).fill('Other owner project'); await page.getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.getByRole('region', { name: '分层设计画布' })).toBeVisible(); await expect(page.getByText('private-local.png')).toHaveCount(0);
  await page.getByRole('button', { name: '返回项目列表', exact: true }).click(); await page.getByRole('button', { name: '退出', exact: true }).click(); await signIn(page);
  await page.goto(originalUrl); await expect(page.locator('.design-resource-card').filter({ hasText: 'private-local.png' }).locator('img')).toBeVisible(); expect(await projectArtifacts(page)).toHaveLength(0);
});
