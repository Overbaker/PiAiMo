// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { dockReferenceNames, openDockReferences } from './canvas-helpers.js';
import { provisionFixtureScope } from './scope-fixture.js';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { canvasMenu, details, nameMark, openScenarioProject, openTaskDrawer, selectCard, submitIntent, uploadThroughBrowser } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';
import { parameterExecutor } from './parameter-fixture.js';
import { finishJourney, named, startJourney, type Journey } from './d10-journey.js';

const sizes = [{ width: 1366, height: 768 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }, { width: 800, height: 600 }];

/** Let the library drawer finish sliding in before the shared helper clicks inside it; clicking during
 * the transition scrolls the overflow:hidden `.design-stage` by the off-canvas drawer width (see report). */
async function upload(page: Page, name: string, mimeType: string, buffer: Buffer) {
  const library = page.getByRole('complementary', { name: '项目资料库' });
  if (!await library.isVisible()) await canvasMenu(page, '从资料库添加…');
  await expect(library).toBeInViewport({ ratio: 1 });
  return uploadThroughBrowser(page, name, mimeType, buffer);
}

/** Card context menu opened on the card body; `cardMenu` targets the header. */
async function cardAction(page: Page, card: Locator, item: string) {
  await card.click({ button: 'right' });
  await page.getByRole('menu', { name: '卡片操作' }).getByRole('menuitem', { name: item, exact: true }).click();
}

/** Meter observes real DOM actions; API reads below only inspect accepted evidence. */
async function measureDesignJourney(page: Page) {
  await page.evaluate(() => {
    const actions: Array<{ label: string; kind: string }> = [];
    (window as any).__iterationActions = actions;
    for (const kind of ['click', 'change']) document.addEventListener(kind, event => {
      const element = event.target instanceof Element ? event.target : null;
      const target = element?.closest('button,a,summary,select,input') ?? element;
      actions.push({ kind, label: (target?.getAttribute('aria-label') || target?.textContent || target?.tagName || '').trim().replace(/\s+/g, ' ').slice(0, 160) });
    }, true);
  });
}

async function reportJourney(page: Page, journey: string, evidence: unknown, metered?: Journey, frozen?: { carried: boolean; unpolluted: boolean }) {
  const measured = await page.evaluate(() => {
    const actions = (window as any).__iterationActions as Array<{ label: string; kind: string }>;
    const workspace = document.querySelector<HTMLElement>('.design-workspace');
    return { actions, clicks: actions.filter(x => x.kind === 'click').length,
      compareActions: actions.filter(x => x.kind === 'click' && /^(方案版本对比…?|方案对比)$/.test(x.label)).length,
      adoptActions: actions.filter(x => x.kind === 'click' && /^将 方案 [AB] 设为唯一设计基准$/.test(x.label)).length,
      historyExpansions: actions.filter(x => /原始对话|在原始记录中打开|对话面板/.test(x.label)).length,
      deviceSettingsVisits: actions.filter(x => /全局设备设置|设备与连接设置|我的设备|执行设备与目标/.test(x.label)).length,
      documentOverflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      workspaceOverflow: workspace ? Math.max(0, workspace.scrollWidth - workspace.clientWidth) : -1 };
  });
  const viewport = page.viewportSize()!;
  const directory = resolve('.aimo-build/canvas-d10-iterations'); mkdirSync(directory, { recursive: true });
  const stem = `${journey}-${viewport.width}x${viewport.height}`;
  await page.screenshot({ path: resolve(directory, stem + '.png') });
  writeFileSync(resolve(directory, stem + '.json'), JSON.stringify({ journey, viewport, measured, evidence,
    fixtureEvidence: true, generatedAt: new Date().toISOString(),
    limitations: ['Simulated executor; not real Windows/Rhino/GH or a first-use participant study.'],
  }, null, 2) + '\n');
  expect(measured.historyExpansions).toBe(0); expect(measured.deviceSettingsVisits).toBe(0);
  expect(measured.documentOverflow).toBeLessThanOrEqual(1); expect(measured.workspaceOverflow).toBeLessThanOrEqual(1);
  await expect(page.locator('.conversation-panel')).toBeHidden();
  if (journey === 'parameters-compare-adopt') { expect(measured.compareActions).toBe(1); expect(measured.adoptActions).toBe(1); }
  if (metered?.id === 'annotate-modify') await finishJourney(metered, {
    d10: '版本/视图/圈注自动携带，不重填文件名；提交后的新选择不污染运行',
    // The mark's own text (「标注内容」) is new design content, like the intent; it is not a re-typed field.
    checks: m => [{ name: 'retypedFields', measured: m.typedFields.filter(field => field !== '标注内容').length, max: 0 },
      { name: 'versionViewMarkCarried', pass: !!frozen?.carried }, { name: 'laterSelectionDoesNotPolluteRun', pass: !!frozen?.unpolluted }],
    evidence,
  });
  if (metered?.id === 'parameters-compare-adopt') await finishJourney(metered, {
    d10: '不通过聊天改数值；比较和采用各一个直接动作，历史版本可回看',
    checks: m => [{ name: 'compareActions', measured: named(m, /^(方案版本对比…?|方案对比)$/), max: 1, min: 1 },
      { name: 'adoptActions', measured: named(m, /^将 方案 [AB] 设为唯一设计基准$/), max: 1, min: 1 },
      { name: 'retypedFieldsOtherThanParameters', measured: m.typedFields.filter(field => field !== '高度').length, max: 0 },
      { name: 'bothVersionsReviewable', pass: (evidence as { choices: string[] }).choices.length === 2 }],
    evidence,
  });
}

