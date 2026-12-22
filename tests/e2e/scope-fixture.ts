// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import type { TargetAddress } from '@aimo/contracts';
import { authenticatedMutation, currentProjectId, openTaskDrawer } from './workflow-helpers.js';

/** Explicit owner provisioning for native replay fixtures; ordinary document inspection grants no permission. */
export async function provisionFixtureScope(page: Page, targets: TargetAddress[], role: 'edit' | 'read' = 'edit') {
  const areaId = await page.getByLabel('当前任务区').inputValue();
  const area = await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json();
  let conversationId = area.discussionRefs[0];
  if (!conversationId) {
    const created = await authenticatedMutation(page, `/api/v1/projects/${await currentProjectId(page)}/conversations`, 'POST', { title: 'E2E native fixture' });
    expect(created.status()).toBe(201); conversationId = (await created.json()).conversationId;
    const { areaId: _id, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
    const attached = await authenticatedMutation(page, `/api/v1/task-areas/${areaId}`, 'PATCH', { ...fields, discussionRefs: [conversationId], expectedRevision: revision, expectedBoardRevision: boardRevision });
    expect(attached.status()).toBe(200);
  }
  const board = await (await page.request.get(`/api/v1/boards/${area.boardId}`)).json();
  const started = await authenticatedMutation(page, `/api/v1/conversations/${conversationId}/runs`, 'POST', { clientRequestId: randomUUID(), intent: '[E2E:scope-action] ' + JSON.stringify({ targets, role: role === 'edit' ? 'editable' : 'reference' }), boardId: area.boardId, expectedBoardRevision: board.revision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  expect(started.status()).toBe(202);
  const runId = (await started.json()).runId;
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).phase).toBe('waiting_input');
  const run = await (await page.request.get(`/api/v1/runs/${runId}`)).json();
  const question = run.inputRequest.questions[0], choice = question.options.find((option: any) => option.label === 'accept');
  const answered = await authenticatedMutation(page, `/api/v1/runs/${runId}/inputs`, 'POST', { clientRequestId: randomUUID(), inputRequestId: run.inputRequest.inputRequestId, inputRevision: run.inputRequest.inputRevision, answers: [{ questionId: question.questionId, kind: 'choice', optionId: choice.optionId }] });
  expect(answered.status()).toBe(202);
  await expect.poll(async () => (await (await page.request.get(`/api/v1/runs/${runId}`)).json()).outcome).toBe('succeeded');
  await expect.poll(async () => { try { return JSON.parse(await readFile(resolve('.aimo-build/e2e-model-live', conversationId + '.json'), 'utf8')).busy; } catch { return true; } }).toBe(false);
  await page.reload();
  await expect(page.getByLabel('当前任务区')).toHaveValue(areaId);
  const drawer = await openTaskDrawer(page);
  await drawer.evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));
  await expect(drawer).toBeInViewport({ ratio: 1 });
  if (await drawer.locator('.design-task-scope').getAttribute('open') === null) await drawer.getByText(/^任务文件 · \d+$/).click();
  await expect(drawer.locator('.design-scope-checked')).toContainText('上次');
  await drawer.getByRole('button', { name: '收起任务面板', exact: true }).click();
  await expect(drawer).toBeHidden();
  return conversationId as string;
}
