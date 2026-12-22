// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { test, expect, type Page, type Route } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { CanvasTaskArea, ConversationWorkingSet, DesignBindingSnapshot, DesignWorkflowRun, DesignWorkflowRunAvailability, DesignWorkflowRunProjection, DesignWorkflowSnapshot } from '@aimo/contracts';
import { assertContract } from '@aimo/contracts';
import { openTaskLog, authenticatedMutation, canvasMenu, cardMenu, currentProjectId, submitIntent } from './workflow-helpers.js';
import { workspace } from './canvas-helpers.js';

/*
 * Canvas 6.5 "rerun with the edited draft": from the workflow run panel the saved draft is re-frozen (a real
 * snapshot through the real freeze route), its document role is bound again, the service previews what the new
 * snapshot recomputes and one rerun is admitted. The browser test server has no paired Windows host, so the
 * working-set document, the binding freeze, the workflow-run reads and the preview/rerun admission are answered by
 * contract-validated doubles; the runs, task area, workflow, draft and snapshots are real service state.
 */
const card = (page: Page, title: string) => page.locator('.design-resource-card').filter({ hasText: title });
const panel = (page: Page) => page.getByRole('dialog', { name: /工作流运行/ });
const layers = (page: Page) => page.getByRole('navigation', { name: '画布层级' });
const rhinoRole = { roleId: 'model', title: '编辑 Rhino 模型', targetKind: 'Rhino', scope: 'RhinoDocument', use: 'edit', requiredOperations: [] };
const step = (id: string) => ({ instanceId: id, kind: 'action', title: `步骤 ${id.toUpperCase()}`, ports: [], documentRoleId: 'model' });
const chain = (ids: string[]) => ids.slice(1).map((id, index) => ({ relationId: `dep-${ids[index]}-${id}`, kind: 'depends_on', source: { nodeId: ids[index] }, target: { nodeId: id } }));
const target = { kind: 'host_selector', deviceId: 'device-e2e', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '00000000-0000-4000-8000-000000000002', targetGeneration: 1 };

async function realRun(page: Page, area: CanvasTaskArea, intent: string): Promise<string> {
  let created: Awaited<ReturnType<typeof authenticatedMutation>> | undefined;
  for (let attempt = 0; attempt < 5 && created?.status() !== 202; attempt++) {
    const board = await (await page.request.get(`/api/v1/boards/${area.boardId}`)).json();
    created = await authenticatedMutation(page, `/api/v1/conversations/${area.discussionRefs[0]}/runs`, 'POST', { clientRequestId: randomUUID(), intent, boardId: area.boardId, expectedBoardRevision: board.revision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  }
  expect(created!.status(), await created!.text()).toBe(202);
  const runId = (await created!.json()).runId as string;
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).phase, { timeout: 20000 }).toBe('terminal');
  return runId;
}

