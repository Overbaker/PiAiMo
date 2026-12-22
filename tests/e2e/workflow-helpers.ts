// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { expect } from '@playwright/test';
import type { Page, APIResponse, BrowserContext, Locator } from '@playwright/test';
import type { Artifact, ArtifactList } from '@aimo/contracts/web';

// Workflow cases use isolated projects; login itself is covered by design-canvas-shell.spec.ts.
// Reuse the session so expanding this suite does not exhaust real auth admission limits.
let workflowCookies: Awaited<ReturnType<BrowserContext['cookies']>> | undefined;

export async function openScenarioProject(page: Page, name: string): Promise<void> {
  if (workflowCookies) await page.context().addCookies(workflowCookies);
  await page.goto('/');
  if (!workflowCookies) await signIn(page);
  await expect(page.getByRole('heading', { name: 'AiMo 可以如何帮你？' })).toBeVisible();
  workflowCookies = await page.context().cookies();
  await page.getByRole('button', { name: '＋ 新建项目', exact: true }).click();
  await page.getByLabel('项目名称', { exact: true }).fill(name);
  await page.getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.locator('.design-project-name')).toHaveText(name);
  await expect(page.getByRole('region', { name: '分层设计画布' })).toBeVisible();
  await expect(page.getByLabel('当前任务区')).toHaveValue(/.+/);
}

/** The open project is named by the canvas URL; there is no project selector outside the canvas. */
export async function currentProjectId(page: Page): Promise<string> {
  await expect.poll(() => new URLSearchParams(new URL(page.url()).hash.slice(1)).get('project')).toBeTruthy();
  return new URLSearchParams(new URL(page.url()).hash.slice(1)).get('project')!;
}

/** Anonymous visitors land on the home page; the account form is one click away. */
export async function signIn(page: Page, account = 'designer', credential = 'test-only-browser-credential'): Promise<void> {
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByLabel('账号', { exact: true }).fill(account);
  await page.getByLabel('密码', { exact: true }).fill(credential);
  await page.getByRole('button', { name: '进入工作台 →' }).click();
}

export async function uploadThroughBrowser(page: Page, name: string, mimeType: string, buffer: Buffer): Promise<Artifact> {
  const library = page.getByRole('complementary', { name: '项目资料库' });
  if (!await library.isVisible()) await canvasMenu(page, '从资料库添加…');
  await library.evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));
  await expect(library).toBeInViewport({ ratio: 1 });
  const staged = await library.getByRole('button', { name: '添加资料', exact: true }).isVisible();
  const upload = library.getByRole('button', { name: staged ? '添加资料' : '上传资料', exact: true });
  await expect(upload).toBeEnabled();
  const complete = page.waitForResponse((response) => response.request().method() === 'POST' && /\/api\/v1\/uploads\/[^/]+\/complete$/.test(response.url()));
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()]);
  await chooser.setFiles({ name, mimeType, buffer });
  if (staged) {
    await expect(upload).toBeEnabled();
    await library.locator('.design-library-resource').filter({ hasText: name }).getByRole('button', { name: '同步到云端', exact: true }).click();
  }
  const response = await complete; expect(response.status()).toBe(200);
  const value = await response.json() as { artifact: Artifact };
  await expect(upload).toBeEnabled();
  await library.getByRole('button', { name: '关闭资料库', exact: true }).click();
  await expect(page.locator('.design-resource-card').filter({ hasText: name }).last()).toBeVisible();
  return value.artifact;
}

export async function authenticatedMutation(page: Page, path: string, method: string, body: unknown): Promise<APIResponse> {
  const session = await (await page.request.get('/api/v1/auth/session')).json() as { csrfToken: string };
  return await page.request.fetch(path, { method, data: body, headers: { 'X-CSRF-Token': session.csrfToken } });
}

export async function projectArtifacts(page: Page): Promise<Artifact[]> {
  const projectId = await currentProjectId(page);
  return ((await (await page.request.get('/api/v1/projects/' + projectId + '/artifacts')).json()) as ArtifactList).artifacts;
}

// New canvas interaction surface: secondary actions live in context menus and the selection details panel.
export async function canvasMenu(page: Page, item: string | RegExp): Promise<void> {
  await expect(page.locator('.stitch-transition-overlay')).toHaveCount(0);
  const summary = page.getByLabel('已折叠任务区');
  if (await summary.isVisible()) {
    await summary.click({ button: 'right', position: { x: 12, y: 12 } });
    await menuItem(page.getByRole('menu', { name: '画布操作' }), item).click();
    return;
  }
  let point: { x: number; y: number } | undefined;
  await expect.poll(async () => { point = await emptyPanePoint(page); return !!point; }, { message: 'an empty canvas point for the context menu' }).toBe(true);
  await page.mouse.click(point!.x, point!.y, { button: 'right' });
  await menuItem(page.getByRole('menu', { name: '画布操作' }), item).click();
}

/** A point where the canvas pane itself (no card, edge or overlay) receives the pointer. */
export async function emptyPanePoint(page: Page): Promise<{ x: number; y: number } | undefined> {
  return await page.locator('.react-flow__pane').evaluate(pane => {
    const box = pane.getBoundingClientRect();
    for (let y = box.top + box.height * .3; y < box.bottom - 40; y += 24) for (let x = box.left + box.width * .3; x < box.right - 40; x += 24) {
      if (document.elementFromPoint(x, y) === pane) return { x, y };
    }
    return undefined;
  });
}

function menuItem(menu: Locator, item: string | RegExp): Locator {
  return menu.getByRole('menuitem', { name: item, exact: typeof item === 'string' }).or(menu.getByRole('menuitemradio', { name: item, exact: typeof item === 'string' }));
}

