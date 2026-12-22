// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { chromium, expect } from '@playwright/test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { CloudHttp } from '../apps/cloud/src/http.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import { projectWorkerTask } from '../apps/cloud/src/subagents/bridge.js';
import { id } from '../apps/cloud/src/store.js';
import type { RunRecord } from '../apps/cloud/src/records.js';
import type { TaskRecord } from '../packages/agent-orchestrator/src/core/index.js';
import { ManagedPiFactory } from '../apps/cloud/test/support/round2.js';
import { CanvasTasks, openCanvasArea, packageRows } from './canvas-verification.js';

const output = resolve(process.argv[2] ?? '.aimo-build/orchestration-controls-ui-fixture');
mkdirSync(output, { recursive: true });
const data = join(output, 'data'); rmSync(data, { recursive: true, force: true });
const port = 38869; const publicUrl = 'http://127.0.0.1:' + port;
const principalId = 'orchestration-ui-fixture'; const credential = 'local-ui-fixture-only';
const actor = { kind: 'user' as const, principalId, sessionId: '', csrfToken: '' };
const sol = { provider: 'openai-codex', id: 'gpt-5.6-sol' };
const flash = { provider: 'antigravity', id: 'gemini-3.8-flash' };
const pi = new ManagedPiFactory();
const service = new AiMoSessionService({ dataDirectory: data, initialize: true, publicUrl, taskProgress: false, piFactory: pi,
  accounts: [{ principalId, accountName: principalId, displayName: '编排 UI Fixture', credentialHash: credentialHash(credential) }],
  workers: { policy: { allowed: [sol, flash], serviceFastModel: sol, revision: 'ui-fixture' } },
});
const project = service.createProject(actor, '编排控制 UI Fixture');
const canvas = new CanvasTasks(service, actor), area = canvas.createArea(project.projectId, project.defaultBoardId, 'queued-running-and-knowledge');
const receiptIntent = 'Create a completed fixture run for UI state verification.', receipt = canvas.submit(area.areaId, receiptIntent);
const conversationId = service.getRun(actor, receipt.runId).run.conversationId;
const terminalDeadline = Date.now() + 5000;
while (service.getRun(actor, receipt.runId).run.phase !== 'terminal') {
  if (Date.now() >= terminalDeadline) throw new Error('Fixture parent run did not complete.');
  await new Promise(resolve => setTimeout(resolve, 5));
}
const artifactRef = service.artifacts.createManaged(project.projectId, receipt.runId, '立面设计说明.md', '# 立面设计说明\n\n入口比例与遮阳构造。', 'file', 'text/markdown');
const failedArtifactRef = service.artifacts.createManaged(project.projectId, receipt.runId, '规范摘要.md', '# 规范摘要\n\n用于失败状态 UI 验收。', 'file', 'text/markdown');
const acceptedAt = Date.parse(service.getRun(actor, receipt.runId).run.acceptedAt); const batchId = id();
const baseTask = { batchId, submissionKey: 'ui-fixture', payloadHash: 'sha256:ui-fixture',
  scope: { principalId, projectId: project.projectId, conversationId, runId: receipt.runId },
  modelPolicyRevision: 'ui-fixture', revision: 2, acceptance: 'pending' as const, queuedAt: acceptedAt + 10,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: null }, reservedTokens: 16000, priceIncomplete: false, steering: [],
};
const tasks: TaskRecord[] = [
  { ...baseTask, id: id(), input: { instruction: '实现立面参数模块', purpose: '实现立面参数模块', inputRefs: [], dependency: 'required' }, requestedModel: sol, resolvedModel: sol,
    observedModel: sol, modelVerification: 'matched', thinkingLevel: 'medium', state: 'running', startedAt: acceptedAt + 80, modelRequestStartedAt: acceptedAt + 120 },
  { ...baseTask, id: id(), input: { instruction: '整理规范引用', purpose: '整理规范引用', inputRefs: [], dependency: 'advisory' }, requestedModel: flash, resolvedModel: flash,
    modelVerification: 'unverified', thinkingLevel: 'off', state: 'queued', revision: 1, queuedAt: acceptedAt + 20 },
  { ...baseTask, id: id(), input: { instruction: '检查已完成摘要', purpose: '检查已完成摘要', inputRefs: [], dependency: 'advisory' }, requestedModel: flash, resolvedModel: flash,
    modelVerification: 'unverified', thinkingLevel: 'off', state: 'succeeded', revision: 3, queuedAt: acceptedAt + 30, startedAt: acceptedAt + 90,
    modelRequestStartedAt: acceptedAt + 110, finishedAt: acceptedAt + 180, result: { text: '摘要候选已生成；供应商响应身份未提供。' } },
];
for (const task of tasks) service.store.put('worker_task', task.id, task);
const runRecord = service.store.require<RunRecord>('run', receipt.runId);
runRecord.run.workerTasks = tasks.map(task => projectWorkerTask(task));
service.store.put('run', receipt.runId, runRecord);
// Two lanes in progress at once: one host delivery, one preparation that does not touch the host.
const planStep = (title: string, status: string, proposed: string) => ({ stepId: id(), title, activity: status === 'running' ? title : '', proposedStatus: proposed, status, kind: 'execution', dependencies: [], artifactRefs: [], messageIds: [], toolCallIds: [] });
const planId = id();
service.store.put('task_plan', receipt.runId, { runId: receipt.runId, conversationId, state: { tasks: [], nextId: 4 }, generation: 0, mapping: {}, hostSteps: [], planning: {},
  plan: { schemaVersion: 'aimo/task-plan/v1', planId, runId: receipt.runId, revision: 1, goal: '并行车道', updatedAt: new Date().toISOString(),
    steps: [planStep('生成变体三', 'running', 'in_progress'), planStep('准备变体四候选', 'running', 'in_progress'), planStep('交付', 'pending', 'pending')] } });
