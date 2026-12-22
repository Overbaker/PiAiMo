// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from '@playwright/test';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Shared D10 journey meter (canvas-centered workbench task 7.2). It records every explicit user action in the
 * page (click, context menu, select/checkbox change), typed fields, chat-history expansions, device-management
 * visits and route visits, then writes one JSON entry per journey × viewport plus the aggregated
 * `.aimo-build/d10/report.json`. Fixture evidence only: no real model, Windows host or first-use study.
 */
export const D10_DIR = resolve('.aimo-build/d10');
export const D10_SIZES = [
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 800, height: 600 },
] as const;

export const D10_JOURNEYS = {
  'reference-to-submit': { index: 1, title: '已连接、唯一适用文档，从参考生成设计' },
  'annotate-modify': { index: 2, title: '对成果圈注并修改' },
  'parameters-compare-adopt': { index: 3, title: '调参数、运行、比较、采用' },
  'same-name-documents': { index: 4, title: '三份同名文档' },
  'two-task-areas': { index: 5, title: '两个任务区，运行中查看另一区' },
  'offline-unknown-stale': { index: 6, title: '离线/未知写入/过期决定' },
  'flow-variant-adopt-export': { index: 7, title: '流程变体→评价→采用→导出' },
  'document-remove-rename-trash': { index: 8, title: '文档移除/改名/回收站恢复' },
  'written-report': { index: 9, title: '文字解释/报告需求' },
} as const;
export type JourneyId = keyof typeof D10_JOURNEYS;

export type MeteredAction = { index: number; kind: 'click' | 'contextmenu' | 'change'; label: string; element: string; elapsedMs: number };
export type BudgetCheck = { name: string; measured: number; max: number; min?: number } | { name: string; pass: boolean; detail?: string };
export interface JourneyMeasurement {
  actions: MeteredAction[];
  typedFields: string[];
  historyExpansions: number;
  deviceSettingsVisits: number;
  routeVisits: string[];
  offCanvasRouteVisits: string[];
  elapsedMs: number;
}

const HISTORY = /原始对话|在原始记录中打开|对话面板|对话历史|聊天记录/;
const DEVICE_SETTINGS = /全局设备设置|设备设置|设备与连接设置|我的设备|执行设备与目标|配对新设备|^设备：/;
const INTENT_FIELDS = new Set(['设计意图']);

type Raw = { kind: MeteredAction['kind'] | 'input'; label: string; element: string };
interface Recorder { active?: Journey; installed: boolean }
const recorders = new WeakMap<Page, Recorder>();

export interface Journey {
  page: Page;
  id: JourneyId;
  caseName?: string;
  startedMs: number;
  actions: MeteredAction[];
  typedFields: string[];
  routes: string[];
}

/** Runs in the page: captures explicit actions without changing them; typing is reported separately. */
function pageMeter(): void {
  const w = window as unknown as { __aimoD10Installed?: boolean; __aimoD10Action?: (value: unknown) => void };
  if (w.__aimoD10Installed) return;
  w.__aimoD10Installed = true;
  const labelOf = (target: Element | null): string => ((target?.getAttribute('aria-label') || (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement ? target.labels?.[0]?.textContent : '') || target?.textContent || target?.getAttribute('alt') || target?.tagName || 'unknown').trim().replace(/\s+/g, ' ')).slice(0, 160);
  const report = (kind: string, event: Event): void => {
    // Programmatic clicks (e.g. a download link the app clicks itself) are not user actions; select changes from
    // Playwright's selectOption are untrusted but stand for a real choice, so only clicks are filtered.
    if (kind === 'click' && !event.isTrusted) return;
    const raw = event.target instanceof Element ? event.target : null;
    const target = raw?.closest('button,a,summary,select,input,textarea,[role="button"],[role="menuitem"],[role="menuitemradio"],[role="option"]') ?? raw;
    const element = target?.tagName.toLowerCase() ?? 'unknown';
    const type = target instanceof HTMLInputElement ? target.type : '';
    const textual = element === 'textarea' || (element === 'input' && !['checkbox', 'radio', 'file', 'button', 'submit'].includes(type));
    if (kind === 'change' && textual) kind = 'input';
    if (kind === 'change' && type === 'file') return;
    if (kind === 'input' && !textual) return;
    w.__aimoD10Action?.({ kind, label: labelOf(target), element });
  };
  for (const kind of ['click', 'contextmenu', 'change', 'input'] as const) document.addEventListener(kind, event => report(kind, event), true);
}

