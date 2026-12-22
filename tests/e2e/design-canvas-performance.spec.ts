// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { dockReferenceNames } from './canvas-helpers.js';
import { test, expect, type Locator, type Page, type Request } from '@playwright/test';
import { cpus, totalmem, platform, release } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { CanvasTaskArea, DesignWorkflowView } from '@aimo/contracts';
import { authenticatedMutation, cardMenu, canvasMenu, openScenarioProject, uploadThroughBrowser } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';

// Trace DOM snapshots distort frame measurements; functional suites retain traces.
test.use({ trace: 'off', screenshot: 'off' });

const percentile95 = (samples: number[]): number => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * .95) - 1]!;

/** Let the library drawer finish sliding in before the shared helper clicks inside it; clicking during
 * the transition scrolls the overflow:hidden `.design-stage` by the off-canvas drawer width (see report). */
async function upload(page: Page, name: string, mimeType: string, buffer: Buffer) {
  const library = page.getByRole('complementary', { name: '项目资料库' });
  if (!await library.isVisible()) await canvasMenu(page, '从资料库添加…');
  await expect(library).toBeInViewport({ ratio: 1 });
  return uploadThroughBrowser(page, name, mimeType, buffer);
}

// Measure browser event -> confirmed DOM state -> next animation frame. This
// excludes automation transport latency, but includes browser work and API time.
// Workflow cards are entered by double-click (the card's open gesture); other actions are clicks.
async function feedback(page: Page, click: string, ready: string, gesture: 'click' | 'dblclick' = 'click'): Promise<number> {
  return page.evaluate(async ({ click, ready, gesture }) => {
    const start = performance.now();
    const element = document.querySelector<HTMLElement>(click);
    if (!element) throw new Error(`Missing action ${click}`);
    if (gesture === 'dblclick') element.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }));
    else element.click();
    await new Promise<void>((resolve, reject) => {
      const poll = () => {
        if (performance.now() - start > 10000) return reject(new Error(`Feedback timed out: ${ready}`));
        if (document.querySelector(ready)) requestAnimationFrame(() => resolve());
        else requestAnimationFrame(poll);
      };
      requestAnimationFrame(poll);
    });
    return performance.now() - start;
  }, { click, ready, gesture });
}

