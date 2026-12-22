// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Interaction-level properties of the canvas-centered workbench (design.md UI1–UI3, UI4′, UI6′,
 * UI7–UI9, UI11, UI15). Logical halves live in apps/web/test/canvas-properties.test.ts; the mapping of
 * every property to its tests is openspec/changes/aimo-canvas-centered-workbench/PROPERTIES.md.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { CanvasTaskArea } from '@aimo/contracts';
import { zoomLevel, type ZoomLevel } from '../../apps/web/src/design-canvas/run-status.js';
import { openTaskLog, deviceButton, authenticatedMutation, canvasMenu, cardMenu, currentProjectId, emptyPanePoint, selectCard, submitIntent, uploadThroughBrowser } from './workflow-helpers.js';
import { scenarioPng } from './scenario-assets.js';
import { workspace } from './canvas-helpers.js';

const legacyShell = '.app-header, .conversation-panel, .workbench-inspector, .board-stage, .composer, .intent-input, .project-select';
const card = (page: Page, title: string) => page.locator('.design-resource-card').filter({ hasText: title });
const taskCard = (page: Page, intent: string) => page.locator('.design-resource-card.kind-task').filter({ hasText: intent });
const areaId = (page: Page) => page.getByLabel('当前任务区').inputValue();
const runOf = async (page: Page, runId: string) => (await page.request.get(`/api/v1/runs/${runId}`)).json();

/** Park–Miller generator: the same seed replays the same gesture sequence. */
function random(seed: number) {
  let state = seed;
  const next = () => (state = state * 16807 % 2147483647) / 2147483647;
  return { next, pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]! };
}

async function startTask(page: Page, intent: string): Promise<string> {
  // This helper starts a turn; wait for terminal event projection before a subsequent send.
  await expect(page.getByRole('region', { name: '设计对话' }).getByRole('button', { name: '说', exact: true })).toBeVisible();
  const accepted = page.waitForResponse(response => response.request().method() === 'POST' && /\/task-areas\/[^/]+\/actions$/.test(response.url()));
  await submitIntent(page, intent);
  const response = await accepted; expect(response.status()).toBe(200);
  return (await response.json()).receipt.runId;
}

async function waitForPhase(page: Page, runId: string, phase: string): Promise<void> {
  await expect.poll(async () => (await runOf(page, runId)).phase, { timeout: 15000 }).toBe(phase);
}

const readViewport = (page: Page) => page.locator('.react-flow__viewport').evaluate(element => {
  const matrix = new DOMMatrixReadOnly((element as HTMLElement).style.transform);
  return { x: matrix.e, y: matrix.f, zoom: matrix.a };
});

