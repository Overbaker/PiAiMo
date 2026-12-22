// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect, type Page, type Route } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { Artifact, CanvasTaskArea, DesignWorkflowRun, DesignWorkflowRunAvailability, DesignWorkflowRunControls, DesignWorkflowRunProjection, DesignWorkflowSnapshot } from '@aimo/contracts';
import { assertContract } from '@aimo/contracts';
import { openTaskLog, authenticatedMutation, canvasMenu, cardMenu, currentProjectId, submitIntent, uploadThroughBrowser } from './workflow-helpers.js';
import { workspace } from './canvas-helpers.js';
import { scenarioPng } from './scenario-assets.js';

/*
 * Workflow runs need a paired Windows host to execute, which the browser test server does not have. The
 * run, workflow, snapshot, board, task areas, artifacts and adoption are real service state; only the four
 * workflow-run reads and the rerun/preview admission are answered by a contract-validated double that keeps
 * the service's semantics (a rerun marks affected steps stale until their new results are verified).
 */
const card = (page: Page, title: string) => page.locator('.design-resource-card').filter({ hasText: title });
const panel = (page: Page) => page.getByRole('dialog', { name: /工作流运行/ });
const step = (page: Page, title: string) => panel(page).getByRole('list', { name: '流程步骤' }).getByRole('listitem', { name: title, exact: true });

async function startTask(page: Page, intent: string): Promise<string> {
  const response = page.waitForResponse(value => value.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(value.url()));
  await submitIntent(page, intent);
  const runId = (await (await response).json()).receipt.runId as string;
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).phase, { timeout: 20000 }).toBe('terminal');
  return runId;
}

interface Double {
  snapshot: DesignWorkflowSnapshot; source: string; rerun: string; first: Artifact; second: Artifact;
  runnable: boolean; accepted: boolean; verified: boolean; rerunBodies: unknown[]; previews: number;
}

function workflowRun(double: Double, runId: string, createdAt: string): DesignWorkflowRun {
  return assertContract<DesignWorkflowRun>('DesignWorkflowRun', { workflowRunId: runId, projectId: double.snapshot.projectId, runId, snapshot: double.snapshot, inputRefs: [], bindings: [], nodeExecutions: [], createdAt, bindingSnapshotId: 'binding-e2e' });
}
const evidence = (artifact: Artifact, runId: string) => ({ artifactRef: { artifactId: artifact.artifactId, version: artifact.version }, contentHash: artifact.contentHash, sourceRunId: runId, sourceExecutionId: `exec-${artifact.artifactId}` });
function projectionOf(double: Double, runId: string): DesignWorkflowRunProjection {
  const base = { affected: false, stale: false, reasons: [], evidenceState: 'verified_history', sourceExecutionIds: [], reuse: 'history_only' };
  if (runId === double.source) return assertContract('DesignWorkflowRunProjection', { workflowRunId: runId, snapshotId: double.snapshot.snapshotId, mode: 'accepted', affectedInstancePaths: [], nodes: [
    { ...base, instancePath: ['a'], artifacts: [] }, { ...base, instancePath: ['b'], artifacts: [evidence(double.first, runId)] }, { ...base, instancePath: ['c'], artifacts: [] },
  ] });
  const pending = !double.verified;
  const rerun = (instancePath: string[], artifacts: unknown[]) => ({ ...base, instancePath, affected: true, stale: pending, reasons: ['accepted_rerun'], evidenceState: pending ? 'unverified' : 'verified_history', reuse: 'not_applicable', artifacts: pending ? [] : artifacts });
  return assertContract('DesignWorkflowRunProjection', { workflowRunId: runId, snapshotId: double.snapshot.snapshotId, sourceWorkflowRunId: double.source, mode: 'accepted', affectedInstancePaths: [['b'], ['c']], nodes: [
    { ...base, instancePath: ['a'], artifacts: [] }, rerun(['b'], [evidence(double.second, runId)]), rerun(['c'], []),
  ] });
}
function availabilityOf(double: Double, runId: string): DesignWorkflowRunAvailability {
  const reasons = runId === double.source && !double.runnable ? ['binding_not_current', 'source_host_offline'] : [];
  const nodes = ['a', 'b', 'c'].map(id => ({ instancePath: [id], archived: true, viewable: true, runnable: !reasons.length, reasons }));
  return assertContract('DesignWorkflowRunAvailability', { workflowRunId: runId, archived: true, viewable: true, runnable: !reasons.length, reasons, nodes });
}
function controlsOf(runId: string): DesignWorkflowRunControls {
  const target = { kind: 'host_selector', deviceId: 'device-e2e', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '00000000-0000-4000-8000-000000000002', targetGeneration: 1 };
  return assertContract('DesignWorkflowRunControls', {
    workflowRunId: runId, runPhase: 'terminal', runOutcome: 'succeeded',
    scheduling: { order: 'durable_dag', workPackageId: 'wp-e2e', activeInstancePath: null, delegation: 'none', workerExecutionIds: [], writers: [{ target, instancePaths: [['b'], ['c']], otherActiveRuns: [{ workflowRunId: 'other-run', instancePaths: [['x']] }] }] },
    cancel: { state: 'none', requested: false, modelStopped: false, executions: [] }, workerUsage: null,
    nodes: ['a', 'b', 'c'].map(id => ({ instancePath: [id], effects: id === 'a' ? 'read_only' : 'writes_host', stepStatus: 'completed', executionIds: [] })), adoption: [],
  });
}

