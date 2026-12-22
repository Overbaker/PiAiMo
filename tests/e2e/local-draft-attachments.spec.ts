// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect, type Page } from '@playwright/test';
import { canvasMenu, openScenarioProject, currentProjectId, submitIntent, useAsInput, cardMenu, projectArtifacts, selectCard } from './workflow-helpers.js';
import { openDockReferences, twoPagePdf } from './canvas-helpers.js';
import { scenarioPng } from './scenario-assets.js';
import { createHash } from 'node:crypto';

const fixtures = [{ name: 'baseline.png', mimeType: 'image/png', buffer: scenarioPng('reference') }, { name: 'baseline.pdf', mimeType: 'application/pdf', buffer: twoPagePdf() }, { name: 'baseline.3dm', mimeType: 'application/octet-stream', buffer: Buffer.alloc(4 * 1024 * 1024, 23) }];
const card = (page: Page, name: string) => page.locator('.design-resource-card').filter({ hasText: name }).last();
/** Grouping preserves canvas coordinates; selecting a card may pan the view clear of its details panel. */
async function canvasPosition(target: ReturnType<typeof card>): Promise<{ x: number; y: number }> {
  return target.evaluate(element => {
    const flow = element.closest('.react-flow')!, bounds = flow.getBoundingClientRect(), box = element.getBoundingClientRect();
    const matrix = new DOMMatrixReadOnly(getComputedStyle(flow.querySelector('.react-flow__viewport')!).transform);
    return { x: (box.left - bounds.left - matrix.e) / matrix.a, y: (box.top - bounds.top - matrix.f) / matrix.d };
  });
}

/** A local draft's sync, export and remove actions: in the details panel of the selected card. */
async function controls(page: Page, name: string) { await selectCard(card(page, name)); return page.getByRole('region', { name: `${name} 本机资料操作`, exact: true }); }

async function addFiles(page: Page, files = fixtures): Promise<void> {
  const library = page.getByRole('complementary', { name: '项目资料库' });
  if (!await library.isVisible()) await canvasMenu(page, '从资料库添加…');
  const button = library.getByRole('button', { name: '添加资料', exact: true });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]); await chooser.setFiles(files);
  await expect(button).toBeEnabled();
  // Completion is the staged row, including quota failures; the transient notice may expire.
  for (const file of files) await expect(library.locator('.design-library-resource').filter({ hasText: file.name })).toBeVisible();
  await library.getByRole('button', { name: '关闭资料库', exact: true }).click();
}

async function records(page: Page): Promise<any[]> {
  return page.evaluate(async () => { const database = await new Promise<IDBDatabase>((resolve, reject) => { const value = indexedDB.open('aimo-local-drafts'); value.onsuccess = () => resolve(value.result); value.onerror = () => reject(value.error); }); try { return await new Promise<any[]>((resolve, reject) => { const value = database.transaction('drafts').objectStore('drafts').getAll(); value.onsuccess = () => resolve(value.result.map(value => value.record)); value.onerror = () => reject(value.error); }); } finally { database.close(); } });
}