/** Resolves once the viewport has not moved for several consecutive frames. */
async function settledViewport(page: Page) {
  await page.locator('.react-flow__viewport').evaluate(element => new Promise<void>(resolve => {
    let last = '', stable = 0;
    const tick = () => { const now = (element as HTMLElement).style.transform; stable = now === last ? stable + 1 : 0; last = now; if (stable >= 5) resolve(); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }));
  return readViewport(page);
}

const surfaceLevel = async (page: Page): Promise<ZoomLevel> => {
  const classes = await page.locator('.design-flow-surface').getAttribute('class');
  return (/zoom-(overview|preview|detail)/.exec(classes ?? '')?.[1] ?? 'missing') as ZoomLevel;
};

/** Writes the active area's saved viewport and reloads, so the canvas opens exactly there. */
async function openAtViewport(page: Page, viewport: CanvasTaskArea['viewport']): Promise<void> {
  const id = await areaId(page);
  const area = await (await page.request.get(`/api/v1/task-areas/${id}`)).json() as CanvasTaskArea;
  const board = await (await page.request.get(`/api/v1/boards/${area.boardId}`)).json();
  const { areaId: _id, projectId: _project, boardId: _board, revision, boardRevision: _revision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  const saved = await authenticatedMutation(page, `/api/v1/task-areas/${id}`, 'PATCH', { ...fields, viewport, expectedRevision: revision, expectedBoardRevision: board.revision });
  expect(saved.status()).toBe(200);
  await page.reload();
  await expect(page.getByLabel('当前任务区')).toHaveValue(id);
  await expect(page.locator('.design-save-state')).toHaveText('已保存');
}

const PROGRAM_PARAMETERS = [
  { name: 'height', label: '高度', type: 'number', default: 12, minimum: 1, maximum: 50, step: .5, unit: 'm' },
  { name: 'width', label: '面宽', type: 'number', default: 8, minimum: 1, maximum: 40, step: .5, unit: 'm' },
  { name: 'depth', label: '进深', type: 'number', default: 6, minimum: 1, maximum: 40, step: .5, unit: 'm' },
  { name: 'floors', label: '层数', type: 'integer', default: 3, minimum: 1, maximum: 20 },
  { name: 'rotation', label: '转角', type: 'number', default: 0, minimum: -180, maximum: 180, step: 1, unit: '°' },
  { name: 'offset', label: '退线', type: 'number', default: 2, minimum: 0, maximum: 20, step: .5, unit: 'm' },
  { name: 'glazing', label: '窗墙比', type: 'number', default: .4, minimum: .1, maximum: .9, step: .05 },
];

/** A parameter program card with more parameters than the card shows, so focus mode has its own. */
async function programCard(page: Page, name: string): Promise<Locator> {
  const template = await uploadThroughBrowser(page, `${name}.cs`, 'text/plain', Buffer.from('var height = {{aimo:height}};'));
  await uploadThroughBrowser(page, `${name}.json`, 'application/json', Buffer.from(JSON.stringify({
    schemaVersion: 'aimo/parameter-program/v1', title: name,
    execution: { kind: 'code', lane: 'CSharpCode', templateRef: { artifactId: template.artifactId, version: template.version } },
    parameters: PROGRAM_PARAMETERS, values: Object.fromEntries(PROGRAM_PARAMETERS.map(parameter => [parameter.name, parameter.default])), inputBindings: [],
  })));
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  return card(page, `${name}.json`);
}

type Side = 'top' | 'right' | 'bottom' | 'left';
const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];
const handleCenter = async (node: Locator, side: Side) => {
  const box = (await node.locator(`.intent-handle.react-flow__handle-${side}`).boundingBox())!;
  expect(box, `${side} connection point`).not.toBeNull();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

/** Drags from one card's connection point to a point and releases there. */
async function dragFrom(page: Page, source: Locator, side: Side, end: { x: number; y: number }): Promise<void> {
  await source.hover();
  const start = await handleCenter(source, side);
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await page.mouse.up();
}

// UI1 — every migrated path is answered inside the canvas; the legacy shell never reappears and the
// task drawer (the successor of the legacy conversation panel) keeps the visibility it had.
test('UI1: decisions, devices, parameter focus, run detail and zoom density stay inside the canvas without the legacy shell', async ({ page }) => {
  test.setTimeout(90_000);
  await workspace(page, 'UI1 五条路径');
  const program = await programCard(page, 'UI1参数');
  const drawerOpen = () => page.getByRole('complementary', { name: '任务与文件', includeHidden: true }).evaluate(element => element.classList.contains('is-open'));
  const drawerBefore = await drawerOpen();
  const unchanged = async (path: string) => {
    await expect(page.locator(legacyShell), `${path}: legacy shell`).toHaveCount(0);
    await expect(page.locator('.design-workspace'), `${path}: single workspace`).toHaveCount(1);
    expect(await drawerOpen(), `${path}: task drawer visibility`).toBe(drawerBefore);
  };
  // 1. A pending decision is answered on its task card.
  const runId = await startTask(page, '[E2E:progress-claim] UI1 路径核验');
  const task = taskCard(page, 'UI1 路径核验');
  await task.getByRole('group', { name: '确认是否继续核验' }).getByRole('button', { name: '继续核验', exact: true }).click();
  await waitForPhase(page, runId, 'terminal');
  await unchanged('decision');
  // 2. Devices open from the status bar; pairing is the one device dialog.
  await deviceButton(page).click();
  const devices = page.getByRole('dialog', { name: '我的设备' }); await expect(devices).toBeVisible();
  await devices.getByRole('button', { name: '配对新设备…', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '配对执行设备' })).toBeVisible();
  await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
  await unchanged('devices');
  // 3. The full parameter table is the card's focus mode.
  await cardMenu(page, program, '全部参数');
  await expect(page.getByRole('dialog', { name: 'UI1参数.json' })).toBeVisible();
  await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
  await unchanged('parameters');
  // 4. Run detail expands the task card in place.
  await task.locator('.task-card-more > summary').click(); await task.locator('.task-card-expand').click();
  await expect(page.getByRole('dialog', { name: /UI1 路径核验/ })).toBeVisible();
  await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
  await unchanged('run detail');
  // 5. Density follows zoom; there is no density setting to visit.
  for (let index = 0; index < 8; index++) await page.locator('.react-flow__controls-zoomout').click();
  await expect.poll(() => surfaceLevel(page)).toBe('overview');
  for (let index = 0; index < 8; index++) await page.locator('.react-flow__controls-zoomin').click();
  await expect.poll(() => surfaceLevel(page)).not.toBe('overview');
  await expect(page.getByText(/密度/)).toHaveCount(0);
  await unchanged('zoom');
  // P8 boundary: the narrow 800×600 window reaches devices and run detail inside the canvas too.
  await page.setViewportSize({ width: 800, height: 600 });
  await deviceButton(page).click();
  await expect(page.getByRole('dialog', { name: '我的设备' })).toBeVisible();
  await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
  await unchanged('narrow devices');
  // The narrow window hides the task list rail; fitting the view brings the task card back, and its expand
  // action opens the run detail in place.
  await page.locator('.react-flow__controls-fitview').click();
  await task.locator('.task-card-more > summary').click(); await task.locator('.task-card-expand').click();
  await expect(page.getByRole('dialog', { name: /UI1 路径核验/ })).toBeVisible();
  await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
  await unchanged('narrow run detail');
});

// UI2 — the run segment follows events within one second using the five turn labels.
test('UI2: the status bar shows Durable waiting status within one second of the run changing and reads queued before a turn and ended afterwards', async ({ page }) => {
  await workspace(page, 'UI2 状态栏');
  const run = page.locator('.design-status-bar .status-run');
  await expect(run).toHaveText('排队');
  // Record every status-bar text change with the wall clock the test also uses for API observations.
  await page.evaluate(() => {
    const log: Array<{ at: number; text: string }> = []; (window as unknown as { __statusLog: typeof log }).__statusLog = log;
    const record = () => { const text = document.querySelector('.design-status-bar .status-run')?.textContent ?? ''; if (log.at(-1)?.text !== text) log.push({ at: Date.now(), text }); };
    new MutationObserver(record).observe(document.querySelector('.design-toolbar-left')!, { subtree: true, childList: true, characterData: true });
    record();
  });
  /** The first status-bar text matching the pattern that was rendered after the given moment. */
  const firstShown = async (pattern: RegExp, after: number) => {
    const log = () => page.evaluate(() => (window as unknown as { __statusLog: Array<{ at: number; text: string }> }).__statusLog);
    await expect.poll(async () => (await log()).some(entry => entry.at >= after && pattern.test(entry.text)), { timeout: 5000 }).toBe(true);
    return (await log()).find(entry => entry.at >= after && pattern.test(entry.text))!.at;
  };
  /** Polls the service until the run satisfies the predicate; returns when the test first saw it. */
  const observed = async (runId: string, predicate: (value: any) => boolean) => {
    for (;;) { const value = await runOf(page, runId); if (predicate(value)) return Date.now(); await page.waitForTimeout(25); }
  };
  const submitted = Date.now();
  const runId = await startTask(page, '[E2E:progress] UI2 状态栏计时');
  const waitingAt = await observed(runId, value => value.phase === 'waiting_input');
  const shownStep = await firstShown(/等待你/, submitted);
  expect(shownStep - waitingAt, 'step shown after the service reached it').toBeLessThanOrEqual(1000);
  // Elapsed time ticks locally between events.
  const elapsed = run.locator('.status-elapsed'); const first = await elapsed.textContent();
  await expect(elapsed).not.toHaveText(first!, { timeout: 2500 });
  await expect(page.locator('.status-pending')).toHaveText('1 项待决定');
  const answeredAt = Date.now();
  await taskCard(page, 'UI2 状态栏计时').getByRole('button', { name: '开放布局', exact: true }).click();
  const terminalAt = await observed(runId, value => value.phase === 'terminal');
  const shownIdle = await firstShown(/^已结束/, answeredAt);
  expect(shownIdle - terminalAt, 'ended shown after the run ended').toBeLessThanOrEqual(1000);
  await expect(page.locator('.status-pending')).toHaveCount(0);
});

// UI3 + UI4′ — any zoom sequence yields exactly the level the thresholds and hysteresis define, the
// pending badge is visible at every level, and the status-bar count equals the badges on cards.
test('UI3/UI4′: random zoom sequences apply the defined detail level and keep the pending badge and count consistent', async ({ page }) => {
  await workspace(page, 'UI3 语义缩放', true);
  const runId = await startTask(page, '[E2E:progress-claim] UI3 缩放角标');
  await waitForPhase(page, runId, 'waiting_input');
  const task = taskCard(page, 'UI3 缩放角标'), badge = task.locator('.card-pending-badge');
  await expect(badge).toHaveText('1');
  await expect(page.locator('.status-pending')).toHaveText('1 项待决定');
  const image = card(page, '场地参考.png').locator('img');
  const rng = random(20260924);
  let level: ZoomLevel | undefined = await surfaceLevel(page), seen = new Set<ZoomLevel>();
  for (let step = 0; step < 24; step++) {
    const box = (await task.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + Math.min(20, box.height / 2));
    // The wheel pans the canvas; Ctrl+wheel (what a trackpad pinch sends) zooms.
    await page.keyboard.down('Control'); await page.mouse.wheel(0, rng.pick([-240, -120, -60, 60, 120, 240, 360])); await page.keyboard.up('Control');
    const { zoom } = await settledViewport(page);
    const expected = zoomLevel(zoom, level);
    await expect.poll(() => surfaceLevel(page), { message: `zoom ${zoom} from ${level}` }).toBe(expected);
    level = expected; seen.add(level);
    await expect(badge, `badge at ${level}`).toBeVisible();
    // Every badge on a card is one distinct decision; together they equal the status-bar count.
    const badges = await page.locator('.card-pending-badge').allTextContents();
    expect(badges.reduce((sum, value) => sum + Number(value), 0)).toBe(1);
    await expect(page.locator('.status-pending')).toHaveText('1 项待决定');
    // Legible zoom preserves non-text previews in the title state; legacy scene tiers do not hide images.
    await expect(image).toBeVisible();
  }
  expect([...seen].sort()).toEqual(['detail', 'overview', 'preview']);
});

// UI6′ + UI8 — each accepted drag yields exactly one stored relation whichever sides it used; a drag
// released on nothing, onto its own card, or refused by the service stores nothing.
test('UI6′/UI8: all sixteen side combinations store one relation, and cancelled or refused drags store none', async ({ page }) => {
  await workspace(page, 'UI6 连线属性');
  await uploadThroughBrowser(page, '连线起点.png', 'image/png', scenarioPng('reference'));
  await uploadThroughBrowser(page, '连线终点.png', 'image/png', scenarioPng('revision-a'));
  await uploadThroughBrowser(page, '被拒终点.png', 'image/png', scenarioPng('revision-b'));
  await page.keyboard.press('Control+s'); await expect(page.locator('.design-save-state')).toHaveText('已保存');
  const projectId = await currentProjectId(page);
  const node = (title: string) => page.locator('.react-flow__node').filter({ hasText: title });
  const source = node('连线起点.png'), target = node('连线终点.png'), refused = node('被拒终点.png');
  const suggestions: unknown[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith(`/projects/${projectId}/design-relations/suggestions`)) suggestions.push(request.postDataJSON()); });
  const relations = async () => ((await (await page.request.get(`/api/v1/projects/${projectId}/design-resources`)).json()).relations ?? []) as Array<{ sourceResourceId: string; targetResourceId: string; purpose?: string }>;
  const editor = page.getByRole('dialog', { name: /^(确认连线|新连线)：/ });
  const intentEdges = page.locator('.react-flow__edge-intent:not([data-id="pending-intent-link"])');

  for (const from of SIDES) for (const to of SIDES) {
    const before = suggestions.length;
    await dragFrom(page, source, from, await handleCenter(target, to));
    await expect(editor, `${from} → ${to}`).toBeVisible();
    expect(suggestions.length, `${from} → ${to} asked once`).toBe(before + 1);
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await expect(editor).toHaveCount(0);
  }
  // The side a drag used never reaches the service: all sixteen asked about the same two resources.
  expect(new Set(suggestions.map(value => JSON.stringify(value))).size).toBe(1);
  const pair = suggestions[0] as { sourceResourceId: string; targetResourceId: string };
  expect((await relations()).filter(value => value.sourceResourceId === pair.sourceResourceId && value.targetResourceId === pair.targetResourceId)).toHaveLength(1);
  await expect(intentEdges).toHaveCount(1);
  const stored = (await relations()).length;

  // Released on the empty canvas, or back on its own card: no request and no link.
  const asked = suggestions.length;
  await dragFrom(page, source, 'right', (await emptyPanePoint(page))!);
  const own = (await source.boundingBox())!;
  await dragFrom(page, source, 'top', { x: own.x + own.width / 2, y: own.y + own.height / 2 });
  await page.waitForTimeout(300);
  await expect(editor).toHaveCount(0);
  expect(suggestions.length).toBe(asked);
  expect((await relations()).length).toBe(stored);
  await expect(intentEdges).toHaveCount(1);

  // The service refuses the pair (authorization lost, then the target deleted): the editor opens
  // for a hand-made link, and closing it or failing to save leaves nothing behind.
  for (const refusal of [{ status: 403, code: 'project_forbidden', category: 'auth' }, { status: 404, code: 'design_resource_not_found', category: 'notFound' }]) {
    await page.route(`**/api/v1/projects/${projectId}/design-relations**`, route => route.fulfill({ status: refusal.status, contentType: 'application/json', body: JSON.stringify({ code: refusal.code, category: refusal.category, message: 'refused', retryPolicy: 'never', traceId: 'refused' }) }));
    await dragFrom(page, source, 'bottom', await handleCenter(refused, 'top'));
    const local = page.getByRole('dialog', { name: /^新连线：/ });
    await expect(local).toBeVisible();
    await local.getByRole('button', { name: '约束', exact: true }).click();
    await local.getByRole('button', { name: '确认连线', exact: true }).click();
    await expect(local.getByRole('alert')).toBeVisible();
    await local.getByRole('button', { name: '取消', exact: true }).click();
    await expect(local).toHaveCount(0);
    await page.unroute(`**/api/v1/projects/${projectId}/design-relations**`);
    expect((await relations()).length, `${refusal.code} stored nothing`).toBe(stored);
    await expect(intentEdges).toHaveCount(1);
  }
});

