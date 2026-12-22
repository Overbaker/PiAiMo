// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { loadLocalPiRuntime } from '../apps/cloud/src/pi-config.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import { id } from '../apps/cloud/src/store.js';
import type { WorkerRunConfig } from '@aimo/contracts';
import { CloudHttp } from '../apps/cloud/src/http.js';
import { chromium } from '@playwright/test';
import { CanvasTasks, openCanvasArea, packageRows } from './canvas-verification.js';

const configDirectory = process.argv[2];
if (!configDirectory) throw new Error('Provide the explicitly authorized Pi configuration directory.');
const output = resolve(process.argv[3] ?? '.aimo-build/subagent-live-' + Date.now());
const defaultUi = process.argv[4] === 'default-ui';
const verificationTimeoutMs = 360_000;
const publicUrl = defaultUi ? 'http://127.0.0.1:38868' : 'http://127.0.0.1:1';
mkdirSync(output, { recursive: true });
const configured = await loadLocalPiRuntime(configDirectory, join(output, 'model-cache'), false, ['antigravity']);
const sol = { provider: 'openai-codex', id: 'gpt-5.6-sol' };
const flash = { provider: 'antigravity', id: 'gemini-3.8-flash' };
const service = new AiMoSessionService({ dataDirectory: join(output, 'data'), initialize: true, publicUrl, taskProgress: false,
  ...(defaultUi ? { skillManifest: resolve('.aimo-build/skills/manifest.json') } : {}),
  accounts: [{ principalId: 'subagent-verification', accountName: 'subagent-verification', displayName: 'Subagent verification', credentialHash: credentialHash('local-verification-only') }],
  pi: { provider: configured.provider, model: configured.model, thinkingLevel: configured.thinkingLevel, modelRuntime: configured.runtime },
  workers: { policy: { allowed: [sol, flash], serviceFastModel: sol, revision: 'user-model-selection-20260909', thinkingByModel: { 'openai-codex/gpt-5.6-sol': 'medium', 'antigravity/gemini-3.8-flash': 'off' }, presets: { code: { model: sol, thinkingLevel: 'medium' }, routine: { model: flash, thinkingLevel: 'off' } } }, limits: { taskTimeoutMs: 120000 } },
});
const records: unknown[] = [];
const http = defaultUi ? new CloudHttp(service, { publicUrl, webRoot: resolve('apps/web/dist'), designWorkflows: true }) : undefined;
if (http) await http.listen(38868);
const browser = defaultUi ? await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] }) : undefined;
try {
  const login = service.auth.login('subagent-verification', 'local-verification-only'); const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const project = service.createProject(actor, 'Isolated subagent runtime verification'), canvas = new CanvasTasks(service, actor);
  const cases: { name: string; config: WorkerRunConfig; instruction: string }[] = [
    { name: 'same-sol', config: { lockedModel: sol, allowedModels: [sol] }, instruction: 'Use one aimo_delegate batch to start exactly two independent required child tasks concurrently. Both use openai-codex/gpt-5.6-sol with medium thinking. Child one writes a short standalone C# Clamp utility; child two writes a short standalone C# Lerp utility. Each saves a complete candidate using aimo_create_candidate. Read their results, accept each required task using its actual revision, and deliver the two source code artifact refs with aimo_complete. Do not use a host or make a parameter program; this request is only for source code. Do not implement the child work yourself.' },
    { name: 'mixed-sol-flash', config: { fastModel: sol, allowedModels: [sol, flash] }, instruction: 'Use one aimo_delegate batch for exactly two independent required children. Child one: openai-codex/gpt-5.6-sol, medium thinking, write and save a short C# helper converting degrees to radians. Child two: antigravity/gemini-3.8-flash, off thinking, produce a brief plain-text checklist for identifying a missing required JSON field. These tasks are independent: start them together. Read their results and accept both with actual revisions; summarize and deliver the source code artifact with aimo_complete. Do not invoke any host, create a parameter program, or duplicate their implementation.' },
    { name: 'default-delegation', config: { allowedModels: [sol, flash] }, instruction: '请完成两个互不依赖的交付：一份可复用的纯 C# 幕墙分格数据模块，输入总宽、层数、层高和开间，输出每块单元的二维矩形与层号，包含输入校验和两个调用示例；另一份简明的维护说明，区分 JSON 请求缺少必需字段和身份认证失效时如何核对，附最小请求示例。分别交付源代码和说明。本次只需要数据算法，不连接 Rhino/Grasshopper，不创建参数程序。按当前配置完成即可。' },
  ];
  for (const sample of cases.filter(sample => defaultUi ? sample.name === 'default-delegation' : sample.name !== 'default-delegation')) {
    // Each case is a canvas task area; its run shows as a task card whose packages carry model and state.
    const area = canvas.createArea(project.projectId, project.defaultBoardId, sample.name);
    const receipt = canvas.submit(area.areaId, sample.instruction, sample.config);
    const page = browser ? await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' }) : undefined;
    if (page) await openCanvasArea(page, publicUrl, 'subagent-verification', 'local-verification-only', project.name, sample.name);
    let concurrentUi = false;
    const deadline = Date.now() + verificationTimeoutMs;
    while (service.getRun(actor, receipt.runId).run.phase !== 'terminal' && Date.now() < deadline) {
      if (page && !concurrentUi && await packageRows(page).filter({ has: page.locator('.task-package-state.is-running') }).count() >= 2) {
        await page.screenshot({ path: join(output, 'concurrent-running.png') }); concurrentUi = true;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const timedOut = service.getRun(actor, receipt.runId).run.phase !== 'terminal';
    if (timedOut) service.cancel(actor, receipt.runId, id());
    const run = service.getRun(actor, receipt.runId).run; const tasks = run.workerTasks ?? [];
    const firstTask = [...tasks].sort((left, right) => left.queuedAt - right.queuedAt)[0];
    const initialTasks = firstTask ? tasks.filter(task => task.batchId === firstTask.batchId) : [];
    const overlapPair = initialTasks.flatMap((left, index) => initialTasks.slice(index + 1).map(right => [left, right] as const)).find(([left, right]) =>
      left.modelRequestStartedAt !== undefined && left.finishedAt !== undefined && right.modelRequestStartedAt !== undefined && right.finishedAt !== undefined
      && Math.max(left.modelRequestStartedAt, right.modelRequestStartedAt) < Math.min(left.finishedAt, right.finishedAt));
    const overlap = Boolean(overlapPair);
    const result = { case: sample.name, runId: run.runId, outcome: run.outcome, errorCode: run.error?.code,
      parentModels: run.models, timeoutMs: verificationTimeoutMs, timedOut, overlap, overlapTaskIds: overlapPair?.map(task => task.taskId) ?? [], ...(page ? { concurrentUi } : {}), timingBasis: 'client model stream invocation to worker finish', tasks: tasks.map(task => ({ taskId: task.taskId, batchId: task.batchId, purpose: task.purpose, state: task.state, requested: task.requestedModel, resolved: task.resolvedModel, observed: task.observedModel, thinking: task.thinkingLevel, verification: task.modelVerification, startedAt: task.modelRequestStartedAt, finishedAt: task.finishedAt, errorCode: task.failureCode, usage: task.usage })), deliverableRefs: run.deliverableRefs };
    records.push(result); writeFileSync(join(output, 'RESULTS.json'), JSON.stringify(records, null, 2) + '\n');
    console.log(JSON.stringify(result));
  }
} finally { await browser?.close(); if (http) await http.close(); else await service.close(); }
if (records.some(value => { const row = value as { outcome: string; timedOut: boolean; overlap: boolean; tasks: { state: string; verification: string }[] }; return row.timedOut || row.outcome !== 'succeeded' || !row.overlap || row.tasks.some(task => task.state !== 'succeeded' || task.verification !== 'matched'); })) process.exitCode = 1;