async function installDouble(page: Page, double: Double): Promise<void> {
  const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route(/\/api\/v1\/design-workflow-runs\//, async (route, request) => {
    const path = new URL(request.url()).pathname.replace('/api/v1/design-workflow-runs/', '');
    if (path === 'rerun/preview') {
      double.previews++;
      const base = { affected: false, stale: false, reasons: [], evidenceState: 'verified_history', sourceExecutionIds: [], artifacts: [], reuse: 'history_only' };
      return json(route, { workflowRunId: double.source, snapshotId: double.snapshot.snapshotId, comparedSnapshotId: double.snapshot.snapshotId, mode: 'preview', affectedInstancePaths: [['b'], ['c']], nodes: [
        { ...base, instancePath: ['a'] }, { ...base, instancePath: ['b'], affected: true, stale: true, reasons: ['selected'], reuse: 'not_applicable' }, { ...base, instancePath: ['c'], affected: true, stale: true, reasons: ['upstream_changed'], reuse: 'not_applicable' },
      ] });
    }
    if (path === 'rerun') {
      double.rerunBodies.push(request.postDataJSON());
      // Admission takes a while, long enough to leave the layer and come back while it is pending.
      await new Promise(resolve => setTimeout(resolve, 2500));
      double.accepted = true;
      return json(route, workflowRun(double, double.rerun, '2026-09-24T02:00:00.000Z'));
    }
    const [runId, view] = path.split('/');
    const known = runId === double.source || runId === double.rerun && double.accepted;
    if (!known) return route.continue();
    if (!view) return json(route, workflowRun(double, runId!, runId === double.source ? '2026-09-24T01:00:00.000Z' : '2026-09-24T02:00:00.000Z'));
    if (view === 'availability') return json(route, availabilityOf(double, runId!));
    if (view === 'projection') return json(route, projectionOf(double, runId!));
    if (view === 'controls') return json(route, controlsOf(runId!));
    return route.continue();
  });
}