// UI7 — closing focus mode with Escape restores the exact viewport and selection and keeps edits.
test('UI7: Escape out of parameter focus mode restores viewport and selection exactly and keeps uncommitted parameters', async ({ page }) => {
  await workspace(page, 'UI7 专注模式');
  await programCard(page, 'UI7参数');
  const nodeId = await page.locator('.react-flow__node').filter({ hasText: 'UI7参数.json' }).getAttribute('data-id');
  const program = () => card(page, 'UI7参数.json');
  const edits: Record<string, string> = {}, levels: ZoomLevel[] = [];
  // Uncommitted parameters live only in this page, so the viewports are reached by user zoom and pan
  // rather than by reloading at a stored viewport.
  await openAtViewport(page, { x: 480.25, y: 96.5, zoom: 1.25 });
  const moves: Array<{ zoomOut: number; pan: { x: number; y: number } }> = [{ zoomOut: 0, pan: { x: 0, y: 0 } }, { zoomOut: 3, pan: { x: 37, y: 23 } }, { zoomOut: 5, pan: { x: 41, y: -17 } }];
  for (const [index, move] of moves.entries()) {
    for (let step = 0; step < move.zoomOut; step++) await page.locator('.react-flow__controls-zoomout').click();
    if (move.pan.x || move.pan.y) {
      const point = (await emptyPanePoint(page))!;
      await page.mouse.move(point.x, point.y); await page.mouse.down();
      await page.mouse.move(point.x + move.pan.x, point.y + move.pan.y, { steps: 6 }); await page.mouse.up();
    }
    await settledViewport(page);
    await selectCard(program());
    await expect(page.locator(`.react-flow__node[data-id="${nodeId}"]`)).toHaveClass(/selected/);
    const before = await settledViewport(page), level = await surfaceLevel(page);
    if (level === 'detail') {
      // Detail level shows key parameters on the card: edit one there first.
      await program().getByLabel('高度', { exact: true }).fill('18.5'); edits['高度'] = '18.5';
    }
    await cardMenu(page, program(), '全部参数');
    const focus = page.getByRole('dialog', { name: 'UI7参数.json' }); await expect(focus).toBeVisible();
    for (const [label, value] of Object.entries(edits)) await expect(focus.getByLabel(label, { exact: true })).toHaveValue(value);
    const label = ['窗墙比', '退线', '转角'][index]!, value = ['0.55', '4.5', '30'][index]!;
    await focus.getByLabel(label, { exact: true }).fill(value); edits[label] = value;
    await page.keyboard.press('Escape'); await expect(focus).toHaveCount(0);
    const after = await settledViewport(page);
    for (const axis of ['x', 'y', 'zoom'] as const) expect(Math.abs(after[axis] - before[axis]), `${axis} after focus at ${level} (zoom ${before.zoom})`).toBeLessThan(1e-4);
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
    await expect(page.locator(`.react-flow__node[data-id="${nodeId}"]`)).toHaveClass(/selected/);
    if (level === 'detail') await expect(program().getByLabel('高度', { exact: true })).toHaveValue('18.5');
    await cardMenu(page, program(), '全部参数');
    for (const [name, kept] of Object.entries(edits)) await expect(focus.getByLabel(name, { exact: true })).toHaveValue(kept);
    await page.keyboard.press('Escape'); await expect(focus).toHaveCount(0);
    levels.push(level);
  }
  // The three rounds ran at the three detail levels.
  expect(levels).toEqual(['detail', 'preview', 'overview']);
});