export async function cardMenu(page: Page, card: Locator, item: string | RegExp): Promise<void> {
  await card.locator('header').click({ button: 'right' });
  await menuItem(page.getByRole('menu', { name: '卡片操作' }), item).click();
}

export async function useAsInput(page: Page, card: Locator): Promise<void> {
  const toggle = card.getByRole('checkbox', { name: /^(添加引用|移出引用)$/ });
  if (await toggle.count()) {
    if (await toggle.getAttribute('aria-checked') !== 'true') await toggle.click();
    // Local references persist asynchronously to IndexedDB; wait for the confirmed state.
    await expect(toggle).toBeChecked();
  }
  else await cardMenu(page, card, '添加引用');
}

export async function selectCard(card: Locator): Promise<void> {
  await card.locator('header').click();
}

export function details(page: Page): Locator {
  return page.locator('.stitch-session-dock');
}

/**
 * Attention decay folds finished turns outside the dock's circle into derived strips (aimo-canvas-attention-decay).
 * Opening a strip keeps its turns open for the session, so tests that inspect earlier rows open them first.
 */
export async function openAttentionFolds(page: Page): Promise<void> {
  await expect(page.locator('.local-draft-preparation')).toHaveCount(0);
  await expect(page.locator('.design-save-state')).not.toHaveClass(/is-busy|is-saving/);
  // Visible-only rendering can unmount an earlier turn, or leave its strip behind the toolbar after a row reveal.
  // Use the person's fit control before querying/clicking, and again after expansion changes the shown bounds.
  const fit = async () => {
    await page.locator('.react-flow__controls-fitview').click();
    await expect.poll(async () => {
      const before = await page.locator('.react-flow__viewport').getAttribute('style');
      await page.waitForTimeout(100);
      return before === await page.locator('.react-flow__viewport').getAttribute('style');
    }).toBe(true);
  };
  await fit();
  const strips = page.locator('.react-flow__node.is-attention-fold .stage-strip-open');
  for (let step = 0; step < 20 && await strips.count(); step++) { await strips.first().click(); await fit(); }
}

/** Waits until `count` turns are finished and shown as intent cards, opening attention folds on the way. */
export async function settledTurns(page: Page, count: number, cards = page.locator('.react-flow__node:not(.stage-strip-node) .design-resource-card.kind-task')): Promise<void> {
  // Settlement includes admission. A viewport gesture must not race an as-yet-unaccepted next turn.
  const areaId = await page.getByLabel('当前任务区').inputValue();
  await expect.poll(async () => (await (await page.request.get(`/api/v1/task-areas/${areaId}`)).json()).runRefs.length, { timeout: 30_000 }).toBe(count);
  await expect.poll(async () => {
    await openAttentionFolds(page);
    const shown = await cards.count(), done = await cards.locator('.task-status-chip.is-completed').count();
    return shown === count && done === count ? 'settled' : `${done}/${shown}`;
  }, { timeout: 30_000 }).toBe('settled');
}

export async function submitIntent(page: Page, text: string): Promise<void> {
  // Selecting a turn and saving a viewport both refresh the dock asynchronously. Finish that transition before
  // typing the next intent, so its draft belongs to the turn the person just addressed.
  await expect(page.locator('.local-draft-preparation')).toHaveCount(0);
  await expect(page.locator('.design-save-state')).not.toHaveClass(/is-busy|is-saving/);
  await expect.poll(async () => {
    const before = await page.locator('.react-flow__viewport').getAttribute('style');
    await page.waitForTimeout(100);
    return before === await page.locator('.react-flow__viewport').getAttribute('style');
  }).toBe(true);
  await page.getByLabel('设计意图', { exact: true }).fill(text);
  await page.getByRole('region', { name: '设计对话', exact: true }).getByRole('button', { name: /^(说|插话)$/ }).click();
}

export async function openTaskDrawer(page: Page): Promise<Locator> {
  const drawer = page.getByRole('complementary', { name: '任务与文件' });
  if (!await drawer.isVisible()) await page.locator('.design-status-bar .status-run').click();
  const title = await page.getByLabel('当前任务区').locator('option:checked').textContent();
  await expect(drawer.locator('.design-task-scroll > h2')).toHaveText(title!);
  const tasks = drawer.locator('details.design-task-counts');
  if (await tasks.count() && await tasks.getAttribute('open') === null) await tasks.locator(':scope > summary').click();
  return drawer;
}

export async function removeCard(page: Page, card: Locator): Promise<void> {
  await cardMenu(page, card, '移出当前任务区…');
  await page.getByRole('button', { name: '移出', exact: true }).click();
}

/**
 * A mark is saved only once its text is entered (canvas-annotation): fills the in-place prompt that a
 * click (「标注内容」) or a drag (「区域标注内容」) opened, presses Enter and waits for the prompt to close.
 */
export async function nameMark(scope: Page | Locator, text: string, label: '标注内容' | '区域标注内容' = '标注内容'): Promise<void> {
  const prompt = scope.getByRole('dialog', { name: label, exact: true });
  await expect(prompt).toBeVisible();
  const field = prompt.getByRole('textbox', { name: label, exact: true });
  await field.fill(text);
  await field.press('Enter');
  await expect(prompt).toHaveCount(0);
}

/** The device trigger also exists before a run selects a device, in both locales. */
export function deviceButton(page: Page): Locator {
  return page.locator('.design-status-bar button').filter({ has: page.locator('.status-device-dot') });
}

/** D2: run diagnostics, workflow history and recalled experience live in the turn's log. */
export async function openTaskLog(card: Locator): Promise<void> {
  const log = card.locator('.task-card-log');
  await expect(log).toBeVisible();
  if (await log.getAttribute('open') === null) await log.locator(':scope > summary').click();
  await expect(log).toHaveAttribute('open', '');
}