async function recorder(page: Page): Promise<Recorder> {
  let value = recorders.get(page);
  if (!value) {
    value = { installed: false }; recorders.set(page, value);
    const owner = value;
    await page.exposeBinding('__aimoD10Action', (_source, raw: Raw) => {
      const journey = owner.active; if (!journey) return;
      if (raw.kind === 'input') { if (!INTENT_FIELDS.has(raw.label) && !journey.typedFields.includes(raw.label)) journey.typedFields.push(raw.label); return; }
      journey.actions.push({ index: journey.actions.length + 1, kind: raw.kind, label: raw.label, element: raw.element, elapsedMs: Date.now() - journey.startedMs });
    });
    page.on('framenavigated', frame => { if (frame === page.mainFrame() && owner.active) owner.active.routes.push(frame.url()); });
    await page.addInitScript(pageMeter);
  }
  if (!value.installed) { await page.evaluate(pageMeter); value.installed = true; }
  return value;
}

/** Starts measuring after fixture setup (login, project, uploads, device pairing) is complete. */
export async function startJourney(page: Page, id: JourneyId, caseName?: string): Promise<Journey> {
  const owner = await recorder(page);
  const journey: Journey = { page, id, ...(caseName ? { caseName } : {}), startedMs: Date.now(), actions: [], typedFields: [], routes: [] };
  owner.active = journey;
  return journey;
}

const offCanvas = (url: string): boolean => {
  const value = new URL(url);
  return value.pathname !== '/' || !new URLSearchParams(value.hash.slice(1)).get('project');
};

export function measurement(journey: Journey): JourneyMeasurement {
  return {
    actions: [...journey.actions],
    typedFields: [...journey.typedFields],
    historyExpansions: journey.actions.filter(action => HISTORY.test(action.label)).length,
    deviceSettingsVisits: journey.actions.filter(action => DEVICE_SETTINGS.test(action.label)).length,
    routeVisits: [...journey.routes],
    offCanvasRouteVisits: journey.routes.filter(offCanvas),
    elapsedMs: Date.now() - journey.startedMs,
  };
}

export const named = (m: JourneyMeasurement, pattern: RegExp): number => m.actions.filter(action => pattern.test(action.label)).length;

const passed = (check: BudgetCheck): boolean => 'pass' in check ? check.pass : check.measured <= check.max && (check.min === undefined || check.measured >= check.min);

/**
 * Stops measuring, captures the screenshot and writes the entry. The shared D10 conditions always apply: the chat
 * history is never opened, no device-management or off-canvas route visit, no conversation panel and no
 * horizontal overflow. Journey-specific budgets come from `checks`.
 */
