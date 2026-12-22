// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import type { Annotation, Artifact, CanvasTaskArea, Conversation, Run, ViewCaptureRecord } from '@aimo/contracts';
import { authenticatedMutation, cardMenu, currentProjectId, nameMark, openScenarioProject, openTaskDrawer, submitIntent } from './workflow-helpers.js';
import { dockReferenceNames, connectViewCaptureDevice, placeCandidateDocument } from './canvas-helpers.js';

// aimo-canvas-annotation-and-view-capture 5.4: capture a Rhino view, mark two regions on it, send it, then restore the view.
const VIEW_CAPTURE_MEDIA_TYPE = 'application/vnd.aimo.view-capture+json';
const cardNamed = (page: Page, name: string): Locator => page.locator('.design-resource-card').filter({ hasText: name });
const artifact = async (page: Page, ref: { artifactId: string; version: number }): Promise<Artifact> => (await page.request.get(`/api/v1/artifacts/${ref.artifactId}?version=${ref.version}`)).json();
const content = async (page: Page, ref: { artifactId: string; version: number }): Promise<Buffer> => {
  const ticket = await (await authenticatedMutation(page, `/api/v1/artifacts/${ref.artifactId}/download-ticket`, 'POST', { version: ref.version, purpose: 'preview' })).json() as { downloadUrl: string };
  return Buffer.from(await (await page.request.get(ticket.downloadUrl)).body());
};

test('toolbar captures an unplaced Rhino document at the viewport centre, references it and offers undo', async ({ page }) => {
  await openScenarioProject(page, 'Toolbar Rhino capture');
  const button = page.locator('.canvas-tool-rail').getByRole('button', { name: '截取 Rhino 视图', exact: true });
  await expect(button).toBeDisabled();
  await expect(button).toHaveAttribute('title', '连接 Rhino 并打开文档后可截图；也可在 Rhino 运行时按 Ctrl+Shift+C，再在画布 Ctrl+V 粘贴');
  const host = await connectViewCaptureDevice(page);
  let release = () => {};
  try {
    await page.reload(); await page.bringToFront();
    await expect(button).toBeEnabled();
    await expect(cardNamed(page, 'Tower.3dm')).toHaveCount(0);
    await expect(button).not.toHaveAttribute('aria-pressed');
    await expect(button).not.toHaveAttribute('aria-keyshortcuts');
    const position = await page.locator('.design-flow-surface').evaluate(surface => {
      const bounds = surface.getBoundingClientRect();
      const flow = surface.querySelector('.react-flow')!.getBoundingClientRect();
      const matrix = new DOMMatrix(getComputedStyle(surface.querySelector('.react-flow__viewport')!).transform);
      return { x: Math.round((bounds.left + bounds.width / 2 - flow.left - matrix.e) / matrix.a - 170), y: Math.round((bounds.top + bounds.height / 2 - flow.top - matrix.f) / matrix.a - 125) };
    });
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/document-actions', async route => { await held; await route.continue(); });
    const captured = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/document-actions'));
    await button.click();
    await expect(button).toBeDisabled(); await expect(button).toHaveAttribute('aria-busy', 'true');
    await expect(button).toHaveAttribute('title', '正在截取 Rhino 视图…');
    release(); expect((await captured).status()).toBe(200);
    await expect(button).toBeEnabled(); await expect(button).toHaveAttribute('aria-busy', 'false');
    const card = cardNamed(page, 'Perspective.png'); await expect(card).toBeVisible();
    await expect(card.locator('.card-view-capture-badge')).toHaveText('视角');
    await expect(page.locator('.host-capture-toast')).toContainText('已放置 Rhino 视图截图');
    const projectId = await currentProjectId(page);
    const readArea = async (): Promise<CanvasTaskArea> => (await (await page.request.get(`/api/v1/projects/${projectId}/task-areas`)).json()).areas[0];
    const area = await readArea(), placement = area.placements.find(value => value.resourceRef.kind === 'artifact')!;
    expect(placement.position).toEqual(position);
    expect(area.draft.references.map(ref => ref.artifactRef)).toContainEqual({ artifactId: placement.resourceRef.resourceId, version: placement.resourceRef.version });
    await page.locator('.host-capture-toast').getByRole('button', { name: '撤销引用' }).click();
    await expect.poll(async () => (await readArea()).draft.references.length).toBe(0);
    await expect(card).toBeVisible();
    expect(host.calls).toHaveLength(2); expect(host.errors).toEqual([]);
    await expect(page.locator('.canvas-tool-rail').getByRole('button', { name: '选择', exact: true })).toHaveAttribute('aria-pressed', 'true');
  } finally { release(); host.socket.terminate(); }
});