// UI9 — crossing zoom levels and switching task areas never drops the unsent draft or parameter edits,
// and crossing a level does not remount the card that holds them.
test('UI9: fast zooming across levels and switching areas keep the unsent draft and uncommitted parameters', async ({ page }) => {
  await workspace(page, 'UI9 草稿保留');
  const program = await programCard(page, 'UI9参数');
  const home = await areaId(page);
  const intent = page.getByLabel('设计意图', { exact: true });
  await intent.fill('南向立面加深遮阳，保持首层通透');
  await program.getByLabel('高度', { exact: true }).fill('21.5');
  await program.evaluate(element => { (element as unknown as { __probe: string }).__probe = 'mounted-once'; });
  const levels = new Set<ZoomLevel>();
  for (const control of [...Array(6).fill('zoomout'), ...Array(6).fill('zoomin'), 'zoomout', 'zoomin', 'zoomout', 'zoomin'] as const) {
    await page.locator(`.react-flow__controls-${control}`).click();
    levels.add(await surfaceLevel(page));
  }
  expect(levels.has('overview') && levels.has('detail')).toBe(true);
  await settledViewport(page);
  await expect.poll(() => surfaceLevel(page)).toBe('detail');
  expect(await program.evaluate(element => (element as unknown as { __probe?: string }).__probe), 'the card was not remounted').toBe('mounted-once');
  await expect(program.getByLabel('高度', { exact: true })).toHaveValue('21.5');
  await expect(intent).toHaveValue('南向立面加深遮阳，保持首层通透');

  await canvasMenu(page, '新建任务区…');
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('对照方案');
  await page.getByRole('dialog').getByRole('button', { name: '确认', exact: true }).click();
  await expect(page.getByLabel('当前任务区')).not.toHaveValue(home);
  await expect(intent).toHaveValue('');
  await page.getByLabel('当前任务区').selectOption(home);
  await expect(intent).toHaveValue('南向立面加深遮阳，保持首层通透');
  await expect(program.getByLabel('高度', { exact: true })).toHaveValue('21.5');
  await expect(program.getByRole('status')).toHaveText('参数已修改，尚未运行');
});