const completedOutcome = runRecord.run.outcome;

const server = new CloudHttp(service, { publicUrl, webRoot: resolve('apps/web/dist'), designWorkflows: true }); await server.listen(port);
const optionsPath = resolve('.aimo-build/browser-libs/launch-options.json');
let local: Record<string, unknown> = {}; try { local = JSON.parse(readFileSync(optionsPath, 'utf8')); } catch { /* Installed browser defaults. */ }
const browser = await chromium.launch({ ...local, headless: true, args: ['--disable-dev-shm-usage'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
const errors: string[] = []; const jobStates: string[] = []; const failedJobStates: string[] = []; let jobPolls = 0; let failedJobPolls = 0; let indexed = false; let removed = false;
const jobId = id(); const failedJobId = id(); const timestamp = new Date().toISOString(); const generation = 'fixture-generation-v1'; const profile = 'fixture-profile-v1';
const job = (state: 'queued' | 'running' | 'indexed') => ({ jobId, projectId: project.projectId, sourceRef: artifactRef, generation, profile, state, createdAt: timestamp, updatedAt: new Date().toISOString(), ...(state === 'indexed' ? { chunks: 3 } : {}) });
const failedJob = (state: 'queued' | 'running' | 'failed') => ({ jobId: failedJobId, projectId: project.projectId, sourceRef: failedArtifactRef, generation: 'fixture-failed-generation-v1', profile, state, createdAt: timestamp, updatedAt: new Date().toISOString(), ...(state === 'failed' ? { errorCode: 'knowledge_fixture_failed' } : {}) });
const source = { sourceId: artifactRef.artifactId, projectId: project.projectId, sourceRef: artifactRef, generation, profile, title: '立面设计说明.md', generated: true, deleted: false, indexedAt: timestamp };
await context.route('**/api/v1/projects/*/knowledge**', route => {
  const request = route.request(); const method = request.method(); const pathname = new URL(request.url()).pathname;
  if (method === 'GET' && pathname.endsWith('/knowledge')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: true, sources: indexed && !removed ? [source] : [], jobs: [] }) });
  if (method === 'POST' && pathname.endsWith('/knowledge')) {
    const requested = request.postDataJSON() as { sourceRef: { artifactId: string } };
    if (requested.sourceRef.artifactId === failedArtifactRef.artifactId) { failedJobStates.push('queued'); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(failedJob('queued')) }); }
    jobStates.push('queued'); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(job('queued')) });
  }
  if (method === 'DELETE') { removed = true; jobStates.push('removed'); return route.fulfill({ status: 204, body: '' }); }
  return route.fallback();
});
await context.route('**/api/v1/knowledge-jobs/*', route => {
  if (new URL(route.request().url()).pathname.endsWith('/' + failedJobId)) {
    failedJobPolls++; const state = failedJobPolls === 1 ? 'running' as const : 'failed' as const; failedJobStates.push(state);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(failedJob(state)) });
  }
  jobPolls++; const state = jobPolls === 1 ? 'running' as const : 'indexed' as const; jobStates.push(state); if (state === 'indexed') indexed = true;
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(job(state)) });
});