test('default local selection restores previews and submits only selected originals', async ({ page, browser }, info) => {
  await openScenarioProject(page, 'Local candidate measurement');
  const cdp = await page.context().newCDPSession(page); await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 50, downloadThroughput: 1_250_000, uploadThroughput: 625_000 });
  let uploaded = 0, previewRequests = 0; const observations: Promise<void>[] = [];
  page.on('request', request => { if (request.method() === 'PUT' && /\/uploads\/[^/]+\/content/.test(request.url())) observations.push(request.allHeaders().then(headers => { uploaded += Number(headers['content-length'] ?? 0); })); if (/\/artifact-content\//.test(request.url())) previewRequests++; });
  const measurements: unknown[] = [];
  for (const fixture of fixtures) { const start = Date.now(); await addFiles(page, [fixture]); await expect(card(page, fixture.name)).toBeVisible(); let previewMs: number | undefined; if (fixture.mimeType !== 'application/octet-stream') { await expect(card(page, fixture.name).locator('img')).toBeVisible(); previewMs = Date.now() - start; } measurements.push({ name: fixture.name, bytes: fixture.buffer.length, firstCardMs: Date.now() - start, previewMs, heap: await cdp.send('Runtime.getHeapUsage') }); }
  await Promise.all(observations); expect(uploaded).toBe(0); expect(await projectArtifacts(page)).toHaveLength(0);
  const identities = (await records(page)).map(value => value.draftId);
  await page.reload(); await expect(card(page, fixtures[0]!.name).locator('img')).toBeVisible(); expect((await records(page)).map(value => value.draftId)).toEqual(identities); expect(uploaded).toBe(0);
  await cardMenu(page, card(page, 'baseline.pdf'), '下一页'); await expect(card(page, 'baseline.pdf').locator('.card-preview-page-pill')).toHaveText('2 / 2');
  await useAsInput(page, card(page, 'baseline.png')); await useAsInput(page, card(page, 'baseline.pdf'));
  const accepted = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
  const submitStart = Date.now(); await submitIntent(page, 'Use the two selected references'); const response = await accepted; expect(response.status()).toBe(200);
  const receipt = await response.json(), request = response.request().postDataJSON(); expect(request.intent.inputArtifactRefs).toHaveLength(2);
  // PDF sync also publishes the extracted text, with lineage to the exact original. Account for it separately.
  const artifactsAfterSync = await projectArtifacts(page), pdf = artifactsAfterSync.find(value => value.name === 'baseline.pdf')!;
  const sibling = artifactsAfterSync.find(value => value.name === 'baseline.pdf.txt')!, textBytes = Buffer.from('Page One\n\nPage Two');
  expect(artifactsAfterSync.map(value => value.name).sort()).toEqual(['baseline.pdf', 'baseline.pdf.txt', 'baseline.png']);
  expect(sibling.parentRefs).toEqual([{ artifactId: pdf.artifactId, version: pdf.version }]); expect(sibling.size).toBe(textBytes.length);
  await Promise.all(observations); expect(uploaded).toBe(fixtures[0]!.buffer.length + fixtures[1]!.buffer.length + textBytes.length);
  await expect(card(page, 'baseline.3dm')).toContainText('仅本机');
  // Inputs remain independently cloud-readable after the browser that owned them closes.
  const run = await (await page.request.get(`/api/v1/runs/${receipt.receipt.runId}`)).json(); expect(run.frozenInputRefs).toHaveLength(2);
  const report = { browser: browser.version(), network: { latencyMs: 50, downloadBytesPerSecond: 1_250_000, uploadBytesPerSecond: 625_000 }, originalBytesBeforeDemand: 0, totalBytesUploaded: uploaded, derivedTextBytesUploaded: textBytes.length, originalBytesUploaded: uploaded - textBytes.length, selectedOriginalBytes: fixtures[0]!.buffer.length + fixtures[1]!.buffer.length, previewRequests, submissionWaitMs: Date.now() - submitStart, measurements };
  await info.attach('local-draft-candidate.json', { body: JSON.stringify(report, null, 2), contentType: 'application/json' }); console.log(JSON.stringify(report));
  const api = page.context().request, session = await (await api.get('/api/v1/auth/session')).json(), artifacts = await projectArtifacts(page);
  await page.close();
  expect((await (await api.get(`/api/v1/runs/${receipt.receipt.runId}`)).json()).frozenInputRefs).toHaveLength(2);
  for (const artifact of artifacts) {
    const ticket = await (await api.post(`/api/v1/artifacts/${artifact.artifactId}/download-ticket`, { headers: { 'X-CSRF-Token': session.csrfToken }, data: { version: artifact.version, purpose: 'download' } })).json();
    expect(await (await api.get(ticket.downloadUrl)).body()).toEqual(artifact.name === 'baseline.pdf.txt' ? textBytes : fixtures.find(value => value.name === artifact.name)!.buffer);
  }
});

test('saving the viewport during original upload preserves preparation and admits the selected input once', async ({ page }) => {
  await openScenarioProject(page, 'Pan during preparation');
  await addFiles(page, [fixtures[0]!]); await useAsInput(page, card(page, 'baseline.png'));
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; }), uploading = new Promise<void>(resolve => { entered = resolve; });
  await page.route('**/api/v1/uploads/*/content', async route => { entered(); await held; await route.continue(); });
  const accepted = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
  await submitIntent(page, '[E2E:no-file] Read the reference while I adjust the view');
  try {
    await uploading;
    const saved = page.waitForResponse(response => response.request().method() === 'PATCH' && /\/task-areas\/[^/]+$/.test(response.url()));
    await page.locator('.react-flow__controls-fitview').click(); expect((await saved).ok()).toBe(true);
    await expect(page.locator('.local-draft-preparation')).toBeVisible();
    expect(await projectArtifacts(page)).toHaveLength(0);
  } finally { release(); }
  const receipt = await accepted; expect(receipt.ok()).toBe(true);
  expect(receipt.request().postDataJSON().intent.inputArtifactRefs).toHaveLength(1);
  const area = await (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`)).json();
  expect(area.runRefs).toHaveLength(1); expect(await projectArtifacts(page)).toHaveLength(1);
});

test('explicit synchronization recovers a lost completion response without duplicate artifacts', async ({ page }) => {
  await openScenarioProject(page, 'Lost attachment response'); await addFiles(page, [fixtures[0]!]);
  let lost = false, puts = 0; page.on('request', request => { if (request.method() === 'PUT') puts++; });
  await page.route('**/api/v1/uploads/*/complete', async route => { if (lost) { await route.continue(); return; } lost = true; await route.fetch(); await route.abort('failed'); });
  await (await controls(page, 'baseline.png')).getByRole('button', { name: '同步到云端', exact: true }).click(); await expect(card(page, 'baseline.png')).toContainText('同步失败');
  await (await controls(page, 'baseline.png')).getByRole('button', { name: '重试同步', exact: true }).click();
  await expect.poll(async () => (await projectArtifacts(page)).length).toBe(1); await expect(page.locator('.design-save-state')).toHaveText(/^(已保存|云端已保存 · 有本机资料)$/); expect(puts).toBe(1);
});

test('quota failure stays unsaved; recovery writes original Blob and restores missing bytes honestly', async ({ page }) => {
  await openScenarioProject(page, 'Draft quota failure');
  await page.evaluate(() => { const original = IDBObjectStore.prototype.put; (window as any).restoreDraftWrites = () => { IDBObjectStore.prototype.put = original; }; IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) { if (this.name === 'blobs') throw new DOMException('test quota exhausted', 'QuotaExceededError'); return original.apply(this, args); }; });
  await addFiles(page, [fixtures[0]!]); await expect(card(page, 'baseline.png')).toContainText('未保存'); expect(await projectArtifacts(page)).toHaveLength(0);
  await page.evaluate(() => (window as any).restoreDraftWrites()); await useAsInput(page, card(page, 'baseline.png')); await expect(card(page, 'baseline.png')).toContainText('仅本机');
  await page.reload(); await expect(card(page, 'baseline.png').locator('img')).toBeVisible();
  await page.evaluate(async () => { const db = await new Promise<IDBDatabase>(resolve => { const value = indexedDB.open('aimo-local-drafts'); value.onsuccess = () => resolve(value.result); }); const tx = db.transaction('blobs', 'readwrite'); tx.objectStore('blobs').clear(); await new Promise<void>(resolve => { tx.oncomplete = () => resolve(); }); db.close(); });
  await page.reload(); await expect(card(page, 'baseline.png')).toContainText('需重新选择'); expect(await projectArtifacts(page)).toHaveLength(0);
});

test('disable staging preserves local originals for export and explicit sync; cleanup preserves unsynced work', async ({ page }) => {
  await openScenarioProject(page, 'Draft downgrade'); await addFiles(page, [fixtures[0]!]);
  await page.evaluate(() => localStorage.setItem('aimo.localDraftAttachments', '0')); await page.reload(); await expect(card(page, 'baseline.png')).toContainText('仅本机');
  const download = page.waitForEvent('download'); await (await controls(page, 'baseline.png')).getByRole('button', { name: '导出本机原件', exact: true }).click(); expect((await download).suggestedFilename()).toBe('baseline.png');
  await canvasMenu(page, '从资料库添加…'); await page.getByRole('button', { name: '清理已同步本机副本', exact: true }).click(); await page.getByRole('button', { name: '关闭资料库', exact: true }).click();
  await page.reload(); await expect(card(page, 'baseline.png').locator('img')).toBeVisible(); expect(await projectArtifacts(page)).toHaveLength(0);
  await (await controls(page, 'baseline.png')).getByRole('button', { name: '同步到云端', exact: true }).click(); await expect.poll(async () => (await projectArtifacts(page)).length).toBe(1);
});

test('offline failure and cancelling selection during preparation never admit Pi work', async ({ page }) => {
  await openScenarioProject(page, 'Draft blocked admission'); await addFiles(page, [fixtures[0]!]); await useAsInput(page, card(page, 'baseline.png'));
  let admissions = 0; page.on('request', request => { if (/\/task-areas\/[^/]+\/actions$/.test(request.url())) admissions++; });
  await page.route('**/api/v1/uploads/*/content', route => route.abort('internetdisconnected'));
  await submitIntent(page, 'Do not start without the original'); await expect(card(page, 'baseline.png')).toContainText('同步失败'); expect(admissions).toBe(0);
  await page.unroute('**/api/v1/uploads/*/content');
  let release!: () => void; const pause = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/uploads/*/content', async route => { await pause; await route.continue().catch(() => undefined); });
  await submitIntent(page, 'Do not submit a changed selection'); await expect(page.getByRole('button', { name: '取消准备', exact: true })).toBeVisible();
  await (await openDockReferences(page)).getByRole('button', { name: '移出引用：baseline.png', exact: true }).click(); release();
  await expect(page.getByRole('button', { name: '取消准备', exact: true })).toHaveCount(0); expect(admissions).toBe(0);
});

test('schema upgrade retains original bytes and scopes recovery to the authenticated account and project', async ({ page }) => {
  await openScenarioProject(page, 'Draft schema upgrade'); await addFiles(page, [fixtures[0]!]);
  const before = (await records(page))[0];
  await page.evaluate(async ({ record, png }) => {
    await new Promise<void>((resolve, reject) => { const value = indexedDB.deleteDatabase('aimo-local-drafts'); value.onsuccess = () => resolve(); value.onerror = () => reject(value.error); });
    const database = await new Promise<IDBDatabase>((resolve, reject) => { const value = indexedDB.open('aimo-local-drafts', 1); value.onupgradeneeded = () => { value.result.createObjectStore('drafts', { keyPath: 'key' }); value.result.createObjectStore('blobs', { keyPath: 'key' }); }; value.onsuccess = () => resolve(value.result); value.onerror = () => reject(value.error); });
    const transaction = database.transaction(['drafts', 'blobs'], 'readwrite'), key = JSON.stringify([record.principalId, record.projectId, record.draftId]);
    transaction.objectStore('drafts').put({ key, scope: JSON.stringify([record.principalId, record.projectId]), record }); transaction.objectStore('blobs').put({ key, blob: new Blob([new Uint8Array(png)], { type: 'image/png' }) });
    const other = { ...record, draftId: 'other-account', principalId: 'other-owner', name: 'other-owner-secret.png' };
    transaction.objectStore('drafts').put({ key: JSON.stringify([other.principalId, other.projectId, other.draftId]), scope: JSON.stringify([other.principalId, other.projectId]), record: other });
    await new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error); }); database.close();
  }, { record: before, png: [...fixtures[0]!.buffer] });
  await page.reload(); await expect(card(page, 'baseline.png').locator('img')).toBeVisible(); await expect(page.getByText('other-owner-secret.png')).toHaveCount(0);
  expect((await records(page)).find(value => value.draftId === before.draftId).contentHash).toBe(before.contentHash);
  const upgraded = await page.evaluate(async () => { const database = await new Promise<IDBDatabase>(resolve => { const value = indexedDB.open('aimo-local-drafts'); value.onsuccess = () => resolve(value.result); }); const result = { version: database.version, stores: [...database.objectStoreNames], indexes: [...database.transaction('drafts').objectStore('drafts').indexNames] }; database.close(); return result; });
  expect(upgraded.version).toBe(2); expect(upgraded.stores).toEqual(['blobs', 'drafts', 'journals', 'leases']); expect(upgraded.indexes).toContain('scope');
  const originalUrl = page.url(); await page.goto('/'); await expect(page.getByRole('heading', { name: 'AiMo 可以如何帮你？' })).toBeVisible();
  await openScenarioProject(page, 'Other project draft isolation'); await expect(card(page, 'baseline.png')).toHaveCount(0);
  await page.goto(originalUrl); await expect(card(page, 'baseline.png').locator('img')).toBeVisible();
});

test('two tabs share durable submission identity and recover an accepted response exactly once', async ({ page, context }) => {
  await openScenarioProject(page, 'Draft two tabs'); await addFiles(page, [fixtures[0]!]); await useAsInput(page, card(page, 'baseline.png'));
  const url = page.url(), peer = await context.newPage(); await peer.goto(url); await expect(card(peer, 'baseline.png')).toContainText('仅本机');
  let admits = 0, originalId: string | undefined, creator: Page | undefined; const submittedIds: string[] = [];
  let markLost!: () => void; const lost = new Promise<void>(resolve => { markLost = resolve; });
  await context.route('**/api/v1/task-areas/*/actions', async route => { admits++; submittedIds.push(route.request().postDataJSON().clientRequestId); if (originalId) { await route.continue(); return; } creator = route.request().frame().page(); originalId = route.request().postDataJSON().clientRequestId; await route.fetch(); await route.abort('failed'); markLost(); });
  let firstUpload!: () => void; const uploading = new Promise<void>(resolve => { firstUpload = resolve; });
  let releaseUpload!: () => void; const resume = new Promise<void>(resolve => { releaseUpload = resolve; });
  await page.route('**/api/v1/uploads/*/content', async route => { firstUpload(); await resume; await route.continue(); });
  const accepted = Promise.race([page, peer].map(tab => tab.waitForResponse(response => response.status() === 200 && /\/task-areas\/[^/]+\/actions$/.test(response.url()))));
  await submitIntent(page, 'One shared reference task'); await uploading; await submitIntent(peer, 'One shared reference task'); releaseUpload();
  await lost; await expect(creator!.getByRole('button', { name: /^(说|插话)$/ })).toBeEnabled(); await submitIntent(creator!, 'One shared reference task');
  const response = await accepted; expect(response.status()).toBe(200); expect(response.request().postDataJSON().clientRequestId).toBe(originalId); expect(admits).toBeGreaterThanOrEqual(2); expect(new Set(submittedIds).size).toBe(1);
  const project = await currentProjectId(peer), listing = await (await peer.request.get(`/api/v1/projects/${project}/task-areas`)).json();
  expect(listing.areas.flatMap((area: any) => area.runRefs)).toHaveLength(1); expect(await projectArtifacts(peer)).toHaveLength(1); await peer.close();
});

test('near-limit original hashes without upload and image URLs are revoked on removal and leaving the canvas', async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => { const original = URL.revokeObjectURL; (window as any).revokedDraftUrls = []; URL.revokeObjectURL = function (url: string) { (window as any).revokedDraftUrls.push(url); original.call(this, url); }; });
  await openScenarioProject(page, 'Draft bounded memory'); await addFiles(page, [fixtures[0]!]); await expect(card(page, 'baseline.png').locator('img')).toBeVisible();
  const url = await card(page, 'baseline.png').locator('img').getAttribute('src');
  await (await controls(page, 'baseline.png')).getByRole('button', { name: '移除本机资料', exact: true }).click(); await expect(card(page, 'baseline.png')).toHaveCount(0); expect(await page.evaluate(value => (window as any).revokedDraftUrls.includes(value), url)).toBe(true);
  let uploadRequests = 0; page.on('request', request => { if (request.method() === 'PUT') uploadRequests++; });
  const cdp = await page.context().newCDPSession(page), samples: any[] = []; const timer = setInterval(() => { void cdp.send('Runtime.getHeapUsage').then(value => samples.push(value)); }, 250);
  try {
    await page.evaluate(() => { const chunk = new Uint8Array(1024 * 1024).fill(37), file = new File(Array.from({ length: 127 }, () => chunk), 'near-limit.3dm', { type: 'application/octet-stream' }); const data = new DataTransfer(); data.items.add(file); const surface = document.querySelector('.design-flow-surface')!, box = surface.getBoundingClientRect(); surface.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 })); });
    await expect(card(page, 'near-limit.3dm')).toContainText('127.0 MB');
    await expect.poll(async () => (await records(page)).find(value => value.name === 'near-limit.3dm')?.contentHash, { timeout: 40_000 }).toMatch(/^sha256:/);
    const independent = createHash('sha256'), chunk = Buffer.alloc(1024 * 1024, 37); for (let index = 0; index < 127; index++) independent.update(chunk);
    expect((await records(page)).find(value => value.name === 'near-limit.3dm').contentHash).toBe('sha256:' + independent.digest('hex')); expect(uploadRequests).toBe(0);
    const report = { originalBytes: 127 * 1024 * 1024, originalUploadRequests: uploadRequests, sampleCount: samples.length, observedMainHeapPeakBytes: Math.max(...samples.map(value => value.usedSize)), observedMainBackingStoragePeakBytes: Math.max(...samples.map(value => value.backingStorageSize)), measurementScope: 'CDP Runtime main page; worker/process total memory is not measured.' };
    await info.attach('local-draft-near-limit.json', { body: JSON.stringify(report, null, 2), contentType: 'application/json' }); console.log(JSON.stringify(report));
  } finally { clearInterval(timer); }
});

test('local drafts group on this browser without uploading, open and close by double-click, and leave the box on ungroup', async ({ page }) => {
  await openScenarioProject(page, 'Local draft group'); await addFiles(page, [fixtures[0]!, fixtures[1]!]);
  let puts = 0; page.on('request', request => { if (request.method() === 'PUT') puts++; });
  const png = card(page, 'baseline.png'), pdf = card(page, 'baseline.pdf');
  await expect(png.locator('img')).toBeVisible();
  const before = await canvasPosition(png);
  await selectCard(png); await pdf.locator('header').click({ modifiers: ['Shift'] });
  const multi = page.getByRole('toolbar', { name: '多选操作' });
  await expect(multi.getByRole('button', { name: '建组…', exact: true })).toBeEnabled();
  await multi.getByRole('button', { name: '建组…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '建组' });
  await dialog.getByLabel('分组名称').fill('本机组'); await dialog.getByRole('button', { name: '确认', exact: true }).click();
  const box = page.getByRole('region', { name: '分组 本机组', exact: true });
  await expect(box).toBeVisible(); await expect(box).toContainText('2 张'); await expect(box).toHaveClass(/is-stacked/); await expect(png).toBeHidden();
  const groupId = (await page.request.get(`/api/v1/task-areas/${await page.getByLabel('当前任务区').inputValue()}`).then(response => response.json())).placements.find((value: { resourceRef: { kind: string } }) => value.resourceRef.kind === 'group').placementId;
  await expect.poll(async () => (await records(page)).map(value => value.groupPlacementId)).toEqual([groupId, groupId]);
  // Double-clicking the title bar opens the group and closes it again; the drafts stay where they were drawn.
  await box.locator('.design-group-title').dblclick(); await expect(png).toBeVisible(); await expect(box).not.toHaveClass(/is-stacked/);
  const inside = await canvasPosition(png); expect(Math.abs(inside.x - before.x)).toBeLessThan(2); expect(Math.abs(inside.y - before.y)).toBeLessThan(2);
  await box.locator('.design-group-title').dblclick(); await expect(box).toHaveClass(/is-stacked/); await expect(png).toBeHidden();
  await page.reload(); await expect(box).toContainText('2 张'); await expect(png).toBeHidden();
  await box.locator('.design-group-title').dblclick(); await expect(png).toBeVisible();
  // The tick on the group adds its local drafts to this run's input.
  await box.getByRole('checkbox', { name: '添加引用', exact: true }).click();
  await expect.poll(async () => (await records(page)).map(value => value.selected)).toEqual([true, true]);
  await expect(png.getByRole('checkbox', { name: '移出引用', exact: true })).toBeChecked();
  await png.getByRole('checkbox', { name: '移出引用', exact: true }).click();
  await expect.poll(async () => (await records(page)).filter(value => value.selected)).toHaveLength(1);
  await box.locator('.design-group-title').click({ button: 'right' });
  await page.getByRole('menu', { name: '卡片操作' }).getByRole('menuitem', { name: '解除分组', exact: true }).click();
  await expect(box).toHaveCount(0); await expect(png).toBeVisible();
  await expect.poll(async () => (await records(page)).map(value => value.groupPlacementId ?? null)).toEqual([null, null]);
  const after = await canvasPosition(png); expect(Math.abs(after!.x - before!.x)).toBeLessThan(2); expect(Math.abs(after!.y - before!.y)).toBeLessThan(2);
  await page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true }).click();
  await expect(box).toBeVisible(); await expect(box).toContainText('2 张');
  await expect.poll(async () => (await records(page)).map(value => value.groupPlacementId)).toEqual([groupId, groupId]);
  // Removing the box leaves its drafts where they were drawn, and undo puts them back in it; nothing is uploaded.
  await expect(png).toBeVisible();
  await box.locator('.design-group-title').click({ button: 'right' });
  await page.getByRole('menu', { name: '卡片操作' }).getByRole('menuitem', { name: /^移出当前任务区/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: '移出', exact: true }).click();
  await expect(box).toHaveCount(0); await expect(png).toBeVisible();
  const loose = await canvasPosition(png); expect(Math.abs(loose!.x - before!.x)).toBeLessThan(2); expect(Math.abs(loose!.y - before!.y)).toBeLessThan(2);
  await page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true }).click();
  await expect(box).toContainText('2 张');
  expect((await records(page)).map(value => value.groupPlacementId)).toEqual([groupId, groupId]);
  expect(puts).toBe(0); expect(await projectArtifacts(page)).toHaveLength(0);
});

test('画笔 on a local draft: strokes stay on this browser, undo removes only the last one, and after sync undo reaches the board', async ({ page }) => {
  await openScenarioProject(page, 'Local draft pen'); await addFiles(page, [fixtures[0]!]);
  const png = card(page, 'baseline.png'); await expect(png.locator('img')).toBeVisible();
  let puts = 0; page.on('request', request => { if (request.method() === 'PUT') puts++; });
  await page.keyboard.press('p');
  const draw = async (from: [number, number], to: [number, number]) => {
    const img = (await png.locator('.design-preview-frame img').boundingBox())!;
    await page.mouse.move(img.x + img.width * from[0], img.y + img.height * from[1]); await page.mouse.down();
    await page.mouse.move(img.x + img.width * to[0], img.y + img.height * to[1], { steps: 6 }); await page.mouse.up();
  };
  const strokes = async () => ((await records(page))[0].annotations ?? []).filter((mark: { points?: unknown }) => mark.points);
  await draw([.1, .1], [.3, .3]); await draw([.5, .5], [.7, .6]);
  await expect.poll(async () => (await strokes()).length).toBe(2);
  await expect(png.locator('.annotation-outlines:not(.is-live) polyline')).toHaveCount(2);
  expect(puts).toBe(0);
  const undo = page.getByRole('group', { name: '撤销与重做' }).getByRole('button', { name: '撤销', exact: true });
  await undo.click();
  await expect.poll(async () => (await strokes()).length).toBe(1);
  const kept = (await strokes())[0];
  expect(kept.points[0].x).toBeCloseTo(.1, 1);
  // Synchronized, the stroke is a board mark; the note and undo follow it there.
  await (await controls(page, 'baseline.png')).getByRole('button', { name: '同步到云端', exact: true }).click();
  await expect.poll(async () => (await page.request.get(`/api/v1/boards/${(await (await page.request.get('/api/v1/projects/' + await currentProjectId(page))).json()).defaultBoardId}`).then(response => response.json())).annotations.length).toBe(1);
  const boardMarks = async () => (await page.request.get(`/api/v1/boards/${(await (await page.request.get('/api/v1/projects/' + await currentProjectId(page))).json()).defaultBoardId}`).then(response => response.json())).annotations;
  expect((await boardMarks())[0]).toMatchObject({ annotationId: kept.annotationId, kind: 'stroke', color: kept.color });
  await page.keyboard.press('Escape');
  await undo.click();
  await expect.poll(async () => (await boardMarks()).length).toBe(0);
});

test('upload HTML shows content immediately: local HTML, SVG and Markdown drafts render without uploading, scripts never run, and the card drags from its page', async ({ page }) => {
  await openScenarioProject(page, 'Local visual drafts');
  let puts = 0, scriptRan = false; page.on('request', request => { if (request.method() === 'PUT') puts++; });
  page.on('console', message => { if (message.text().includes('SCRIPT-RAN')) scriptRan = true; });
  const html = '<!doctype html><title>t</title><h1>本机页面内容</h1><p id="out">静态</p><script>document.getElementById("out").textContent = "SCRIPT-RAN"; console.log("SCRIPT-RAN")</script>';
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><rect width="120" height="60" fill="#3a7"/><text x="10" y="35">plan</text></svg>'; // color-literal-ok: test data
  await addFiles(page, [{ name: 'page.html', mimeType: 'text/html', buffer: Buffer.from(html) }, { name: 'plan.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg) }, { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# 本机笔记\n\n- 第一条') }]);
  const htmlCard = card(page, 'page.html'), svgCard = card(page, 'plan.svg');
  // The page's static content shows on the card at once, from this browser's copy; the inline script stays off.
  const frame = htmlCard.frameLocator('iframe.visual-preview.is-html');
  await expect(frame.locator('h1')).toHaveText('本机页面内容');
  await expect(frame.locator('#out')).toHaveText('静态');
  await expect(htmlCard).toContainText('HTML'); await expect(htmlCard).not.toContainText('此格式没有浏览器预览');
  await expect(htmlCard.locator('iframe.visual-preview')).toHaveAttribute('sandbox', '');
  // The SVG draws as an image through the same render as a synced artifact.
  const image = svgCard.locator('.visual-preview.is-image img');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((value: HTMLImageElement) => value.complete && value.naturalWidth)).toBeGreaterThan(0);
  // Markdown reads as the text result a synced text artifact shows.
  await expect(card(page, 'notes.md').locator('.row-text-result h1')).toHaveText('本机笔记');
  await expect(card(page, 'notes.md').locator('.row-text-result li')).toHaveText('第一条');
  expect(puts).toBe(0); expect(scriptRan).toBe(false);
  // The frame takes no pointer on the canvas, so dragging from the page moves the card.
  const before = await htmlCard.boundingBox(), from = await htmlCard.locator('iframe.visual-preview').boundingBox();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2); await page.mouse.down();
  await page.mouse.move(from!.x + from!.width / 2 + 80, from!.y + from!.height / 2 + 60, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => (await htmlCard.boundingBox())!.x - before!.x).toBeGreaterThan(40);
  // After a reload the content comes back from this browser, still without uploading.
  await page.reload(); await expect(card(page, 'page.html').frameLocator('iframe.visual-preview.is-html').locator('h1')).toHaveText('本机页面内容');
  expect(puts).toBe(0);
});