// UI11 — the dock's answer tag stays on the question it was opened for, cancelling restores the design
// draft, and the typed text is submitted to exactly that question.
test('UI11: the dock answers the question it was opened for and cancelling restores the unsent draft', async ({ page }) => {
  await workspace(page, 'UI11 对话坞回答');
  const runId = await startTask(page, '[E2E:text-question] 立面');
  await waitForPhase(page, runId, 'waiting_input');
  const intent = page.getByLabel('设计意图', { exact: true });
  await intent.fill('下一步：把立面分成三段');
  const openAnswer = () => taskCard(page, '立面').getByRole('button', { name: '在输入框回答', exact: true }).click();
  await openAnswer();
  const tag = page.locator('.aimo-dock-address');
  // D2 uses the address line; the question remains in the field's accessible label.
  await expect(tag).toContainText('立面');
  const answerBox = page.getByLabel('回答：测试Pi：请输入立面名称', { exact: true });
  await expect(answerBox).toHaveValue('');
  await answerBox.fill('被取消的回答');
  await answerBox.press('Escape');
  await expect(answerBox).toHaveCount(0);
  await expect(intent).toHaveValue('下一步：把立面分成三段');
  // Reopening starts a fresh answer for the same question, never the cancelled text.
  await openAnswer();
  await expect(tag).toContainText('立面');
  await expect(answerBox).toHaveValue('');
  const decisions: any[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().includes(`/runs/${runId}/task-actions/`)) decisions.push(request.postDataJSON()); });
  await answerBox.fill('南立面-A');
  await answerBox.press('Enter');
  await waitForPhase(page, runId, 'terminal');
  expect(decisions).toHaveLength(1);
  expect(decisions[0].answers).toEqual([{ questionId: 'facade-name', kind: 'text', text: '南立面-A', contextLabel: '[E2E:text-question] 立面' }]);
  await expect(answerBox).toHaveCount(0);
  await expect(intent).toHaveValue('下一步：把立面分成三段');
  // The model received exactly that text for exactly that question.
  const area = await (await page.request.get(`/api/v1/task-areas/${await areaId(page)}`)).json() as CanvasTaskArea;
  await expect.poll(async () => JSON.stringify(await (await page.request.get(`/api/v1/conversations/${area.discussionRefs[0]}`)).json())).toContain('已记录回答：facade-name=南立面-A');
});