try {
  let page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  await openCanvasArea(page, publicUrl, principalId, credential, project.name, area.title);
  const expectRows = async () => {
    const rows = packageRows(page), row = (state: string) => rows.filter({ has: page.locator('.task-package-state.is-' + state) });
    await expect(rows).toHaveCount(3);
    await expect(row('running')).toHaveAttribute('aria-label', /^实现立面参数模块：gpt-5\.6-sol.* · 执行中 · /);
    await expect(row('queued')).toHaveAttribute('aria-label', /^整理规范引用：gemini-3\.8-flash.* · 排队中 · /);
    await expect(row('succeeded')).toHaveAttribute('aria-label', /^检查已完成摘要：gemini-3\.8-flash.* · 已完成 · /);
  };
  await expectRows();
  await expect(page.locator('.design-resource-card .task-card-step')).toHaveText('1/3 生成变体三');
  await page.locator('.design-resource-card .task-card-expand').click();
  const focus = page.getByRole('dialog', { name: receiptIntent });
  await expect(focus.locator('ul.task-card-packages > li')).toHaveCount(3);
  await page.screenshot({ path: join(output, 'worker-queued-running-fixture.png') });
  await page.keyboard.press('Escape'); await expect(focus).toBeHidden();

  const canvasUrl = page.url();
  await page.reload(); await expectRows();
  await page.close(); page = await context.newPage(); page.on('pageerror', error => errors.push(error.message)); await page.goto(canvasUrl);
  await expectRows();

  const library = page.getByRole('complementary', { name: '项目资料库' });
  const view = async (name: string) => {
    const card = page.locator('.design-resource-card').filter({ hasText: name }).last();
    if (!await card.count()) {
      await page.getByRole('button', { name: '从资料库添加输入', exact: true }).click();
      await library.locator('.design-library-resource').filter({ hasText: name }).getByRole('button', { name: '放到画布', exact: true }).click();
      await library.getByRole('button', { name: '关闭资料库', exact: true }).click();
    }
    await card.locator('header').click({ button: 'right' });
    await page.getByRole('menu', { name: '卡片操作' }).getByRole('menuitem', { name: '查看', exact: true }).click();
    const dialog = page.getByRole('dialog', { name }); await expect(dialog).toBeVisible(); return dialog;
  };
  let dialog = await view('立面设计说明.md');
  await dialog.getByRole('button', { name: '加入项目知识库', exact: true }).click();
  await expect(dialog.locator('.dialog-actions')).toContainText('入库已排队，可以继续建模');
  await expect(dialog.locator('.dialog-actions')).toContainText('正在建立检索索引，可以继续建模', { timeout: 3000 });
  await expect(dialog.locator('.dialog-actions')).toContainText('已入库 · 3 个文本块 · 源版本 v1', { timeout: 3000 });
  await page.screenshot({ path: join(output, 'knowledge-indexed-fixture.png') });
  await page.keyboard.press('Escape'); await expect(dialog).toBeHidden();
  dialog = await view('立面设计说明.md');
  await expect(dialog.locator('.dialog-actions')).toContainText('当前版本已加入项目知识库');
  await dialog.getByRole('button', { name: '移出知识库', exact: true }).click();
  await expect(dialog.locator('.dialog-actions')).toContainText('已移出项目知识库，原文件保留');
  await page.screenshot({ path: join(output, 'knowledge-removed-fixture.png') });
  await page.keyboard.press('Escape'); await expect(dialog).toBeHidden();

  dialog = await view('规范摘要.md');
  await dialog.getByRole('button', { name: '加入项目知识库', exact: true }).click();
  await expect(dialog.locator('.dialog-actions')).toContainText('入库已排队，可以继续建模');
  await expect(dialog.locator('.dialog-actions')).toContainText('正在建立检索索引，可以继续建模', { timeout: 3000 });
  await expect(dialog.locator('.dialog-actions')).toContainText('入库失败：knowledge_fixture_failed', { timeout: 3000 });
  await page.screenshot({ path: join(output, 'knowledge-failed-fixture.png') });

  const after = service.getRun(actor, receipt.runId).run;
  expect(after.phase).toBe('terminal'); expect(after.outcome).toBe(completedOutcome);
  expect(jobStates).toEqual(['queued', 'running', 'indexed', 'removed']); expect(failedJobStates).toEqual(['queued', 'running', 'failed']); expect(errors).toEqual([]);
  writeFileSync(join(output, 'RESULTS.json'), JSON.stringify({ evidenceKind: 'private_scripted_ui_fixture', realEmbeddingOrProviderClaim: false, surface: 'canvas task card',
    taskPlan: { currentStep: '1/3 生成变体三', runningLeaves: 2 },
    workerPackages: { running: 1, queued: 1, succeeded: 1, focusDetail: true, reloadPreserved: true, reconnectPreserved: true, models: [sol, flash] },
    // The canvas task card has no timeline bars, response-identity copy, compile diagnostics, turn-structure panel, live stream or parallel-lane marker.
    notOnCanvas: ['worker timeline bars', 'response identity verification copy', 'candidate compile diagnostics', 'cooperation economy panel', 'live worker stream', 'parallel lane header'],
    knowledge: { indexed: { states: jobStates, sourceRef: artifactRef, sourceVersion: artifactRef.version, generation, profile, removed: true }, failed: { states: failedJobStates, sourceRef: failedArtifactRef, sourceVersion: failedArtifactRef.version, errorCode: 'knowledge_fixture_failed' } },
    completedRun: { runId: receipt.runId, before: completedOutcome, after: after.outcome, unchanged: after.outcome === completedOutcome }, pageErrors: errors }, null, 2) + '\n');
  console.log('Scripted canvas fixture verified worker packages on the task card, reload/reconnect persistence and knowledge indexed/failed/remove states.');
} finally { await context.close(); await browser.close(); await server.close(); }
