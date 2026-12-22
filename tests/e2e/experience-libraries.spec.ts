// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { expect, test, type Page } from '@playwright/test';
import { workspace } from './canvas-helpers.js';
import { openTaskLog, canvasMenu, authenticatedMutation, cardMenu, currentProjectId, settledTurns, submitIntent } from './workflow-helpers.js';

/**
 * aimo-automatic-experience-libraries 4.4 (2026-09-28): a finished task is captured into the project library by the
 * scripted gate, the next task on the same topic recalls it and shows the evidence on its card, "写入经验…" is the only
 * manual path, and the home page Libraries section lists the libraries and opens an entry's sources, versions and the
 * runs that recalled it. No model is called (scripted Pi, scripted gate).
 */
const taskCards = (page: Page) => page.locator('.react-flow__node:not(.stage-strip-node) .design-resource-card.kind-task');
// Finished turns outside the dock's circle fold into attention strips; opening them keeps them open for the session.
const finished = (page: Page, count: number) => settledTurns(page, count, taskCards(page));
interface Library { libraryId: string; kind: string; entryCount: number; enabled: boolean }
interface Entry { entryId: string; libraryId: string; title: string; kind: string; revision: number }
const libraries = async (page: Page): Promise<Library[]> => ((await (await page.request.get('/api/v1/experience/libraries')).json()) as { libraries: Library[] }).libraries;
const entries = async (page: Page, libraryId: string): Promise<Entry[]> => ((await (await page.request.get(`/api/v1/experience/libraries/${libraryId}/entries`)).json()) as { entries: Entry[] }).entries;

test('a finished task is captured, the next task recalls it with evidence, a card writes experience manually, and the home page browses the library', async ({ page }) => {
  await workspace(page, 'Experience libraries');
  const projectId = await currentProjectId(page);
  const profile = await authenticatedMutation(page, `/api/v1/projects/${projectId}/extension-profile`, 'PUT', { expectedRevision: 0, extensions: ['aimo-core', 'aimo-knowledge', 'aimo-experience', 'design-workflows'] });
  expect(profile.status()).toBe(200);

  // 1. The first task finishes; the scripted gate captures one project entry off the save path.
  await submitIntent(page, '[E2E:no-file] 百叶间距研究 南向立面');
  await finished(page, 1);
  await expect.poll(async () => (await libraries(page)).find(library => library.libraryId === projectId)?.entryCount, { timeout: 15_000 }).toBe(1);
  await expect(taskCards(page).first().getByTestId('task-card-recall')).toHaveCount(0);
  const [captured] = await entries(page, projectId);
  expect(captured!.title).toBe('百叶间距研究 南向立面'); expect(captured!.kind).toBe('worked');

  // 2. The second task on the same topic recalls it: the run records the evidence and the card names it.
  await submitIntent(page, '[E2E:no-file] 百叶间距研究 北向立面');
  await finished(page, 2);
  await canvasMenu(page, '显示全部卡片');
  await openTaskLog(taskCards(page).nth(1));
  const recallLine = taskCards(page).nth(1).getByTestId('task-card-recall');
  await expect(recallLine).toHaveText('参考了 1 条经验');
  const detailAfterRecall = (await (await page.request.get(`/api/v1/experience/entries/${captured!.entryId}?library=${projectId}`)).json()) as { recalledIn: Array<{ runId: string }>; sources: Array<{ runId: string }> };
  expect(detailAfterRecall.recalledIn).toHaveLength(1);
  const firstRunId = detailAfterRecall.sources[0]!.runId, secondRunId = detailAfterRecall.recalledIn[0]!.runId;
  expect(secondRunId).not.toBe(firstRunId);
  await expect(taskCards(page).first().getByTestId('task-card-recall')).toHaveCount(0);
  // The second run is captured too (a distinct intent is a distinct entry): two automatic entries.
  await expect.poll(async () => (await libraries(page)).find(library => library.libraryId === projectId)?.entryCount, { timeout: 15_000 }).toBe(2);

  // 3. "写入经验…" on a finished card is the only manual path: one deterministic entry with the note, no model call.
  await cardMenu(page, taskCards(page).first(), '写入经验…');
  const prompt = page.getByRole('dialog', { name: '写入经验' });
  await expect(prompt).toBeVisible();
  await prompt.getByLabel('备注（可选）', { exact: true }).fill('这个间距以后可以直接用。');
  await prompt.getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.locator('.design-toast, [role="status"]').filter({ hasText: '已写入经验库' }).first()).toBeVisible();
  await expect.poll(async () => (await entries(page, projectId)).length).toBe(3);
  const manual = (await entries(page, projectId)).find(entry => entry.kind === 'manual')!;
  expect(manual.title).toBe('这个间距以后可以直接用。');

  // 4. Home page: the Libraries section beside the projects lists the shared and project libraries; the dialog browses,
  //    searches, opens the entry detail with its sources, versions and the run that recalled it, and archives it.
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'AiMo 可以如何帮你？' })).toBeVisible();
  const section = page.getByTestId('experience-libraries');
  await expect(section.getByRole('heading', { name: '经验库' })).toBeVisible();
  await expect(section.locator('[data-library-id="shared"]')).toContainText('0 条经验');
  const projectCard = section.locator(`[data-library-id="${projectId}"]`);
  await expect(projectCard).toContainText('Experience libraries'); await expect(projectCard).toContainText('3 条经验');
  await projectCard.click();
  const dialog = page.getByRole('dialog', { name: '浏览经验库' });
  await expect(dialog).toBeVisible();
  const list = dialog.getByRole('list', { name: '经验条目' });
  await expect(list.locator('li')).toHaveCount(3);
  // Typing narrows on title and summary: only the north-facade entry names 北向; both automatic entries name 百叶.
  await dialog.getByLabel('搜索经验', { exact: true }).fill('北向');
  await expect(list.locator('li')).toHaveCount(1);
  await dialog.getByLabel('搜索经验', { exact: true }).fill('百叶');
  await expect(list.locator('li')).toHaveCount(2);
  await list.locator(`[data-entry-id="${captured!.entryId}"]`).click();
  const detail = dialog.getByTestId('experience-entry-detail');
  await expect(detail.getByRole('heading', { name: '百叶间距研究 南向立面' })).toBeVisible();
  await expect(detail.locator('[data-evidence="observed"]').first()).toHaveText('未验证');
  await expect(detail.getByTestId('experience-entry-sources').locator(`[data-run-id="${firstRunId}"]`)).toContainText('任务完成时自动捕获');
  await expect(detail.getByTestId('experience-entry-recalled').locator(`[data-run-id="${secondRunId}"]`)).toBeVisible();
  // An observed entry has two revisions: created as a candidate, then auto-published by the digest (D3).
  await expect(detail.getByTestId('experience-entry-versions').locator('li')).toHaveCount(2);
  await detail.getByRole('button', { name: '归档', exact: true }).click();
  await expect(detail.getByRole('button', { name: '恢复', exact: true })).toBeVisible();
  await expect(detail.getByTestId('experience-entry-versions').locator('li')).toHaveCount(3);
  await detail.getByRole('button', { name: /返回列表/ }).click();
  await expect(list.locator('li')).toHaveCount(1, { timeout: 10_000 });
  // The library switch is the per-project recall/capture switch.
  const toggle = dialog.getByRole('switch', { name: '在新任务中自动参考并写入' });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect.poll(async () => (await libraries(page)).find(library => library.libraryId === projectId)?.enabled).toBe(false);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(projectCard).toContainText('已停用');
});