// 9.2 — a pending decision is answered by drawing on the card: the sketch is stored as a project image, sent once
// as the answer's mark with the card label, and the model can read it as evidence of that run.
test('9.2: drawing a mark on the task card answers its question once and the model reads the sketch', async ({ page }) => {
  await workspace(page, '9.2 圈画回答');
  const runId = await startTask(page, '[E2E:text-question] 圈画入口位置');
  await waitForPhase(page, runId, 'waiting_input');
  const decisions: any[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().includes(`/runs/${runId}/task-actions/`)) decisions.push(request.postDataJSON()); });
  await taskCard(page, '圈画入口位置').getByRole('button', { name: '圈画回答', exact: true }).click();
  const pad = page.getByRole('dialog', { name: /圈画回答/ });
  const sheet = pad.getByRole('img', { name: /在此拖动绘制/ });
  await expect(sheet).toBeVisible();
  const box = (await sheet.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4, { steps: 8 });
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.6, { steps: 8 });
  await page.mouse.up();
  const uploaded = page.waitForResponse(response => response.request().method() === 'POST' && /\/uploads\/[^/]+\/complete$/.test(response.url()));
  await pad.getByRole('button', { name: '保存草图', exact: true }).click();
  expect((await uploaded).ok()).toBeTruthy();
  await expect(pad).toHaveCount(0);
  await waitForPhase(page, runId, 'terminal');
  expect(decisions).toHaveLength(1);
  const [answer] = decisions[0].answers;
  expect(answer).toMatchObject({ questionId: 'facade-name', kind: 'text', text: '', contextLabel: '[E2E:text-question] 圈画入口位置' });
  expect(answer.mark.artifactRef).toEqual({ artifactId: expect.any(String), version: 1 });
  expect(answer.mark.sourceArtifactRef, 'a task card without an image output is marked on a blank sheet').toBeUndefined();
  const sketch = await (await page.request.get(`/api/v1/artifacts/${answer.mark.artifactRef.artifactId}?version=${answer.mark.artifactRef.version}`)).json();
  expect(sketch).toMatchObject({ kind: 'image', mediaType: 'image/png', availability: 'available' });
  const area = await (await page.request.get(`/api/v1/task-areas/${await areaId(page)}`)).json() as CanvasTaskArea;
  await expect.poll(async () => JSON.stringify(await (await page.request.get(`/api/v1/conversations/${area.discussionRefs[0]}`)).json())).toContain('已记录回答：facade-name=；圈画图像已读取');
});