export async function finishJourney(journey: Journey, options: { d10: string; checks?: (m: JourneyMeasurement) => BudgetCheck[]; evidence?: unknown; notes?: string[] }): Promise<JourneyMeasurement> {
  const { page } = journey;
  const owner = recorders.get(page); if (owner?.active === journey) owner.active = undefined;
  const m = measurement(journey);
  const viewport = page.viewportSize()!;
  const layout = await page.evaluate(() => {
    const workspace = document.querySelector<HTMLElement>('.design-workspace');
    const panel = document.querySelector<HTMLElement>('.conversation-panel');
    return {
      documentOverflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      workspaceOverflow: workspace ? Math.max(0, workspace.scrollWidth - workspace.clientWidth) : -1,
      conversationPanelVisible: !!panel && panel.offsetParent !== null,
    };
  });
  const checks: BudgetCheck[] = [
    { name: 'historyExpansions', measured: m.historyExpansions, max: 0 },
    { name: 'deviceSettingsVisits', measured: m.deviceSettingsVisits, max: 0 },
    { name: 'offCanvasRouteVisits', measured: m.offCanvasRouteVisits.length, max: 0 },
    { name: 'conversationPanelHidden', pass: !layout.conversationPanelVisible },
    { name: 'documentOverflowPx', measured: layout.documentOverflow, max: 1 },
    { name: 'workspaceOverflowPx', measured: layout.workspaceOverflow, max: 1 },
    ...(options.checks?.(m) ?? []),
  ];
  const stem = `${journey.id}${journey.caseName ? `-${journey.caseName}` : ''}-${viewport.width}x${viewport.height}`;
  mkdirSync(resolve(D10_DIR, 'screenshots'), { recursive: true }); mkdirSync(resolve(D10_DIR, 'journeys'), { recursive: true });
  const screenshotPath = resolve(D10_DIR, 'screenshots', `${stem}.png`);
  await page.screenshot({ path: screenshotPath });
  const entry = {
    schemaVersion: 'aimo/canvas-d10-journey/v1',
    generatedAt: new Date().toISOString(),
    journey: journey.id, journeyIndex: D10_JOURNEYS[journey.id].index, journeyTitle: D10_JOURNEYS[journey.id].title,
    ...(journey.caseName ? { case: journey.caseName } : {}),
    viewport, narrowDegradation: viewport.width < 1366,
    d10: options.d10,
    actionCount: m.actions.length,
    clickCount: m.actions.filter(action => action.kind === 'click').length,
    historyExpansions: m.historyExpansions,
    deviceSettingsVisits: m.deviceSettingsVisits,
    routeVisits: m.routeVisits,
    offCanvasRouteVisits: m.offCanvasRouteVisits,
    typedFields: m.typedFields,
    elapsedMs: m.elapsedMs,
    actions: m.actions,
    layout,
    checks: checks.map(check => ({ ...check, passed: passed(check) })),
    passed: checks.every(passed),
    screenshotPath,
    evidence: options.evidence ?? null,
    notes: options.notes ?? [],
    fixtureEvidence: true,
    limitations: ['Browser fixture with the scripted test model and simulated devices; it does not prove design quality or a real Windows/Rhino/GH host (tasks 7.3/7.4).'],
  };
  writeFileSync(resolve(D10_DIR, 'journeys', `${stem}.json`), JSON.stringify(entry, null, 2) + '\n');
  aggregate();
  for (const check of checks) expect(passed(check), `${stem}: ${check.name} ${JSON.stringify(check)}`).toBe(true);
  return m;
}

/** Rebuilds report.json from every journey entry so separate spec files share one machine-readable report. */
function aggregate(): void {
  const directory = resolve(D10_DIR, 'journeys');
  const entries = readdirSync(directory).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(resolve(directory, name), 'utf8')));
  entries.sort((a, b) => a.journeyIndex - b.journeyIndex || String(a.case ?? '').localeCompare(String(b.case ?? '')) || b.viewport.width - a.viewport.width);
  const sizes = D10_SIZES.map(size => `${size.width}x${size.height}`);
  const matrix = Object.entries(D10_JOURNEYS).map(([id, value]) => ({
    journey: id, index: value.index, title: value.title,
    sizes: Object.fromEntries(sizes.map(size => {
      const cases = entries.filter(entry => entry.journey === id && `${entry.viewport.width}x${entry.viewport.height}` === size);
      return [size, cases.length ? { passed: cases.every(entry => entry.passed), actions: cases.map(entry => entry.actionCount), historyExpansions: cases.reduce((sum, entry) => sum + entry.historyExpansions, 0), cases: cases.map(entry => entry.case ?? null) } : null];
    })),
  }));
  writeFileSync(resolve(D10_DIR, 'report.json'), JSON.stringify({
    schemaVersion: 'aimo/canvas-d10-report/v1', generatedAt: new Date().toISOString(), sizes,
    complete: matrix.every(row => sizes.every(size => row.sizes[size]?.passed === true)),
    matrix, entries: entries.map(({ actions: _actions, ...entry }) => entry),
  }, null, 2) + '\n');
}