for (const viewport of sizes) test.describe(`D10 iterations ${viewport.width}x${viewport.height}`, () => {
  test.use({ viewport });
  test('annotate a result and preserve its exact input after inspecting another object', async ({ page }) => {
    await openScenarioProject(page, 'D10 annotate');
    const source = await upload(page, '待修改成果.png', 'image/png', scenarioPng('revision-a'));
    const other = await upload(page, '另一份资料.png', 'image/png', scenarioPng('reference'));
    const card = page.locator('.design-resource-card').filter({ hasText: '待修改成果.png' });
    const markBar = card.locator('.design-mark-bar');
    await expect(card.locator('img')).toBeVisible();
    await measureDesignJourney(page);
    const journey = await startJourney(page, 'annotate-modify');
    await cardAction(page, card, '标注修改位置');
    await expect(markBar).toContainText('点击位置或拖出区域以标记');
    // Marking must not be obscured: the selection details stay hidden until a mark is placed.
    await expect(details(page)).toBeHidden();
    const image = card.locator('img'); const box = await image.boundingBox(); expect(box).not.toBeNull();
    await image.click({ position: { x: box!.width / 2, y: box!.height / 2 } });
    await nameMark(card, '把窗洞改成落地窗');
    await expect(markBar).toHaveCount(0);
    await expect((await openDockReferences(page)).getByRole('listitem')).toHaveAttribute('title', '待修改成果.png · v1');
    await expect(await dockReferenceNames(page)).toHaveText('待修改成果.png');
    await expect(details(page)).toBeVisible();
    const accepted = page.waitForResponse(r => r.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(r.url()));
    await submitIntent(page, '[E2E:no-file] 修改标记处的立面比例');
    const response = await accepted; expect(response.status()).toBe(200);
    const receipt = await response.json(); const runId = receipt.receipt.runId;
    const before = await (await page.request.get(`/api/v1/runs/${runId}`)).json();
    // The exact source version, then the marked image derived from it (canvas-annotation D5).
    expect(before.frozenInput.inputArtifactRefs).toHaveLength(2);
    expect(before.frozenInput.inputArtifactRefs[0]).toEqual({ artifactId: source.artifactId, version: source.version });
    const marked = await (await page.request.get(`/api/v1/artifacts/${before.frozenInput.inputArtifactRefs[1].artifactId}?version=${before.frozenInput.inputArtifactRefs[1].version}`)).json();
    expect(marked).toMatchObject({ mediaType: 'image/png', parentRefs: [{ artifactId: source.artifactId, version: source.version }] }); expect(marked.name).toMatch(/^标注-page-1-[0-9a-f]+\.png$/);
    expect(before.frozenInput.annotations).toHaveLength(1);
    expect(before.frozenInput.annotations[0].artifactRef).toEqual({ artifactId: source.artifactId, version: source.version });
    expect(before.frozenInput.annotations[0].text).toBe('把窗洞改成落地窗');
    // Submission selects the intent card, which has no SelectionPanel under D16.
    await expect(details(page)).toBeHidden();
    // Inspect another object: select it, then open it by double-clicking the card.
    const inspected = page.locator('.design-resource-card').filter({ hasText: '另一份资料.png' });
    await selectCard(inspected);
    await expect(details(page)).toHaveAttribute('aria-label', '另一份资料.png 详情');
    await inspected.locator('header').dblclick();
    const after = await (await page.request.get(`/api/v1/runs/${runId}`)).json();
    expect(after.frozenInput).toEqual(before.frozenInput);
    expect(after.frozenInput.inputArtifactRefs.some((x: any) => x.artifactId === other.artifactId)).toBe(false);
    await reportJourney(page, 'annotate-modify', { runId, frozenInput: after.frozenInput }, journey, {
      carried: before.frozenInput.inputArtifactRefs[0]?.version === source.version && before.frozenInput.annotations.length === 1 && before.frozenInput.annotations[0].pageId === 'page-1',
      unpolluted: JSON.stringify(after.frozenInput) === JSON.stringify(before.frozenInput),
    });
    // A separate post-journey guard: cancelling marking restores the details without another submission.
    await page.keyboard.press('Escape');
    await cardAction(page, card, '标注修改位置');
    await expect(details(page)).toBeHidden();
    await markBar.getByRole('button', { name: '取消', exact: true }).click();
    await expect(markBar).toHaveCount(0);
    await expect(details(page)).toBeVisible();
  });

  test('edit parameters, run two exact variants, compare and adopt directly', async ({ page }) => {
    test.setTimeout(90_000);
    await openScenarioProject(page, 'D10 parameter variants');
    const executor = await parameterExecutor(page);
    try {
      const template = await upload(page, 'iteration-template.cs', 'text/plain', Buffer.from('var height = {{aimo:height}};'));
      await upload(page, 'iteration-program.json', 'application/json', Buffer.from(JSON.stringify({ schemaVersion: 'aimo/parameter-program/v1', title: '[E2E:program] 参数变体',
        execution: { kind: 'code', lane: 'CSharpCode', templateRef: { artifactId: template.artifactId, version: template.version } },
        parameters: [{ name: 'height', label: '高度', type: 'number', default: 12, minimum: 1, maximum: 50, step: .5, unit: 'm' }], values: { height: 12 }, inputBindings: [] })));
      await provisionFixtureScope(page, executor.targets);
      const areaId = await page.getByLabel('当前任务区').inputValue();
      const card = page.locator('.design-resource-card').filter({ hasText: 'iteration-program.json' });
      await measureDesignJourney(page);
      const journey = await startJourney(page, 'parameters-compare-adopt');
      const runIds: string[] = [];
      for (const [index, height] of [18.5, 24].entries()) {
        await card.locator('header').dblclick();
        await page.getByLabel('高度', { exact: true }).fill(String(height));
        expect(executor.submissions).toHaveLength(index);
        await page.getByRole('button', { name: '运行此版本', exact: true }).click();
        await expect.poll(() => executor.submissions.length).toBe(index + 1);
        const submission = executor.submissions[index]!; runIds.push(submission.submit.runId);
        await expect.poll(() => submission.code).toBe(`var height = ${height}d;`);
        await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${submission.submit.runId}`)).json()).outcome).toBe('succeeded');
        await page.keyboard.press('Escape'); await expect(page.getByRole('dialog', { name: /iteration-program/ })).toHaveCount(0);
      }
      // Compare and adopt use the visible output choices, not API-injected placements.
      // The canvas menu has no target-less compare entry any more; the selected card's 「方案版本对比」 opens it.
      await selectCard(card);
      await details(page).getByRole('button', { name: '方案版本对比', exact: true }).click();
      const comparison = page.getByRole('complementary', { name: '版本对比与变体评估' });
      await expect(comparison).toBeInViewport({ ratio: 1 });
      const models = comparison.getByLabel('方案 A', { exact: true }).locator('option').filter({ hasText: '参数模型.glb' });
      await expect(models).toHaveCount(2);
      const choices = await models.evaluateAll(options => options.map(x => (x as HTMLOptionElement).value));
      await comparison.getByLabel('方案 A', { exact: true }).selectOption(choices[0]!);
      await comparison.getByLabel('方案 B', { exact: true }).selectOption(choices[1]!);
      await expect(comparison.locator('.model-viewer[data-state="ready"]')).toHaveCount(2);
      await comparison.getByRole('button', { name: '将 方案 B 设为唯一设计基准', exact: true }).click();
      await expect(comparison).toContainText('已采用');
      const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
      expect(area.runRefs).toEqual(expect.arrayContaining(runIds));
      expect(area.adoptedRefs).toHaveLength(1);
      expect(`${area.adoptedRefs[0].artifactId}@${area.adoptedRefs[0].version}`).toBe(choices[1]);
      expect(executor.submissions).toHaveLength(2); expect(executor.errors.map(String)).toEqual([]);
      await reportJourney(page, 'parameters-compare-adopt', { runIds, choices, adoptedRefs: area.adoptedRefs }, journey);
    } finally { executor.close(); }
  });
});
