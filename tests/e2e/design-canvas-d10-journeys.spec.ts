// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { provisionFixtureScope } from './scope-fixture.js';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { authenticatedMutation, canvasMenu, cardMenu, currentProjectId, details, openScenarioProject, openTaskDrawer, removeCard, selectCard, submitIntent, uploadThroughBrowser, useAsInput } from './workflow-helpers.js';
import { addCandidateDocument, connectDocumentDevice, placeCandidateDocument, workspace } from './canvas-helpers.js';
import { parameterExecutor } from './parameter-fixture.js';
import { D10_SIZES, finishJourney, named, startJourney } from './d10-journey.js';

/**
 * D10 journeys 4–9 (canvas-centered workbench task 7.2); journeys 1–3 are measured by design-canvas-d10*.spec.ts
 * with the same meter. Fixture setup (login, project, uploads, device pairing) happens before `startJourney`.
 */
const cardNamed = (page: Page, name: string): Locator => page.locator('.design-resource-card').filter({ hasText: name });
const taskCard = (page: Page, text: string): Locator => page.locator('.design-resource-card.kind-task').filter({ hasText: text });
const run = async (page: Page, runId: string) => (await page.request.get(`/api/v1/runs/${runId}`)).json();

async function startTask(page: Page, intent: string) {
  const response = page.waitForResponse(value => value.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(value.url()));
  await submitIntent(page, intent);
  const accepted = await response; expect(accepted.status()).toBe(200);
  return await accepted.json();
}

async function closeTaskDrawer(page: Page): Promise<void> {
  const drawer = page.getByRole('complementary', { name: '任务与文件' });
  if (await drawer.isVisible()) await drawer.getByRole('button', { name: '收起任务面板', exact: true }).click();
  await expect(drawer).toBeHidden();
}

async function nameDialog(page: Page, value: string): Promise<void> {
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill(value);
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
}

async function authorizeDocument(page: Page, name: string, role: '允许修改' | '放到画布'): Promise<void> {
  const drawer = await openTaskDrawer(page);
  if (role === '放到画布') await placeCandidateDocument(page, name); else await addCandidateDocument(page, name, 'edit');
  await closeTaskDrawer(page);
}

