// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { chromium, expect } from '@playwright/test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { CloudHttp } from '../apps/cloud/src/http.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import type { ConversationRecord, RunRecord } from '../apps/cloud/src/records.js';
import { CanvasTasks, openCanvasArea, packageLabels, packageRows } from './canvas-verification.js';

const source = resolve(process.argv[2] ?? '.aimo-build/subagent-live-20260909');
const output = resolve(process.argv[3] ?? '.aimo-build/subagent-ui'); mkdirSync(output, { recursive: true });
// Placing the persisted runs on canvas task areas writes to the data directory, so the evidence is read from a copy.
const data = join(output, 'data'); rmSync(data, { recursive: true, force: true }); cpSync(join(source, 'data'), data, { recursive: true });
const port = 38867; const publicUrl = 'http://127.0.0.1:' + port;
const sol = { provider: 'openai-codex', id: 'gpt-5.6-sol' }, flash = { provider: 'antigravity', id: 'gemini-3.8-flash' };
const service = new AiMoSessionService({ dataDirectory: data, publicUrl, taskProgress: false,
  accounts: [{ principalId: 'subagent-verification', accountName: 'subagent-verification', displayName: '真实子代理验收', credentialHash: credentialHash('local-verification-only') }],
  workers: { policy: { allowed: [sol, flash], serviceFastModel: sol, revision: 'ui-verification' } },
});
const login = service.auth.login('subagent-verification', 'local-verification-only'), actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
// Canvas task areas replace conversations: each recorded case becomes an area whose runs are task cards.
const canvas = new CanvasTasks(service, actor), runs = service.store.all<RunRecord>('run');
const cases = service.store.all<ConversationRecord>('conversation').map(value => value.summary).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
for (const conversation of cases) {
  const recorded = runs.filter(value => value.run.conversationId === conversation.conversationId);
  const area = canvas.createArea(conversation.projectId, recorded[0]!.run.frozenInput.boardId, conversation.title);
  canvas.place(area.areaId, conversation.conversationId, recorded.map(value => value.run.runId));
}
const project = service.project(actor, cases.find(value => value.title === 'mixed-sol-flash')!.projectId);
const server = new CloudHttp(service, { publicUrl, webRoot: resolve('apps/web/dist'), designWorkflows: true });
await server.listen(port);
const optionsPath = resolve('.aimo-build/browser-libs/launch-options.json');
let local: Record<string, unknown> = {}; try { local = JSON.parse(readFileSync(optionsPath, 'utf8')); } catch { /* Installed browser defaults. */ }
const browser = await chromium.launch({ ...local, headless: true, args: ['--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await openCanvasArea(page, publicUrl, 'subagent-verification', 'local-verification-only', project.name);
  await expect(page.getByLabel('当前任务区').locator('option')).toHaveCount(2);
  await page.getByLabel('当前任务区').selectOption({ label: 'mixed-sol-flash' });
  const expectModels = async () => {
    await expect(packageRows(page)).toHaveCount(2);
    const labels = await packageLabels(page);
    expect(labels.some(value => value.includes('：gpt-5.6-sol'))).toBe(true); expect(labels.some(value => value.includes('：gemini-3.8-flash'))).toBe(true);
  };
  await expectModels();
  await page.screenshot({ path: join(output, 'real-model-results.png') });
  await page.reload(); await page.getByLabel('当前任务区').selectOption({ label: 'mixed-sol-flash' });
  await expectModels();
  const choose = async (option: string | RegExp) => {
    await page.getByRole('button', { name: /^子任务模型：/ }).click();
    await page.getByRole('menu', { name: '子任务模型' }).getByRole('menuitemradio', { name: option }).click();
  };
  await choose('只用 gpt-5.6-sol');
  await expect(page.getByRole('button', { name: '子任务模型：只用 gpt-5.6-sol', exact: true })).toBeVisible();
  await page.screenshot({ path: join(output, 'worker-model-selection.png') });
  const captured: any[] = [];
  await page.route('**/api/v1/task-areas/*/actions', route => {
    captured.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'ui_capture_only', category: 'conflict', message: 'UI request capture only; no model launched.', retryPolicy: 'never', traceId: 'ui.capture' }) });
  });
  const send = async (intent: string) => { await page.getByLabel('设计意图', { exact: true }).fill(intent); await page.getByRole('button', { name: '发送 (Enter)', exact: true }).click(); };
  await send('UI model selection capture only');
  await expect.poll(() => captured.length).toBe(1);
  expect(captured[0].intent.workerConfig).toEqual({ allowedModels: [sol] });
  await choose(/^路由：自动/);
  await send('UI automatic routing capture only');
  await expect.poll(() => captured.length).toBe(2);
  expect(captured[1].intent.workerConfig).toBeUndefined();
  expect(errors).toEqual([]);
  // The canvas has no worker timeline bars, and model choice narrows to one model or leaves routing automatic.
  writeFileSync(join(output, 'RESULTS.json'), JSON.stringify({ surface: 'canvas task card', actualModelRows: 2, reloadPreserved: true, selectedPolicies: captured.map(value => value.intent.workerConfig ?? 'automatic'), newModelCalls: 0, notOnCanvas: ['worker timeline bars', 'multiple-model selection'], pageErrors: errors }, null, 2) + '\n');
  console.log('Real persisted worker results on canvas task cards, reload and single-model/automatic selection verified.');
} finally { await browser.close(); await server.close(); }