for (const zoom of [1, 0.3]) test(`500 placements and 1000 typed links retain input actions at zoom ${zoom} within the feedback budget`, async ({ page, browser }, testInfo) => {
  test.setTimeout(180000);
  await openScenarioProject(page, 'Canvas performance fixture');
  const png = scenarioPng('reference');
  const artifact = await upload(page, '性能参考.png', 'image/png', png);
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText(/^(已保存|云端已保存 · 有本机资料)$/);
  const url = new URL(page.url()); url.searchParams.set('canvas', 'workspace'); await page.goto(url.href);
  await expect(page.getByLabel('当前任务区')).toHaveValue(/.+/);
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea;
  const created = await authenticatedMutation(page, `/api/v1/projects/${area.projectId}/design-workflows`, 'POST', { title: '500 步设计流程', clientRequestId: randomUUID() });
  expect(created.status()).toBe(200);
  const flow = await created.json() as DesignWorkflowView;
  const nodes = Array.from({ length: 500 }, (_, index) => ({ instanceId: `step-${index}`, kind: 'action', title: `设计步骤 ${index}`, ports: [] }));
  const relations = Array.from({ length: 1000 }, (_, index) => ({ relationId: `link-${index}`, kind: index < 500 ? 'references' : 'navigates_to', source: { nodeId: `step-${index % 500}` }, target: { nodeId: `step-${(index + (index < 500 ? 1 : 2)) % 500}` } }));
  const definition = { expectedRevision: 0, title: flow.workflow.title, nodes, relations, publicPorts: [] };
  const updated = await authenticatedMutation(page, `/api/v1/design-workflows/${flow.workflow.workflowId}`, 'PATCH', definition);
  expect(updated.status()).toBe(200);
  const position = (index: number) => ({ x: (index % 10) * 380, y: Math.floor(index / 10) * 280 });
  const placements = [area.placements[0]!, ...Array.from({ length: 499 }, (_, index) => ({ placementId: `flow-${index}`, resourceRef: { kind: 'workflow' as const, resourceId: flow.workflow.workflowId }, position: position(index + 1), width: 320, height: 210, collapsed: false, locked: false }))];
  const board = await (await page.request.get(`/api/v1/boards/${area.boardId}`)).json();
  const { areaId: _id, projectId: _project, boardId: _board, revision, boardRevision: _revision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  // Leave the tiny overview card below the toolbar; sampling uses the unchanged workflow viewport.
  const saved = await authenticatedMutation(page, `/api/v1/task-areas/${areaId}`, 'PATCH', { ...fields, placements, workflowRefs: [], viewport: { x: 20, y: 140, zoom }, workflowLayouts: [{ workflowId: flow.workflow.workflowId, instancePath: ['flow-0'], viewport: { x: 20, y: 20, zoom }, nodes: nodes.map((node, index) => ({ instanceId: node.instanceId, position: position(index) })) }], expectedRevision: revision, expectedBoardRevision: board.revision });
  expect(saved.status()).toBe(200);
  await page.reload();
  const reference = page.locator('.design-resource-card').filter({ hasText: '性能参考.png' });
  // Legible zoom keeps non-text previews visible even when the card's body text is no longer readable.
  await expect(reference.locator('img')).toBeVisible();
  await cardMenu(page, reference, '添加引用');
  await expect(await dockReferenceNames(page)).toContainText('性能参考.png');
  await page.getByLabel('设计意图', { exact: true }).fill('[E2E:no-file] 保留这份参考，准备比较方案');
  await page.getByLabel('设计意图', { exact: true }).blur(); await expect(page.locator('.design-save-state')).toHaveText(/^(已保存|云端已保存 · 有本机资料)$/);
  const root = '.react-flow__node[data-id="flow-0"]';
  const enter = `${root} article`;
  const step = (index: number) => `.react-flow__node[data-id="step-${index}"]`;
  // The first breadcrumb button is the task-area root (the workflow path buttons follow it).
  const back = '.design-toolbar-left .breadcrumb-item-btn';
  // Warm the same instance, both selection targets and the HTTP/resource paths before sampling.
  for (let warm = 0; warm < 3; warm++) {
    await feedback(page, enter, step(0), 'dblclick');
    await feedback(page, `${step(warm % 2)} header`, `${step(warm % 2)} .is-selected`);
    await feedback(page, back, root);
  }
  // Sample in independent rounds. A shared host can stall a whole round; judging the median round's p95
  // keeps one disturbed round from deciding the result while every round is still held to the same budget
  // statistic (p95 of 40 navigation and 20 selection samples), so a real regression fails most rounds.
  const rounds: Array<{ navigation: number[]; selection: number[] }> = [];
  for (let round = 0; round < 3; round++) {
    const navigation: number[] = [], selection: number[] = [];
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    for (let sample = 0; sample < 20; sample++) {
      navigation.push(await feedback(page, enter, step(0), 'dblclick'));
      selection.push(await feedback(page, `${step(sample % 2)} header`, `${step(sample % 2)} .is-selected`));
      navigation.push(await feedback(page, back, root));
    }
    rounds.push({ navigation, selection });
  }
  const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const roundP95 = { navigation: rounds.map(round => percentile95(round.navigation)), selection: rounds.map(round => percentile95(round.selection)) };
  const navigation = rounds.flatMap(round => round.navigation), selection = rounds.flatMap(round => round.selection);
  await feedback(page, enter, step(0), 'dblclick');
  const rendered = await page.locator('.react-flow__node').count(); expect(rendered).toBeLessThanOrEqual(100);
  const profiler = process.env.AIMO_CANVAS_PROFILE === '1' ? await page.context().newCDPSession(page) : undefined;
  if (profiler) { await profiler.send('Profiler.enable'); await profiler.send('Profiler.start'); }
  await page.evaluate(() => {
    const frames: number[] = []; let previous = performance.now(), running = true;
    (window as unknown as { __canvasFrames: { frames: number[]; stop(): void } }).__canvasFrames = { frames, stop: () => { running = false; } };
    const frame = (now: number) => { frames.push(now - previous); previous = now; if (running) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  });
  const header = await page.locator(`${step(0)} header`).boundingBox(); expect(header).not.toBeNull();
  let dragWrites = 0, gestureWrites = 0, pointerHeld = true;
  const observeDragWrite = (request: Request) => { if (request.method() === 'PATCH' && request.url().endsWith(`/task-areas/${areaId}`)) { gestureWrites++; if (pointerHeld) dragWrites++; } };
  page.on('request', observeDragWrite);
  const beforeDrag = await page.locator(step(0)).evaluate(element => (element as HTMLElement).style.transform);
  await page.mouse.move(header!.x + 80, header!.y + 15); await page.mouse.down();
  await page.mouse.move(header!.x + 105, header!.y + 50, { steps: 30 });
  await expect.poll(() => page.locator(step(0)).evaluate(element => (element as HTMLElement).style.transform)).not.toBe(beforeDrag);
  await page.mouse.move(header!.x + 130, header!.y + 85, { steps: 30 });
  const dragViewport = await page.locator('.react-flow__viewport').evaluate(element => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
    return { x: matrix.m41, y: matrix.m42, zoom: matrix.m11 };
  });
  const gestureSaved = page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().endsWith(`/task-areas/${areaId}`));
  pointerHeld = false; await page.mouse.up();
  expect(dragWrites).toBe(0);
  const frames = await page.evaluate(() => { const sample = (window as unknown as { __canvasFrames: { frames: number[]; stop(): void } }).__canvasFrames; sample.stop(); return sample.frames as number[]; });
  if (profiler) { const profile = await profiler.send('Profiler.stop'); mkdirSync('.aimo-build/canvas-performance', { recursive: true }); writeFileSync('.aimo-build/canvas-performance/drag.cpuprofile', JSON.stringify(profile.profile)); await profiler.detach(); }
  expect((await gestureSaved).status()).toBe(200);
  await expect(page.locator('.design-save-state')).toHaveText(/^(已保存|云端已保存 · 有本机资料)$/);
  page.off('request', observeDragWrite); expect(gestureWrites).toBe(1);
  await feedback(page, back, root);
  await expect(await dockReferenceNames(page)).toContainText('性能参考.png');
  await expect(page.getByLabel('设计意图', { exact: true })).toHaveValue('[E2E:no-file] 保留这份参考，准备比较方案');
  const persisted = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea;
  expect(persisted.placements).toHaveLength(500); expect(persisted.runRefs).toHaveLength(0);
  expect(persisted.draft.references[0]?.artifactRef).toEqual({ artifactId: artifact.artifactId, version: artifact.version });
  for (const axis of ['x', 'y', 'zoom'] as const) expect(persisted.workflowLayouts?.[0]?.viewport?.[axis]).toBeCloseTo(dragViewport[axis], 5);
  if (zoom < 1) expect(dragViewport).not.toEqual({ x: 20, y: 20, zoom });
  expect(persisted.workflowLayouts?.[0]?.nodes.find(node => node.instanceId === 'step-0')?.position).not.toEqual(position(0));
  const preservedFlow = await (await page.request.get(`/api/v1/design-workflows/${flow.workflow.workflowId}`)).json() as DesignWorkflowView;
  expect(preservedFlow.draft.revision).toBe(1); expect(preservedFlow.draft.nodes).toHaveLength(500); expect(preservedFlow.draft.relations).toHaveLength(1000);
  await canvasMenu(page, '显示小地图'); await expect(page.locator('.react-flow__minimap')).toBeVisible();
  await canvasMenu(page, '隐藏小地图'); await expect(page.locator('.react-flow__minimap')).toHaveCount(0);
  const admitted = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/task-areas/${areaId}/actions`));
  await page.getByRole('button', { name: /^(说|插话)$/ }).click();
  const admission = await (await admitted).json();
  expect(admission.area.placements).toHaveLength(501); expect(admission.area.runRefs).toHaveLength(1);
  const run = await (await page.request.get(`/api/v1/runs/${admission.receipt.runId}`)).json();
  expect(run.frozenInput.inputArtifactRefs).toContainEqual({ artifactId: artifact.artifactId, version: artifact.version });
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${admission.receipt.runId}`)).json()).phase).toBe('terminal');
  const report = {
    measuredAt: new Date().toISOString(), repeatIndex: testInfo.repeatEachIndex, environment: { cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem(), platform: platform(), release: release(), browser: browser.version(), viewport: page.viewportSize(), userAgent: await page.evaluate(() => navigator.userAgent) },
    diagnosticCpuProfile: !!profiler,
    fixture: { rootPlacements: 500, workflowNodes: 500, typedRelations: 1000, writesBeforePointerUp: dragWrites, writesForGesture: gestureWrites, renderedNodes: rendered, zoom, definitionBytes: Buffer.byteLength(JSON.stringify(definition)), imageBytes: png.length, simulatedHost: false, executionCount: persisted.runRefs.length },
    method: 'Browser click to confirmed DOM plus next animation frame; three warm-up cycles, then three rounds of 20 repeated same-instance entry/select/return cycles, judged by the median of the per-round p95; rAF intervals during one 60-step pointer drag, with an intermediate movement assertion before pointer-up. Local test service, headless browser, no CPU throttle, trace and screenshots disabled.',
    samples: { navigation, selection, frames, rounds }, roundP95, p95: { navigation: median(roundP95.navigation), selection: median(roundP95.selection), dragFrame: percentile95(frames) }, pooledP95: { navigation: percentile95(navigation), selection: percentile95(selection) }, budgets: { navigation: 150, selection: 150, dragFrame: 33 },
  };
  mkdirSync('.aimo-build/canvas-performance', { recursive: true }); writeFileSync('.aimo-build/canvas-performance/latest.json', JSON.stringify(report, null, 2)); writeFileSync(`.aimo-build/canvas-performance/zoom-${zoom}.json`, JSON.stringify(report, null, 2)); writeFileSync(`.aimo-build/canvas-performance/zoom-${zoom}-run-${testInfo.repeatEachIndex}.json`, JSON.stringify(report, null, 2));
  expect(frames.length).toBeGreaterThan(10);
  expect(report.p95.navigation).toBeLessThan(150); expect(report.p95.selection).toBeLessThan(150); expect(report.p95.dragFrame).toBeLessThan(33);
});