// UI15 — a decision takes effect at most once: repeated clicks send one answer, a replayed request is
// idempotent, a late or new answer is refused, a lost response cannot apply it twice, and a cancelled
// task refuses answers, all without side effects.
test('UI15: one decision is applied at most once across repeated, replayed, lost, stale and cancelled answers', async ({ page }) => {
  await workspace(page, 'UI15 决定一次');
  const decisions: Array<{ url: string; body: any }> = [];
  page.on('request', request => { if (request.method() === 'POST' && /\/runs\/[^/]+\/task-actions\//.test(request.url())) decisions.push({ url: new URL(request.url()).pathname, body: request.postDataJSON() }); });
  const option = (intent: string) => taskCard(page, intent).getByRole('button', { name: '继续核验', exact: true });

  // Repeated clicks while the answer is in flight send it once.
  const first = await startTask(page, '[E2E:progress-claim] UI15 第一次');
  await expect(option('UI15 第一次')).toBeVisible({ timeout: 15000 });
  await page.route('**/api/v1/runs/*/task-actions/*', async route => { await new Promise(resolve => setTimeout(resolve, 200)); await route.continue(); });
  // Two clicks in the same task, before the page can re-render the pending state.
  await option('UI15 第一次').evaluate(element => { (element as HTMLElement).click(); (element as HTMLElement).click(); });
  await waitForPhase(page, first, 'terminal');
  await page.unroute('**/api/v1/runs/*/task-actions/*');
  expect(decisions).toHaveLength(1);
  const applied = await runOf(page, first);
  // The same request replayed is idempotent; a new request for the answered decision is refused.
  const replay = await authenticatedMutation(page, decisions[0]!.url, 'POST', decisions[0]!.body);
  expect(replay.status()).toBe(202); expect((await replay.json()).runId).toBe(first);
  const again = await authenticatedMutation(page, decisions[0]!.url, 'POST', { ...decisions[0]!.body, clientRequestId: randomUUID() });
  expect(again.status()).toBe(409); expect((await again.json()).code).toBe('input_stale');
  const unchanged = await runOf(page, first);
  expect({ revision: unchanged.revision, outcome: unchanged.outcome }).toEqual({ revision: applied.revision, outcome: applied.outcome });

  // The response is lost after the service applied the answer: retrying cannot apply it again.
  const second = await startTask(page, '[E2E:progress-claim] UI15 回执丢失');
  await expect(option('UI15 回执丢失')).toBeVisible({ timeout: 15000 });
  const runUrl = `**/api/v1/runs/${second}`; await page.route(runUrl, route => route.abort());
  let lose = true;
  await page.route('**/api/v1/runs/*/task-actions/*', async route => { if (lose) { lose = false; await route.fetch(); await route.abort('failed'); } else await route.continue(); });
  const firstTry = decisions.length;
  await option('UI15 回执丢失').click();
  await expect(taskCard(page, 'UI15 回执丢失').getByRole('alert')).toBeVisible();
  const retried = page.waitForResponse(response => response.request().method() === 'POST' && response.url().includes(`/runs/${second}/task-actions/`));
  await option('UI15 回执丢失').click();
  const retryResponse = await retried;
  const sameRequest = decisions.at(-1)!.body.clientRequestId === decisions.at(-2)!.body.clientRequestId;
  expect(retryResponse.status()).toBe(sameRequest ? 202 : 409);
  if (sameRequest) expect((await retryResponse.json()).runId).toBe(second);
  else expect((await retryResponse.json()).code).toBe('input_stale');
  await page.unroute('**/api/v1/runs/*/task-actions/*'); await page.unroute(runUrl);
  await waitForPhase(page, second, 'terminal');
  expect(decisions.length - firstTry).toBe(2);
  expect((await runOf(page, second)).outcome).toBe('succeeded');

  // A cancelled task refuses the answer and stays cancelled.
  const third = await startTask(page, '[E2E:progress-claim] UI15 已取消');
  await waitForPhase(page, third, 'waiting_input');
  const pending = (await runOf(page, third)).taskActions.find((action: { status: string }) => action.status === 'open');
  const cancelled = await authenticatedMutation(page, `/api/v1/runs/${third}/cancel`, 'POST', { clientRequestId: randomUUID() }); expect(cancelled.ok()).toBe(true);
  await waitForPhase(page, third, 'terminal');
  const before = await runOf(page, third);
  const late = await authenticatedMutation(page, `/api/v1/runs/${third}/task-actions/${pending.actionId}`, 'POST', { expectedRevision: pending.revision, clientRequestId: randomUUID(), answers: [{ questionId: 'verify', kind: 'choice', optionId: pending.questions[0].options[0].optionId }] });
  expect(late.status()).toBe(409);
  const after = await runOf(page, third);
  expect({ revision: after.revision, outcome: after.outcome }).toEqual({ revision: before.revision, outcome: 'cancelled' });
  await expect(option('UI15 已取消')).toHaveCount(0);
});