for (const viewport of D10_SIZES) test.describe(`D10 journeys ${viewport.width}x${viewport.height}`, () => {
  test.use({ viewport });

  test('4. three same-name documents are fixed by one candidate choice on the task card', async ({ page }) => {
    test.setTimeout(90_000);
    await workspace(page, `D10 same-name ${viewport.width}`);
    const connection = await connectDocumentDevice(page, 3);
    try {
      const journey = await startJourney(page, 'same-name-documents');
      const accepted = await startTask(page, '[E2E:target-action] 编辑 Massing\nCandidates: ' + JSON.stringify(connection.targets)), runId = accepted.receipt.runId;
      const card = taskCard(page, '编辑 Massing');
      const candidates = card.getByRole('group', { name: '选择要编辑的 Massing 文档' }).getByRole('button');
      await expect(candidates).toHaveCount(3, { timeout: 15000 });
      const labels = await candidates.allTextContents();
      const previews = await card.locator('.design-target-candidates img, .design-target-candidates canvas').count();
      await candidates.nth(1).click();
      await expect.poll(async () => (await run(page, runId)).phase).toBe('terminal');
      const selected = (await (await page.request.get(`/api/v1/conversations/${accepted.receipt.conversationId}`)).json()).messages.findLast((message: any) => message.role === 'assistant' && message.text.includes('目标身份已固定'))?.text;
      await expect(card.locator('.design-target-candidates')).toHaveCount(0);
      await finishJourney(journey, {
        d10: '一次候选选择即可完成明确范围；没有假预览或偷偷换目标',
        checks: m => [
          { name: 'candidateSelections', measured: named(m, /^Massing ·/), max: 1, min: 1 },
          { name: 'actionsAfterSubmit', measured: m.actions.length - 1, max: 1 },
          { name: 'candidatesDistinguishable', pass: new Set(labels).size === 3 },
          { name: 'noFakePreview', measured: previews, max: 0 },
          { name: 'exactChosenTarget', pass: selected === '目标身份已固定：Massing · ' + connection.targets[1]!.documentId.slice(0, 8) },
        ],
        evidence: { runId, labels, selected },
      });
    } finally { connection.socket.terminate(); }
  });

  test('5. two task areas: a running task in A never leaks into or moves the view of area B', async ({ page }) => {
    test.setTimeout(90_000);
    await workspace(page, `D10 two areas ${viewport.width}`, true);
    const areaA = await page.getByLabel('当前任务区').inputValue();
    let accepts = 0;
    page.on('request', request => { if (request.method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(request.url())) accepts++; });
    const journey = await startJourney(page, 'two-task-areas');
    const reference = cardNamed(page, '场地参考.png');
    await selectCard(reference);
    await useAsInput(page, reference);
    const accepted = await startTask(page, '[E2E:preview-hold] 方案 A 生成中'), runId = accepted.receipt.runId;
    const frozen = (await run(page, runId)).frozenInput;
    await canvasMenu(page, '新建任务区…'); await nameDialog(page, '方案 B');
    await expect(page.getByLabel('当前任务区')).not.toHaveValue(areaA);
    const areaB = await page.getByLabel('当前任务区').inputValue();
    const intent = page.getByLabel('设计意图', { exact: true });
    await intent.fill('方案 B 草稿'); await intent.blur();
    await expect(intent).toHaveValue('方案 B 草稿'); // Per-turn drafts are client state, not the server area's single draft field.
    const viewportBefore = await page.locator('.react-flow__viewport').getAttribute('style');
    // Area A's task progresses while B is being viewed.
    await expect.poll(async () => (await run(page, runId)).phase, { timeout: 15000 }).toBe('waiting_input');
    await page.waitForTimeout(600);
    const viewportAfter = await page.locator('.react-flow__viewport').getAttribute('style');
    const stayedInB = await page.getByLabel('当前任务区').inputValue() === areaB;
    const bPills = await page.getByRole('list', { name: '本轮引用' }).locator('.aimo-dock-ref-pill').count();
    const bHasTaskA = await taskCard(page, '方案 A 生成中').count();
    await page.getByLabel('当前任务区').selectOption(areaA);
    await expect(taskCard(page, '方案 A 生成中')).toBeVisible();
    await page.getByLabel('当前任务区').selectOption(areaB);
    await expect(intent).toHaveValue('方案 B 草稿');
    const bDraftKept = await intent.inputValue() === '方案 B 草稿';
    const areaBState = await (await page.request.get(`/api/v1/task-areas/${areaB}`)).json();
    const after = await run(page, runId);
    await finishJourney(journey, {
      d10: '没有串上下文、丢草稿、重复受理或视角跳转',
      checks: () => [
        { name: 'acceptedSubmissions', measured: accepts, max: 1, min: 1 },
        { name: 'noViewportJumpWhileOtherAreaRuns', pass: viewportBefore === viewportAfter && stayedInB },
        { name: 'areaBHasNoAreaAInputsOrTask', pass: bPills === 0 && bHasTaskA === 0 && areaBState.runRefs.length === 0 },
        { name: 'areaBDraftKept', pass: bDraftKept },
        { name: 'runInputFrozen', pass: JSON.stringify(after.frozenInput) === JSON.stringify(frozen) },
      ],
      evidence: { runId, areaA, areaB, viewportBefore, viewportAfter },
    });
    await page.getByLabel('当前任务区').selectOption(areaA);
    await (await openTaskDrawer(page)).locator('.design-task-row').getByRole('button', { name: '取消任务', exact: true }).click();
    await expect.poll(async () => (await run(page, runId)).outcome).toBe('cancelled');
  });

  test('6a. an offline live document shows its state and next step on its own card', async ({ page }) => {
    test.setTimeout(90_000);
    await workspace(page, `D10 offline ${viewport.width}`);
    const connection = await connectDocumentDevice(page, 1, false, '设计电脑');
    try {
      await authorizeDocument(page, 'Massing', '放到画布');
      const card = cardNamed(page, 'Massing');
      await expect(card).toBeVisible();
      const journey = await startJourney(page, 'offline-unknown-stale', 'offline');
      connection.socket.terminate();
      await expect.poll(async () => (await (await page.request.get('/api/v1/devices')).json()).devices.find((value: { deviceId: string }) => value.deviceId === connection.deviceId)?.connectionState).toBe('offline');
      await expect(card).toContainText('离线', { timeout: 15000 });
      const cardState = await card.innerText();
      await selectCard(card);
      await expect(details(page)).toContainText('设备离线或文档已关闭；保留卡片身份，可恢复连接后再操作。');
      await finishJourney(journey, {
        d10: '对象旁有准确状态和可行动提示，0 次翻聊天找处理入口',
        checks: m => [
          { name: 'stateOnCard', pass: /离线/.test(cardState) && !/offline/.test(cardState) },
          { name: 'actionsToHint', measured: m.actions.length, max: 1 },
        ],
        evidence: { cardState },
      });
    } finally { connection.socket.terminate(); }
  });

  test('6b. a noncurrent Durable decision revision fails beside its card with a usable next step', async ({ page }) => {
    await workspace(page, `D10 stale ${viewport.width}`, true);
    await useAsInput(page, cardNamed(page, '场地参考.png'));
    const accepted = await startTask(page, '[E2E:progress-claim] 核验这份任务参考'), runId = accepted.receipt.runId;
    const cardDecision = taskCard(page, '核验这份任务参考').locator('.design-task-action');
    const answer = cardDecision.getByRole('button', { name: '继续核验', exact: true });
    await expect(answer).toBeVisible();
    // A whole-row fit can enter preview tier on compact screens; focus the intent before answering.
    await cardMenu(page, taskCard(page, '核验这份任务参考'), '聚焦');
    const before = await run(page, runId), request = before.inputRequest;
    // Keep the actual question open while deterministically exercising a revision-conflicted UI answer.
    const endpoint = `**/api/v1/runs/${runId}/task-actions/*`;
    await page.route(endpoint, route => route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), expectedRevision: request.inputRevision + 1 }) }));
    const journey = await startJourney(page, 'offline-unknown-stale', 'stale-decision');
    const stale = page.waitForResponse(value => value.request().method() === 'POST' && value.url().includes(`/runs/${runId}/task-actions/`));
    await answer.click(); const status = (await stale).status();
    const alert = cardDecision.getByRole('alert'); await expect(alert).toBeVisible();
    const message = (await alert.innerText()).trim(), after = await run(page, runId);
    expect({ revision: after.revision, outcome: after.outcome }).toEqual({ revision: before.revision, outcome: before.outcome });
    await finishJourney(journey, { d10: '对象旁有准确状态和可行动提示，0 次翻聊天找处理入口', checks: m => [
      { name: 'staleRejected', pass: status === 409 },
      { name: 'hintOnSameCard', pass: message.length > 0 && /刷新|重试|已更改|过期|核对/.test(message) },
      { name: 'actionsToHint', measured: m.actions.length, max: 1 },
    ], evidence: { runId, status, message } });
    await page.unroute(endpoint); await answer.click();
    await expect.poll(async () => (await run(page, runId)).outcome).toBe('succeeded');
  });

  test('6c. an unknown native write is visible on the canvas and resolved without a second dispatch', async ({ page }) => {
    test.setTimeout(120_000);
    await openScenarioProject(page, `D10 unknown ${viewport.width}`);
    const program = await uploadThroughBrowser(page, 'Recover.json', 'application/vnd.aimo.parameter-program+json', Buffer.from(JSON.stringify({ schemaVersion: 'aimo/parameter-program/v1', title: 'Recover', execution: { kind: 'operation', name: 'program_test', version: '1.0', baseParameters: {} }, parameters: [{ name: 'height', label: 'Height', type: 'number', default: 12 }], values: { height: 12 }, inputBindings: [] })));
    await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
    const connection = await connectDocumentDevice(page, 1, true, '设计电脑', [], 'mutating');
    try {
      await provisionFixtureScope(page, connection.scopeTargets);
      const areaId = await page.getByLabel('当前任务区').inputValue();
      await expect.poll(async () => (await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()).discussionRefs.length).toBe(1);
      const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
      const board = await (await page.request.get(`/api/v1/boards/${area.boardId}`)).json(), conversationId = area.discussionRefs[0];
      await expect.poll(async () => (await (await page.request.get(`/api/v1/conversations/${conversationId}/working-set`)).json()).entries[0]?.role).toBe('edit');
      // Setup: a saved program run whose native write result is lost (the device answers "unresolved").
      const clientRequestId = randomUUID(), scope = await (await page.request.get(`/api/v1/conversations/${conversationId}/working-set`)).json();
      const response = await authenticatedMutation(page, `/api/v1/task-areas/${areaId}/actions`, 'POST', { clientRequestId, conversationId, expectedAreaRevision: area.revision, expectedWorkingSetRevision: scope.revision, intent: { clientRequestId, intent: '[E2E:unknown-write] Run saved recovery program', boardId: area.boardId, expectedBoardRevision: board.revision, inputArtifactRefs: [], selectionRefs: [], annotations: [], selectedTarget: connection.target, programArtifactRef: { artifactId: program.artifactId, version: program.version } } });
      expect(response.status()).toBe(200); const { receipt } = await response.json();
      await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${receipt.runId}`)).json()).phase).toBe('waiting_input');
      const journey = await startJourney(page, 'offline-unknown-stale', 'unknown-write');
      await page.locator('.react-flow__controls-fitview').click();
      const nativeTask = taskCard(page, 'Run saved recovery program');
      const compact = viewport.width < 1000;
      const decisionSurface = compact ? await openTaskDrawer(page) : nativeTask;
      if (compact) await decisionSurface.evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));
      const question = decisionSurface.getByRole('group', { name: '原执行结果待核查；按同一执行身份核查，不重新派发' });
      await expect(question).toBeVisible();
      const statusText = await decisionSurface.locator('.design-task-action').innerText();
      await question.getByRole('button', { name: '核查原执行', exact: true }).click();
      await expect.poll(async () => (await run(page, receipt.runId)).phase).toBe('terminal');
      expect((await run(page, receipt.runId)).outcome).toBe('succeeded');
      await finishJourney(journey, {
        d10: '对象旁有准确状态和可行动提示，0 次翻聊天找处理入口',
        checks: m => [
          { name: 'stateVisibleOnCanvas', pass: statusText.includes('待核查') },
          { name: 'singleDispatch', measured: connection.executionSubmissions(), max: 1, min: 1 },
          { name: 'reconciliationQueries', measured: connection.reconciliationQueries(), max: 1, min: 1 },
          // D14 adds one explicit task-count disclosure in the compact drawer.
          { name: 'actionsToResolve', measured: m.actions.length, max: compact ? 4 : 3 },
        ],
        evidence: { runId: receipt.runId, statusText },
        notes: ['The bound question explains the unknown result on the canvas. Compact width answers it in the canvas task drawer; desktop answers on the task card. No legacy recovery panel or second dispatch is used.'],
      });
    } finally { connection.socket.terminate(); }
  });

  test('7. variant flow: configure and run variants on the canvas, evaluate, adopt and export the adopted version', async ({ page }) => {
    test.setTimeout(120_000);
    await openScenarioProject(page, `D10 variants ${viewport.width}`);
    const executor = await parameterExecutor(page);
    try {
      const template = await uploadThroughBrowser(page, 'variant-template.cs', 'text/plain', Buffer.from('var height = {{aimo:height}};'));
      await uploadThroughBrowser(page, 'variant-program.json', 'application/json', Buffer.from(JSON.stringify({ schemaVersion: 'aimo/parameter-program/v1', title: '[E2E:program] 变体流程',
        execution: { kind: 'code', lane: 'CSharpCode', templateRef: { artifactId: template.artifactId, version: template.version } },
        parameters: [{ name: 'height', label: '高度', type: 'number', default: 12, minimum: 1, maximum: 50, step: .5, unit: 'm' }], values: { height: 12 }, inputBindings: [] })));
      await provisionFixtureScope(page, executor.targets);
      const areaId = await page.getByLabel('当前任务区').inputValue();
      const card = cardNamed(page, 'variant-program.json');
      const journey = await startJourney(page, 'flow-variant-adopt-export');
      for (const [index, height] of [16, 30].entries()) {
        await card.locator('header').dblclick();
        await page.getByLabel('高度', { exact: true }).fill(String(height));
        await page.getByRole('button', { name: '运行此版本', exact: true }).click();
        await expect.poll(() => executor.submissions.length).toBe(index + 1);
        await expect.poll(async () => (await run(page, executor.submissions[index]!.submit.runId)).outcome).toBe('succeeded');
        await page.keyboard.press('Escape');
      }
      // The canvas menu has no target-less compare entry any more; the selected card's 「方案版本对比」 opens it.
      await selectCard(card);
      await details(page).getByRole('button', { name: '方案版本对比', exact: true }).click();
      const comparison = page.getByRole('complementary', { name: '版本对比与变体评估' });
      const models = comparison.getByLabel('方案 A', { exact: true }).locator('option').filter({ hasText: '参数模型.glb' });
      await expect(models).toHaveCount(2);
      const choices = await models.evaluateAll(options => options.map(x => (x as HTMLOptionElement).value));
      await comparison.getByLabel('方案 A', { exact: true }).selectOption(choices[0]!);
      await comparison.getByLabel('方案 B', { exact: true }).selectOption(choices[1]!);
      await expect(comparison.locator('.model-viewer[data-state="ready"]')).toHaveCount(2);
      await comparison.getByRole('button', { name: '将 方案 B 设为唯一设计基准', exact: true }).click();
      await expect(comparison).toContainText('已采用');
      await comparison.getByRole('button', { name: '关闭方案对比', exact: true }).click();
      await page.getByRole('button', { name: '导出', exact: true }).click();
      const exportDrawer = page.getByRole('complementary', { name: '导出' });
      const [adoptedId, adoptedVersion] = choices[1]!.split('@');
      const adoptedRow = exportDrawer.locator('.stitch-export-files li').filter({ hasText: `参数模型.glb · v${adoptedVersion}` });
      const download = page.waitForEvent('download');
      await adoptedRow.first().getByRole('button', { name: '下载', exact: true }).click();
      const file = await download;
      const areaState = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
      const runs = await Promise.all(executor.submissions.map(value => run(page, value.submit.runId)));
      await finishJourney(journey, {
        d10: '能用画布完成配置和运行，实际依赖、权限、单写与恢复可验证',
        checks: m => [
          { name: 'compareActions', measured: named(m, /^(方案版本对比…?|方案对比)$/), max: 1, min: 1 },
          { name: 'adoptActions', measured: named(m, /^将 方案 [AB] 设为唯一设计基准$/), max: 1, min: 1 },
          { name: 'exportActions', measured: named(m, /^下载$/), max: 1, min: 1 },
          { name: 'singleWritePerVariant', pass: executor.submissions.length === 2 && new Set(executor.submissions.map(value => value.submit.runId)).size === 2 },
          { name: 'exactParameterDependency', pass: executor.submissions[0]!.code === 'var height = 16d;' && executor.submissions[1]!.code === 'var height = 30d;' },
          { name: 'authorizedTargetOnly', pass: runs.every(value => value.frozenInput.selectedTarget?.deviceId === executor.deviceId && value.frozenInput.selectedTarget?.documentId === executor.targets[0]!.documentId) && executor.submissions.every(value => value.submit.target.deviceId === executor.deviceId && value.submit.target.hostInstanceId === executor.targets[0]!.hostInstanceId && value.submit.target.documentId === executor.targets[0]!.documentId) },
          { name: 'adoptedExactVersion', pass: areaState.adoptedRefs.length === 1 && areaState.adoptedRefs[0].artifactId === adoptedId && String(areaState.adoptedRefs[0].version) === adoptedVersion },
          { name: 'exportedAdoptedFile', pass: file.suggestedFilename().endsWith('.glb') },
        ],
        evidence: { runIds: runs.map(value => value.runId), choices, adoptedRefs: areaState.adoptedRefs, download: file.suggestedFilename() },
        notes: ['The variant flow is a canvas parameter program; workflow-graph variants and partial reruns belong to task 6.5 (open).'],
      });
      // Recovery: after a reload the adopted baseline and both runs are still bound to the area.
      await page.reload();
      await expect(page.getByLabel('当前任务区')).toHaveValue(areaId);
      const reloaded = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
      expect(reloaded.adoptedRefs).toEqual(areaState.adoptedRefs);
      expect(reloaded.runRefs).toEqual(expect.arrayContaining(runs.map(value => value.runId)));
      expect(executor.errors.map(String)).toEqual([]);
    } finally { executor.close(); }
  });

  test('8. rename, trash, remove and restore a document while the original run and results stay readable', async ({ page }) => {
    test.setTimeout(120_000);
    await workspace(page, `D10 trash ${viewport.width}`, true);
    let card = cardNamed(page, '场地参考.png');
    await useAsInput(page, card);
    const accepted = await startTask(page, '[E2E:d10] 基于场地参考生成方案'), runId = accepted.receipt.runId;
    await expect(taskCard(page, '基于场地参考生成方案').locator('.task-output-chip')).toHaveText('1 项产出', { timeout: 15000 });
    await expect.poll(async () => (await run(page, runId)).phase).toBe('terminal');
    const frozen = (await run(page, runId)).frozenInput, source = frozen.inputArtifactRefs[0];
    const journey = await startJourney(page, 'document-remove-rename-trash');
    await selectCard(card);
    const properties = details(page);
    await properties.getByRole('button', { name: '重命名', exact: true }).click(); await nameDialog(page, '场地基准图');
    await expect(properties).toContainText('名称已更新；文件字节与历史引用未改变。');
    card = cardNamed(page, '场地基准图'); await expect(card).toBeVisible();
    await properties.getByRole('button', { name: '移入项目回收站', exact: true }).click();
    await expect(properties).toContainText('已移入项目回收站；历史任务和文件字节仍保留。');
    await expect(properties).toContainText('位于项目回收站');
    await cardMenu(page, card, '移出当前任务区…');
    const confirm = page.getByRole('dialog');
    const removalScope = await confirm.innerText();
    await confirm.getByRole('button', { name: '移出', exact: true }).click();
    await expect(card).toHaveCount(0);
    await canvasMenu(page, '从资料库添加…');
    const library = page.getByRole('complementary', { name: '项目资料库' });
    await expect(library).toBeInViewport({ ratio: 1 });
    await library.getByRole('button', { name: /^回收站/ }).click();
    const trashed = library.locator('.design-library-card').filter({ hasText: '场地基准图' });
    await trashed.getByRole('button', { name: '恢复', exact: true }).click(); await expect(trashed).toHaveCount(0);
    await library.getByRole('button', { name: '关闭资料库', exact: true }).click();
    const task = taskCard(page, '基于场地参考生成方案');
    await task.locator('header').dblclick();
    const expanded = page.getByRole('dialog', { name: /基于场地参考生成方案/ });
    await expect(expanded.getByRole('button', { name: /test-pi-revision-a\.png · v1/ })).toBeVisible();
    const after = await run(page, runId);
    const sourceReadable = (await page.request.get(`/api/v1/artifacts/${source.artifactId}?version=${source.version}`)).status();
    const resultRef = after.deliverableRefs[0], resultReadable = (await page.request.get(`/api/v1/artifacts/${resultRef.artifactId}?version=${resultRef.version}`)).status();
    const projectId = await currentProjectId(page);
    const resources = (await (await page.request.get(`/api/v1/projects/${projectId}/design-resources`)).json()).resources;
    const restored = resources.find((value: { title: string }) => value.title === '场地基准图');
    await finishJourney(journey, {
      d10: '一眼辨认作用范围，原运行输入和历史成果仍可读',
      checks: () => [
        { name: 'removalStatesScope', pass: /当前任务区/.test(removalScope) && /不会被删除/.test(removalScope) },
        { name: 'runInputUnchanged', pass: JSON.stringify(after.frozenInput) === JSON.stringify(frozen) },
        { name: 'originalInputReadable', measured: sourceReadable, max: 200, min: 200 },
        { name: 'historicalResultReadable', measured: resultReadable, max: 200, min: 200 },
        { name: 'restoredSameIdentity', pass: !!restored && restored.trashedAt === undefined && restored.artifactRef?.artifactId === source.artifactId },
      ],
      evidence: { runId, removalScope },
    });
    await page.keyboard.press('Escape');
  });

  test('9. a written report is read in full from its task card without the chat history', async ({ page }) => {
    test.setTimeout(90_000);
    await workspace(page, `D10 report ${viewport.width}`);
    const journey = await startJourney(page, 'written-report');
    const accepted = await startTask(page, '[E2E:report] 输出完整设计说明'), runId = accepted.receipt.runId;
    const card = taskCard(page, '输出完整设计说明');
    // The full text opens from the text result card (D16 3.2). A narrow window can leave that card outside the
    // rendered viewport, so the view is fitted programmatically first; that is navigation, not a measured action.
    await expect(card.locator('.task-status-chip')).toHaveClass(/is-completed/, { timeout: 15000 });
    await page.locator('.react-flow__controls-fitview').evaluate(element => (element as HTMLElement).click());
    const textCard = page.locator('.row-output-slot.is-text');
    await expect(textCard.locator('.card-title')).toContainText('设计说明开始', { timeout: 15000 });
    await textCard.locator('.row-text-expand').click();
    const expanded = page.getByRole('dialog', { name: '文字成果', exact: true });
    const delivery = expanded.locator('.row-full-text');
    await expect(delivery).toContainText('设计说明结束');
    const text = await delivery.innerText();
    const paragraphs = text.split('完整设计依据与取舍。').length - 1;
    const deliveredFile = card.locator('.task-output-chip');
    await expect(deliveredFile).toHaveCount(1);
    const fileListed = await deliveredFile.textContent() === '1 项产出';
    await finishJourney(journey, {
      d10: '完整文本仍可读，不能为降低聊天字数遗漏交付',
      checks: m => [
        { name: 'completeText', pass: text.includes('设计说明开始') && text.includes('设计说明结束') && paragraphs === 240 },
        { name: 'deliveredFileListed', pass: fileListed },
        { name: 'actionsToFullText', measured: m.actions.length - 1, max: 1 },
      ],
      evidence: { runId, characters: text.length, paragraphs },
    });
    await page.keyboard.press('Escape');
    // Fit only after the one-action full-text journey; offscreen results are virtualized.
    await canvasMenu(page, '显示全部卡片');
    await expect(page.locator('.row-output-slot.is-text')).toBeVisible();
  });
});