test('workflow runs show rerun limits, rerun affected steps once across layers, mark stale outputs and adopt a variant', async ({ page }) => {
  test.setTimeout(120_000);
  await workspace(page, 'Workflow reruns');
  const projectId = await currentProjectId(page);
  const first = await uploadThroughBrowser(page, 'facade-v1.png', 'image/png', scenarioPng('revision-a'));
  const second = await uploadThroughBrowser(page, 'facade-v2.png', 'image/png', scenarioPng('revision-b'));
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');

  // A saved three-step workflow (a → b → c) placed on the root canvas, frozen as a real snapshot.
  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('外立面流程');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText('外立面流程');
  const workflowId = (await (await page.request.get(`/api/v1/projects/${projectId}/design-workflows`)).json()).workflows[0].workflowId as string;
  const nodes = ['a', 'b', 'c'].map(id => ({ instanceId: id, title: `步骤 ${id.toUpperCase()}`, kind: 'action', ports: [] }));
  const relations = [['a', 'b'], ['b', 'c']].map(([source, target]) => ({ relationId: `dep-${source}-${target}`, kind: 'depends_on', source: { nodeId: source }, target: { nodeId: target } }));
  const patched = await authenticatedMutation(page, `/api/v1/design-workflows/${workflowId}`, 'PATCH', { expectedRevision: 0, title: '外立面流程', nodes, relations, publicPorts: [] });
  expect(patched.ok(), await patched.text()).toBeTruthy();
  const frozen = await authenticatedMutation(page, `/api/v1/design-workflows/${workflowId}/snapshots`, 'POST', { expectedRevision: 1, clientRequestId: randomUUID() });
  expect(frozen.ok(), await frozen.text()).toBeTruthy();
  const snapshot = assertContract<DesignWorkflowSnapshot>('DesignWorkflowSnapshot', await frozen.json());
  await page.getByRole('navigation', { name: '画布层级' }).locator('.breadcrumb-item-btn').first().click();

  // Two real runs: the accepted workflow run and the run the rerun admission will return.
  const source = await startTask(page, '[E2E:no-file] 首次运行');
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea;
  // The canvas may still be projecting the first run onto the board; submit against the current revision.
  let created = undefined as Awaited<ReturnType<typeof authenticatedMutation>> | undefined;
  for (let attempt = 0; attempt < 5 && created?.status() !== 202; attempt++) {
    const board = await (await page.request.get(`/api/v1/boards/${area.boardId}`)).json();
    created = await authenticatedMutation(page, `/api/v1/conversations/${area.discussionRefs[0]}/runs`, 'POST', { clientRequestId: randomUUID(), intent: '[E2E:no-file] 局部重跑', boardId: area.boardId, expectedBoardRevision: board.revision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  }
  expect(created!.status(), await created!.text()).toBe(202);
  const rerun = (await created!.json()).runId as string;
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${rerun}`)).json()).phase, { timeout: 20000 }).toBe('terminal');

  const double: Double = { snapshot, source, rerun, first, second, runnable: false, accepted: false, verified: false, rerunBodies: [], previews: 0 };
  await installDouble(page, double);
  await page.reload();
  await expect(page.getByRole('region', { name: '分层设计画布' })).toBeVisible();

  // The run's card says which run it is and that a rerun is limited now; history stays viewable.
  const sourceCard = card(page, '首次运行');
  await openTaskLog(sourceCard);
  await expect(sourceCard.getByRole('group', { name: '工作流运行' })).toContainText('工作流 · 第 1 次运行');
  await expect(sourceCard.getByLabel(/^重跑受限：冻结时的文档绑定已失效/)).toBeVisible();
  await cardMenu(page, sourceCard, '变体与局部重跑…');
  const limits = panel(page).getByRole('region', { name: '重跑条件' });
  await expect(limits).toContainText('冻结时的文档绑定已失效，需重新绑定后才能重跑');
  await expect(limits).toContainText('绑定的宿主当前离线');
  await expect(limits).toContainText('历史结果仍可查看与采用。');
  await expect(panel(page).getByRole('checkbox', { name: '选择重跑 步骤 B' })).toBeDisabled();
  const constraints = panel(page).getByRole('region', { name: '执行约束' });
  await expect(constraints).toContainText('步骤按固定依赖执行，独立读取可并行，同一文档的写入依次执行');
  await expect(constraints).toContainText('Rhino 文档：本运行 2 个写入步骤依次写入');
  await expect(constraints).toContainText('Rhino 文档：另有 1 个未结束的工作流运行写入同一文档，写入串行进行');
  await expect(step(page, '步骤 B').getByRole('list', { name: '步骤 B 的变体' })).toContainText('第 1 次运行 · facade-v1.png · v1');

  // The host is back: the same read now allows a rerun; preview shows the downstream step it pulls in.
  double.runnable = true;
  await panel(page).getByRole('button', { name: '刷新状态', exact: true }).click();
  await expect(limits).toContainText('可选择步骤重跑');
  await panel(page).getByRole('checkbox', { name: '选择重跑 步骤 B' }).check();
  const submit = panel(page).getByRole('button', { name: '从所选步骤重跑', exact: true });
  await expect(submit).toBeDisabled();
  await panel(page).getByRole('button', { name: '预览受影响步骤', exact: true }).click();
  await expect(panel(page)).toContainText('预览：将重新执行 2 个步骤');
  await expect(step(page, '步骤 C')).toContainText('将重新执行：上游将更新');
  await submit.click();
  await expect(panel(page).getByRole('button', { name: '正在提交重跑…', exact: true })).toBeDisabled();

  // Leave for the workflow layer while admission is pending, come back and try again: still one request.
  await page.keyboard.press('Escape');
  await card(page, '外立面流程').locator('header').dblclick();
  await expect(page.getByRole('navigation', { name: '画布层级' })).toContainText('外立面流程');
  await page.getByRole('navigation', { name: '画布层级' }).locator('.breadcrumb-item-btn').first().click();
  await cardMenu(page, card(page, '首次运行'), '变体与局部重跑…');
  await panel(page).getByRole('checkbox', { name: '选择重跑 步骤 B' }).check();
  await panel(page).getByRole('button', { name: '预览受影响步骤', exact: true }).click();
  await expect(panel(page)).toContainText('预览：将重新执行 2 个步骤');
  // The same selection is still being admitted: the reopened panel joins it instead of offering a second submission.
  await expect(panel(page).getByRole('button', { name: '正在提交重跑…', exact: true })).toBeDisabled();
  await expect.poll(() => double.accepted, { timeout: 10000 }).toBe(true);
  await expect(panel(page)).toContainText('已受理重跑（第 2 次运行）');
  expect(double.rerunBodies).toHaveLength(1);
  expect(double.rerunBodies[0]).toMatchObject({ sourceWorkflowRunId: source, snapshotId: snapshot.snapshotId, bindingId: 'binding-e2e', fromInstancePaths: [['b']] });
  await page.keyboard.press('Escape');

  // The accepted run joins the area once, beside its source; affected steps and outputs are marked stale.
  await expect.poll(async () => ((await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()) as CanvasTaskArea).runRefs.filter(id => id === rerun).length).toBe(1);
  const rerunCard = card(page, '局部重跑');
  await openTaskLog(rerunCard);
  await expect(rerunCard.getByRole('group', { name: '工作流运行' })).toContainText('第 2 次运行');
  await openTaskLog(rerunCard);
  await expect(rerunCard.getByRole('group', { name: '工作流运行' })).toContainText('2 个步骤待更新');
  await openTaskLog(card(page, '首次运行'));
  await expect(card(page, '首次运行').getByRole('group', { name: '工作流运行' })).toContainText('已由第 2 次运行更新');
  await expect(card(page, 'facade-v1.png').getByRole('status')).toHaveText(/上游已更新 · 第 2 次运行重算中/);

  // The workflow layer reads the same state: its step cards show the newest run's stale steps.
  await card(page, '外立面流程').locator('header').dblclick();
  await expect(card(page, '步骤 B').getByRole('status')).toContainText('第 2 次运行 · 待更新 1/1');
  await expect(card(page, '步骤 C').getByRole('status')).toContainText('第 2 次运行 · 待更新 1/1');
  await expect(card(page, '步骤 A').getByRole('status')).toContainText('第 2 次运行 · 已完成');
  await page.getByRole('navigation', { name: '画布层级' }).locator('.breadcrumb-item-btn').first().click();
  await openTaskLog(rerunCard);
  await expect(rerunCard.getByRole('group', { name: '工作流运行' })).toContainText('2 个步骤待更新');

  // The service verifies the new results: stale clears from the same reads and the new output is a variant to adopt.
  double.verified = true;
  await rerunCard.getByRole('button', { name: '变体与重跑', exact: true }).click();
  await panel(page).getByRole('button', { name: '刷新状态', exact: true }).click();
  await expect(panel(page)).toContainText('没有待更新的步骤');
  const variants = step(page, '步骤 B').getByRole('list', { name: '步骤 B 的变体' });
  await expect(variants).toContainText('第 1 次运行 · facade-v1.png · v1');
  await expect(variants).toContainText('第 2 次运行 · facade-v2.png · v1');
  await variants.getByRole('button', { name: '采用第 2 次运行的 步骤 B 结果', exact: true }).click();
  await expect(variants.getByText('当前基准', { exact: true })).toBeVisible();
  await expect.poll(async () => ((await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()) as CanvasTaskArea).adoptedRefs).toEqual([{ artifactId: second.artifactId, version: second.version }]);
  await page.keyboard.press('Escape');
  await expect(card(page, 'facade-v1.png').getByRole('status')).toHaveText(/第 2 次运行已有新结果/);
  await openTaskLog(rerunCard);
  await expect(rerunCard.getByRole('group', { name: '工作流运行' })).not.toContainText('待更新');
  expect(double.rerunBodies).toHaveLength(1);
  expect(double.previews).toBeGreaterThanOrEqual(1);
});