test('toolbar lists multiple connected Rhino documents and captures the chosen document', async ({ page }) => {
  await openScenarioProject(page, 'Toolbar Rhino picker');
  const first = await connectViewCaptureDevice(page), second = await connectViewCaptureDevice(page);
  try {
    // Give the second scripted document its own display name without changing its target identity.
    await page.route(`**/api/v1/devices/${second.deviceId}/targets*`, async route => {
      const response = await route.fetch(), json = await response.json();
      for (const target of json.targets) target.displayName = 'Podium.3dm';
      await route.fulfill({ response, json });
    });
    await page.reload(); await page.bringToFront();
    const button = page.locator('.canvas-tool-rail').getByRole('button', { name: '截取 Rhino 视图', exact: true });
    await expect(button).toHaveAttribute('aria-haspopup', 'menu');
    await button.click();
    const menu = page.getByRole('menu', { name: '画布操作' });
    await expect(menu.getByRole('menuitem', { name: /在截图上标出选中对象.*Tower\.3dm/ })).toBeVisible();
    expect(first.calls).toHaveLength(0); expect(second.calls).toHaveLength(0);
    await menu.getByRole('menuitem', { name: /在截图上标出选中对象.*Podium\.3dm/ }).click();
    await expect(page.locator('.host-capture-toast')).toContainText('已放置 Rhino 视图截图');
    expect(first.calls).toHaveLength(0); expect(second.calls).toHaveLength(2);
    expect(second.calls[1].steps[0].parameters.AnnotateIds).toEqual(second.selected.map(value => value.Id));
    expect(second.errors).toEqual([]);
  } finally { first.socket.terminate(); second.socket.terminate(); }
});

/** Drags a region over the preview of a card in mark mode, between two fractions of its picture. */
async function markRegion(page: Page, card: Locator, from: [number, number], to: [number, number], text: string): Promise<void> {
  await cardMenu(page, card, '标注修改位置');
  await expect(card.locator('.design-mark-bar')).toBeVisible();
  // The contained image can extend outside its clipped frame; drag only over visible pixels.
  const points = await card.locator('.design-preview-frame').evaluate((frame, fractions) => {
    const image = frame.querySelector('img')!.getBoundingClientRect(), rect = frame.getBoundingClientRect();
    const left = Math.max(image.left, rect.left, 0), right = Math.min(image.right, rect.right, innerWidth);
    const top = Math.max(image.top, rect.top, 0), bottom = Math.min(image.bottom, rect.bottom, innerHeight);
    return fractions.map(([fx, fy]) => {
      const x = left + (right - left) * fx;
      for (const offset of [0, .12, .24, .36]) {
        const y = Math.min(bottom - 4, top + (bottom - top) * (fy + offset)), hit = document.elementFromPoint(x, y);
        if (hit && frame.contains(hit) && !hit.closest('button, input, select, .annotation-pin')) return { x, y };
      }
      return null;
    });
  }, [from, to]);
  expect(points.every(Boolean), 'both gesture points hit visible preview pixels rather than controls').toBe(true);
  await page.mouse.move(points[0]!.x, points[0]!.y); await page.mouse.down();
  await page.mouse.move(points[1]!.x, points[1]!.y, { steps: 6 }); await page.mouse.up();
  await nameMark(card, text, '区域标注内容');
  await expect(card.locator('.design-mark-bar')).toHaveCount(0);
}