test('a run is rerun on the re-frozen edited draft with its document bound again, once, beside its source', async ({ page }) => {
  test.setTimeout(120_000);
  await workspace(page, 'Workflow rerun on edited draft');
  const projectId = await currentProjectId(page);

  // A saved three-step workflow a → b → c, frozen as the real snapshot the source run executed.
  await canvasMenu(page, '新建工作流…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('外立面流程');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await expect(layers(page)).toContainText('外立面流程');
  const workflowId = (await (await page.request.get(`/api/v1/projects/${projectId}/design-workflows`)).json()).workflows[0].workflowId as string;
  const patch = (expectedRevision: number, ids: string[]) => authenticatedMutation(page, `/api/v1/design-workflows/${workflowId}`, 'PATCH', { expectedRevision, title: '外立面流程', documentRoles: [rhinoRole], nodes: ids.map(step), relations: chain(ids), publicPorts: [] });
  expect((await patch(0, ['a', 'b', 'c'])).ok()).toBeTruthy();
  const frozen = await authenticatedMutation(page, `/api/v1/design-workflows/${workflowId}/snapshots`, 'POST', { expectedRevision: 1, clientRequestId: randomUUID() });
  expect(frozen.ok(), await frozen.text()).toBeTruthy();
  const sourceSnapshot = assertContract<DesignWorkflowSnapshot>('DesignWorkflowSnapshot', await frozen.json());
  await layers(page).locator('.breadcrumb-item-btn').first().click();

  // The source run (a real task of the area) and the run the admission double will return.
  const accepted = page.waitForResponse(value => value.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(value.url()));
  await submitIntent(page, '[E2E:no-file] 首次运行');
  const source = (await (await accepted).json()).receipt.runId as string;
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${source}`)).json()).phase, { timeout: 20000 }).toBe('terminal');
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json() as CanvasTaskArea;
  const rerun = await realRun(page, area, '[E2E:no-file] 按新定义重跑');

  // After the run the draft gains step D after C (revision 2); the source run keeps its frozen snapshot.
  expect((await patch(1, ['a', 'b', 'c', 'd'])).ok()).toBeTruthy();

  const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const conversationId = area.discussionRefs[0]!;
  await page.route(`**/api/v1/conversations/${conversationId}/working-set`, async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const real = await (await route.fetch()).json() as ConversationWorkingSet;
    return json(route, assertContract('ConversationWorkingSet', { ...real, entries: [...real.entries, { entryId: 'entry-rhino', provenance: 'user', role: 'edit', label: '立面模型.3dm', target }] }));
  });
  const bindingBodies: Array<{ clientRequestId: string; selections: unknown }> = [];
  await page.route(/\/api\/v1\/design-workflow-snapshots\/[^/]+\/bindings$/, route => {
    const body = route.request().postDataJSON() as { clientRequestId: string; selections: unknown; expectedWorkingSetRevision: number };
    bindingBodies.push(body);
    const snapshotId = new URL(route.request().url()).pathname.split('/')[4]!;
    return json(route, assertContract<DesignBindingSnapshot>('DesignBindingSnapshot', { bindingId: 'binding-rebound', snapshotId, projectId, conversationId, principalId: 'browser-test-designer', workingSetRevision: body.expectedWorkingSetRevision, bindings: [], createdAt: new Date().toISOString() }));
  });
  let edited: DesignWorkflowSnapshot | undefined, acceptedRerun = false;
  const previews: Array<Record<string, unknown>> = [], reruns: Array<Record<string, unknown>> = [];
  const base = { affected: false, stale: false, reasons: [], evidenceState: 'verified_history', sourceExecutionIds: [], artifacts: [], reuse: 'history_only' };
  const workflowRun = (runId: string, snapshot: DesignWorkflowSnapshot, createdAt: string): DesignWorkflowRun => assertContract('DesignWorkflowRun', { workflowRunId: runId, projectId, runId, snapshot, inputRefs: [], bindings: [], nodeExecutions: [], createdAt, bindingSnapshotId: runId === source ? 'binding-old' : 'binding-rebound' });
  await page.route(/\/api\/v1\/design-workflow-runs\//, async (route, request) => {
    const path = new URL(request.url()).pathname.replace('/api/v1/design-workflow-runs/', '');
    if (path === 'rerun/preview') {
      const body = request.postDataJSON() as Record<string, unknown>; previews.push(body);
      return json(route, assertContract<DesignWorkflowRunProjection>('DesignWorkflowRunProjection', { workflowRunId: source, snapshotId: String(body.snapshotId), comparedSnapshotId: sourceSnapshot.snapshotId, mode: 'preview', affectedInstancePaths: [['d']], nodes: [
        ...['a', 'b', 'c'].map(id => ({ ...base, instancePath: [id] })), { ...base, instancePath: ['d'], affected: true, stale: true, reasons: ['definition_changed'], evidenceState: 'unverified', reuse: 'not_applicable' },
      ] }));
    }
    if (path === 'rerun') {
      reruns.push(request.postDataJSON() as Record<string, unknown>);
      await new Promise(resolve => setTimeout(resolve, 1500));
      acceptedRerun = true;
      return json(route, workflowRun(rerun, edited!, '2026-09-25T02:00:00.000Z'));
    }
    const [runId, view] = path.split('/');
    if (runId !== source && !(runId === rerun && acceptedRerun)) return route.continue();
    const snapshot = runId === source ? sourceSnapshot : edited!, ids = runId === source ? ['a', 'b', 'c'] : ['a', 'b', 'c', 'd'];
    if (!view) return json(route, workflowRun(runId!, snapshot, runId === source ? '2026-09-25T01:00:00.000Z' : '2026-09-25T02:00:00.000Z'));
    if (view === 'availability') {
      const reasons = runId === source ? ['binding_not_current'] : [];
      return json(route, assertContract<DesignWorkflowRunAvailability>('DesignWorkflowRunAvailability', { workflowRunId: runId, archived: true, viewable: true, runnable: !reasons.length, reasons, nodes: ids.map(id => ({ instancePath: [id], archived: true, viewable: true, runnable: !reasons.length, reasons })) }));
    }
    if (view === 'projection') return json(route, assertContract('DesignWorkflowRunProjection', { workflowRunId: runId, snapshotId: snapshot.snapshotId, mode: 'accepted', affectedInstancePaths: runId === source ? [] : [['d']], ...(runId === source ? {} : { sourceWorkflowRunId: source }), nodes: ids.map(id => ({ ...base, instancePath: [id], ...(id === 'd' && runId !== source ? { affected: true, stale: true, reasons: ['accepted_rerun'], evidenceState: 'unverified', reuse: 'not_applicable' } : {}) })) }));
    return route.continue();
  });
  await page.reload();
  await expect(page.getByRole('region', { name: '分层设计画布' })).toBeVisible();

  // The source run cannot be rerun on its old snapshot: its frozen binding is no longer current.
  const sourceCard = card(page, '首次运行');
  await openTaskLog(sourceCard);
  await expect(sourceCard.getByRole('group', { name: '工作流运行' })).toContainText('工作流 · 第 1 次运行');
  await cardMenu(page, sourceCard, '变体与局部重跑…');
  const limits = panel(page).getByRole('region', { name: '重跑条件' });
  await expect(limits).toContainText('冻结时的文档绑定已失效，需重新绑定后才能重跑');

  // Choose the saved draft: a real freeze of revision 2, nothing bound or dispatched yet.
  const definition = panel(page).getByRole('region', { name: '重跑使用的定义' });
  await expect(definition.getByRole('combobox', { name: '重跑使用的定义' })).toContainText('当前草稿（第 2 版，重新冻结）');
  const freeze = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(`/design-workflows/${workflowId}/snapshots`));
  await definition.getByRole('combobox', { name: '重跑使用的定义' }).selectOption('draft');
  const freezeResponse = await freeze;
  expect(freezeResponse.status()).toBe(200);
  edited = assertContract<DesignWorkflowSnapshot>('DesignWorkflowSnapshot', await freezeResponse.json());
  expect(edited.snapshotId).not.toBe(sourceSnapshot.snapshotId);
  await expect(definition).toContainText(`已冻结草稿第 2 版 · 快照 ${edited.snapshotId.slice(0, 8)} · 4 个执行步骤`);
  await expect(definition).toContainText('将使用：立面模型.3dm');
  await expect(limits).toContainText('将以重新冻结的定义和重新绑定的文档重跑');
  expect(bindingBodies, 'choosing a definition binds nothing').toHaveLength(0);

  // Preview binds the document once and shows the step the new definition adds; then one rerun is admitted.
  const submit = panel(page).getByRole('button', { name: '以新定义重跑', exact: true });
  await expect(submit).toBeDisabled();
  await panel(page).getByRole('button', { name: '预览受影响步骤', exact: true }).click();
  await expect(panel(page).getByLabel('新定义中新增的步骤')).toContainText('步骤 D');
  expect(previews[0]).toMatchObject({ sourceWorkflowRunId: source, snapshotId: edited.snapshotId, bindingId: 'binding-rebound', fromInstancePaths: [] });
  await submit.dblclick();
  await expect(panel(page)).toContainText('已受理重跑（第 2 次运行，使用重新冻结的草稿）', { timeout: 10000 });
  expect(reruns, 'a double click admits one rerun').toHaveLength(1);
  expect(reruns[0]).toMatchObject({ sourceWorkflowRunId: source, snapshotId: edited.snapshotId, bindingId: 'binding-rebound', fromInstancePaths: [] });
  expect(new Set(bindingBodies.map(value => value.clientRequestId)).size, 'preview and rerun reuse one binding identity').toBe(1);
  expect(bindingBodies[0]!.selections).toEqual([{ instancePath: [], roleId: 'model', entryId: 'entry-rhino' }]);
  await page.keyboard.press('Escape');

  // The new run joins the area once beside its source; the source now reads as updated by it.
  await expect.poll(async () => ((await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()) as CanvasTaskArea).runRefs.filter(id => id === rerun).length).toBe(1);
  await openTaskLog(card(page, '按新定义重跑'));
  await expect(card(page, '按新定义重跑').getByRole('group', { name: '工作流运行' })).toContainText('第 2 次运行');
  await expect(card(page, '首次运行').getByRole('group', { name: '工作流运行' })).toContainText('已由第 2 次运行更新');
});