test('a Rhino view capture is marked, sent with its view record and restored in Rhino', async ({ page }) => {
  test.setTimeout(90_000);
  await openScenarioProject(page, 'Rhino view capture');
  const host = await connectViewCaptureDevice(page);
  try {
    // A ready Rhino document card offers both capture variants.
    const drawer = await openTaskDrawer(page);
    await drawer.getByText('任务文件 · 0', { exact: true }).click();
    await placeCandidateDocument(page, 'Tower.3dm');
    await drawer.getByRole('button', { name: '收起任务面板', exact: true }).click(); await expect(drawer).toBeHidden();
    const document = cardNamed(page, 'Tower.3dm'); await expect(document).toBeVisible();
    await document.locator('header').click({ button: 'right' });
    const menu = page.getByRole('menu', { name: '卡片操作' });
    await expect(menu.getByRole('menuitem', { name: '截取 Rhino 视图（不标出选中对象）', exact: true })).toBeVisible();
    const captured = page.waitForResponse(value => value.request().method() === 'POST' && value.url().endsWith('/document-actions') && value.request().postDataJSON()?.action === 'view_capture');
    await menu.getByRole('menuitem', { name: '截取 Rhino 视图（在截图上标出选中对象）', exact: true }).click();
    expect((await captured).status()).toBe(200);

    // Read sequence, then capture with the selected ids as labels; the capture becomes an image card with 「视角」.
    await expect(page.locator('.design-toast')).toContainText('已放置 Rhino 视图截图；可标注后作为输入');
    const capture = cardNamed(page, 'Perspective.png'); await expect(capture).toBeVisible();
    await expect(capture.locator('.card-view-capture-badge')).toHaveText('视角');
    await expect(capture.locator('.design-preview-frame img')).toBeVisible();
    expect(host.calls.map(call => call.steps.map((step: { name: string }) => step.name))).toEqual([['get_display_state', 'get_selected_objects_info'], ['capture_viewport', 'get_display_state', 'get_selected_objects_info']]);
    expect(host.calls[1].steps[0].parameters).toEqual({ ViewName: 'Perspective', AnnotateIds: host.selected.map(value => value.Id), FitSelection: false, ZoomExtents: false });

    // Two named region marks; the first makes the capture an input of the next message.
    await markRegion(page, capture, [.1, .15], [.35, .6], '左侧柱子加粗');
    await markRegion(page, capture, [.6, .3], [.9, .8], '右侧柱子加粗');
    await expect(capture.locator('.annotation-pin')).toHaveCount(2);
    await expect(capture.getByRole('button', { name: '2 处标注，打开标注列表', exact: true })).toHaveText('标注 2');
    await expect((await dockReferenceNames(page)).filter({ hasText: 'Perspective.png' })).toHaveCount(1);

    const accepted = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
    await submitIntent(page, '[E2E:no-file] 把这两处的柱子加粗');
    const response = await accepted; expect(response.status()).toBe(200);
    const runId = (await response.json()).receipt.runId as string;
    const run = await (await page.request.get(`/api/v1/runs/${runId}`)).json() as Run;

    // Frozen input: the capture image, a marked PNG derived from it, the view-capture record and both marks with their texts.
    const inputs = await Promise.all(run.frozenInput.inputArtifactRefs.map(ref => artifact(page, ref)));
    const image = inputs.find(value => value.name === 'Perspective.png')!;
    expect(image).toMatchObject({ mediaType: 'image/png' });
    const marked = inputs.find(value => value.mediaType === 'image/png' && value.artifactId !== image.artifactId)!;
    expect(marked.name).toMatch(/^标注-page-1-[0-9a-f]+\.png$/);
    expect(marked.parentRefs).toEqual([{ artifactId: image.artifactId, version: image.version }]);
    const markedBytes = await content(page, marked);
    expect(markedBytes.subarray(1, 4).toString()).toBe('PNG'); expect([markedBytes.readUInt32BE(16), markedBytes.readUInt32BE(20)]).toEqual([480, 320]);
    const recordArtifact = inputs.find(value => value.mediaType === VIEW_CAPTURE_MEDIA_TYPE)!;
    expect(recordArtifact.parentRefs).toEqual([{ artifactId: image.artifactId, version: image.version }]);
    expect(inputs).toHaveLength(3);
    const record = JSON.parse((await content(page, recordArtifact)).toString('utf8')) as ViewCaptureRecord;
    expect(record).toMatchObject({ imageRef: { artifactId: image.artifactId, version: image.version }, viewportId: host.viewportId, viewportName: 'Perspective', displayMode: { id: host.displayModeId, name: 'Shaded' }, projection: 'Perspective', labelled: 2, size: { width: 480, height: 320 },
      document: { deviceId: host.deviceId, hostInstanceId: host.rhino.hostInstanceId, targetKind: 'Rhino', documentId: host.rhino.documentId },
      camera: { location: { x: 40, y: -60, z: 25 }, target: { x: 0, y: 0, z: 6 }, up: { x: 0, y: 0, z: 1 }, lensLengthMillimeters: 50 },
      selection: { total: 2, truncated: false, objects: host.selected.map(value => ({ id: value.Id, type: value.ObjectType, layer: value.Layer, name: value.Name })) } });
    const marks = run.frozenInput.annotations as Annotation[];
    expect(marks.map(mark => mark.objectRefs?.map(object => object.id))).toEqual([[host.selected[0]!.Id], [host.selected[1]!.Id]]);
    expect(marks.map(mark => [mark.kind, mark.text, mark.artifactRef])).toEqual([['stroke', '左侧柱子加粗', { artifactId: image.artifactId, version: image.version }], ['stroke', '右侧柱子加粗', { artifactId: image.artifactId, version: image.version }]]);

    // Durable keeps UI transcript text concise. Inspect the actual faux provider request,
    // including structured view state, exact marks and the attached image bytes.
    const requestPath = resolve('.aimo-build/e2e-model-inputs', runId + '.json');
    await expect.poll(async () => { try { return JSON.parse(await readFile(requestPath, 'utf8')).input.viewCaptures?.length; } catch { return 0; } }).toBe(1);
    const request = JSON.parse(await readFile(requestPath, 'utf8'));
    expect(request.input.viewCaptures).toEqual([record]); expect(request.input.annotations).toEqual(marks);
    expect(request.input.artifacts.filter((value: any) => value.image.status === 'attached')).toHaveLength(2);
    const expectedImages = await Promise.all([image, marked].map(async value => createHash('sha256').update(await content(page, value)).digest('hex')));
    expect(request.images.map((value: any) => value.sha256).sort()).toEqual(expectedImages.sort());

    // Restore: one captured object still exists, the other was deleted in Rhino.
    await cardMenu(page, capture, '在 Rhino 中恢复此视角');
    await expect(page.locator('.design-toast')).toContainText('已在 Rhino 中恢复此视角，选中 1 个对象；1 个拍摄时选中的对象已不存在');
    const restore = host.calls.slice(2);
    expect(restore.map(call => call.kind === 'sequence' ? call.steps.map((step: { name: string }) => step.name) : [call.name])).toEqual([['query_objects'], ['prepare_viewport', 'select_objects']]);
    expect(restore[0].parameters.Ids).toEqual(host.selected.map(value => value.Id));
    expect(restore[1].steps[0].parameters).toEqual({ ViewportId: host.viewportId, DisplayModeId: host.displayModeId, Projection: 'Perspective', LensLengthMillimeters: 50, ...host.camera });
    expect(restore[1].steps[1].parameters).toEqual({ Ids: [host.selected[0]!.Id], Replace: true });
    expect(host.errors).toEqual([]);
  } finally { host.socket.terminate(); }
});
