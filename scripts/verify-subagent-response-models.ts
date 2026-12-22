// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import type { WorkerRunConfig, WorkerTaskSummary } from '@aimo/contracts';
import { AiMoSessionService } from '../apps/cloud/src/sessions.js';
import { loadLocalPiRuntime } from '../apps/cloud/src/pi-config.js';
import { CloudHttp } from '../apps/cloud/src/http.js';
import { credentialHash } from '../apps/cloud/src/auth.js';
import { id } from '../apps/cloud/src/store.js';
import { CanvasTasks, packageLabels, packageRows, openProjectCanvas } from './canvas-verification.js';

const configDirectory = process.argv[2];
if (!configDirectory) throw new Error('Provide the explicitly authorized Pi configuration directory.');
const output = resolve(process.argv[3] ?? '.aimo-build/subagent-response-models-' + Date.now());
const port = Number(process.argv[4] ?? 38869);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Provide a valid isolated local port.');
mkdirSync(output, { recursive: true });

const configured = await loadLocalPiRuntime(configDirectory, join(output, 'model-cache'), false, ['openai-codex']);
if (configured.provider !== 'openai-codex' || configured.model !== 'gpt-6-astra') throw new Error('Parent must be configured as openai-codex/gpt-6-astra.');
const sol = { provider: 'openai-codex', id: 'gpt-5.6-sol' };
const luna = { provider: 'openai-codex', id: 'gpt-5.6-luna' };
for (const model of [sol, luna]) if (!configured.runtime.getModel(model.provider, model.id)) throw new Error('Required worker model unavailable: ' + model.id);

const publicUrl = 'http://127.0.0.1:' + port;
const service = new AiMoSessionService({
  dataDirectory: join(output, 'data'), initialize: true, publicUrl, taskProgress: false,
  ...(existsSync(resolve('.aimo-build/skills/manifest.json')) ? { skillManifest: resolve('.aimo-build/skills/manifest.json') } : {}),
  accounts: [{ principalId: 'response-model-verification', accountName: 'response-model-verification', displayName: 'Response model verification', credentialHash: credentialHash('local-verification-only') }],
  pi: { provider: configured.provider, model: configured.model, thinkingLevel: configured.thinkingLevel, modelRuntime: configured.runtime },
  workers: {
    policy: {
      allowed: [sol, luna], serviceFastModel: sol, revision: 'response-model-verification-v1',
      thinkingByModel: { 'openai-codex/gpt-5.6-sol': 'medium', 'openai-codex/gpt-5.6-luna': 'low' },
    },
    responseModelRules: [{ provider: 'openai-codex', aliases: { 'gpt-5.6-sol': 'gpt-5.6-sol', 'gpt-5.6-luna': 'gpt-5.6-luna' } }],
    limits: { taskTimeoutMs: 180_000 },
  },
});
const server = new CloudHttp(service, { publicUrl, webRoot: resolve('apps/web/dist'), designWorkflows: true });
await server.listen(port);
const browserOptionsPath = resolve('.aimo-build/browser-libs/launch-options.json');
let browserOptions: Record<string, unknown> = {};
try { browserOptions = JSON.parse(readFileSync(browserOptionsPath, 'utf8')); } catch { /* Installed browser defaults. */ }
const browser = await chromium.launch({ ...browserOptions, headless: true, args: ['--disable-dev-shm-usage'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' });
const pageErrors: string[] = []; page.on('pageerror', error => pageErrors.push(error.message));
const results: unknown[] = [];

const expectedTask = (task: WorkerTaskSummary, model: typeof sol, thinkingLevel: 'medium' | 'low') => {
  expect(task.state).toBe('succeeded'); expect(task.acceptance).toBe('accepted');
  const requested = typeof task.requestedModel === 'string' ? task.requestedModel : task.requestedModel.provider + '/' + task.requestedModel.id;
  expect(requested).toBe(model.provider + '/' + model.id); expect(task.resolvedModel).toEqual(model); expect(task.observedModel).toEqual(model);
  expect(task.modelVerification).toBe('matched'); expect(task.thinkingLevel).toBe(thinkingLevel);
  expect(task.modelRequestStartedAt).toBeDefined(); expect(task.finishedAt).toBeDefined();
};

try {
  await page.goto(publicUrl);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.getByLabel('账号', { exact: true }).fill('response-model-verification');
  await page.getByLabel('密码', { exact: true }).fill('local-verification-only');
  await page.getByRole('button', { name: '进入工作台 →' }).click();
  const login = service.auth.login('response-model-verification', 'local-verification-only');
  const actor = service.auth.authenticate('aimo_session=' + login.sessionId, undefined);
  const project = service.createProject(actor, 'Response model verification'), canvas = new CanvasTasks(service, actor);
  const cases: { name: string; config: WorkerRunConfig; expected: { model: typeof sol; thinking: 'medium' | 'low' }[]; instruction: string }[] = [
    {
      name: 'response-two-sol', config: { allowedModels: [sol], lockedModel: sol },
      expected: [{ model: sol, thinking: 'medium' }, { model: sol, thinking: 'medium' }],
      instruction: 'Use one aimo_delegate batch for exactly two independent required workers. Both must use openai-codex/gpt-5.6-sol with medium thinking. Worker A returns a concise checklist for validating a width value. Worker B returns a concise checklist for validating a height value. Read both results, accept both using their actual revisions, then call aimo_complete with a short combined summary and no artifacts. Do not implement either checklist yourself and do not use host tools.',
    },
    {
      name: 'response-sol-luna', config: { allowedModels: [sol, luna] },
      expected: [{ model: sol, thinking: 'medium' }, { model: luna, thinking: 'low' }],
      instruction: 'Use one aimo_delegate batch for exactly two independent required workers. Worker A must use openai-codex/gpt-5.6-sol with medium thinking and return a concise C# naming review checklist. Worker B must use openai-codex/gpt-5.6-luna with low thinking and return a concise JSON missing-field review checklist. Start them together, read both results, accept both using their actual revisions, then call aimo_complete with a short combined summary and no artifacts. Do not duplicate their work and do not use host tools.',
    },
  ];

  for (const sample of cases) {
    // Each case is a canvas task area; its run shows as a task card whose packages carry the actual model.
    const area = canvas.createArea(project.projectId, project.defaultBoardId, sample.name);
    const receipt = canvas.submit(area.areaId, sample.instruction, sample.config);
    let sawTwoRunning = false;
    if (sample.name === 'response-sol-luna') {
      await page.goto(publicUrl);
      await openProjectCanvas(page, project.name);
      await expect(page.getByLabel('当前任务区').locator('option')).toHaveCount(2);
      await page.getByLabel('当前任务区').selectOption({ label: sample.name });
    }
    const deadline = Date.now() + 360_000;
    while (service.getRun(actor, receipt.runId).run.phase !== 'terminal' && Date.now() < deadline) {
      if (sample.name === 'response-sol-luna' && !sawTwoRunning && await packageRows(page).filter({ has: page.locator('.task-package-state.is-running') }).count() >= 2) {
        sawTwoRunning = true; await page.screenshot({ path: join(output, 'mixed-running.png') });
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const run = service.getRun(actor, receipt.runId).run;
    if (run.phase !== 'terminal') { service.cancel(actor, receipt.runId, id()); throw new Error(sample.name + ' timed out.'); }
    expect(run.outcome).toBe('succeeded'); expect(run.models).toEqual([{ provider: 'openai-codex', model: 'gpt-6-astra' }]);
    const tasks = [...(run.workerTasks ?? [])].sort((left, right) => left.queuedAt - right.queuedAt);
    expect(tasks).toHaveLength(2); tasks.forEach((task, index) => expectedTask(task, sample.expected[index]!.model, sample.expected[index]!.thinking));
    const overlap = Math.max(...tasks.map(task => task.modelRequestStartedAt!)) < Math.min(...tasks.map(task => task.finishedAt!));
    expect(overlap).toBe(true);
    if (sample.name === 'response-sol-luna') {
      expect(sawTwoRunning).toBe(true);
      // Package labels name the observed model; the verification verdict itself is asserted on the run above.
      const expectIdentities = async () => {
        await expect(packageRows(page)).toHaveCount(2);
        const identities = await packageLabels(page);
        expect(identities.some(value => value.includes('：gpt-5.6-sol') && value.includes(' · 已完成 · '))).toBe(true);
        expect(identities.some(value => value.includes('：gpt-5.6-luna') && value.includes(' · 已完成 · '))).toBe(true);
      };
      await expectIdentities();
      await page.screenshot({ path: join(output, 'mixed-terminal.png') });
      await page.reload();
      await page.getByLabel('当前任务区').selectOption({ label: sample.name });
      await expectIdentities();
      await page.screenshot({ path: join(output, 'mixed-after-reload.png') });
    }
    const result = { case: sample.name, runId: run.runId, parentModels: run.models, outcome: run.outcome, overlap, ...(sample.name === 'response-sol-luna' ? { ui: { sawTwoRunning, terminalIdentities: true, reloadPreserved: true } } : {}), tasks: tasks.map(task => ({ taskId: task.taskId, state: task.state, acceptance: task.acceptance, requestedModel: task.requestedModel, resolvedModel: task.resolvedModel, observedModel: task.observedModel, modelVerification: task.modelVerification, thinkingLevel: task.thinkingLevel, modelRequestStartedAt: task.modelRequestStartedAt, finishedAt: task.finishedAt, usage: task.usage })) };
    results.push(result); writeFileSync(join(output, 'RESULTS.json'), JSON.stringify({ schemaVersion: 'aimo/subagent-response-models/v1', generatedAt: new Date().toISOString(), pageErrors, cases: results }, null, 2) + '\n');
    console.log(JSON.stringify(result));
  }
  expect(pageErrors).toEqual([]);
} finally { await browser.close(); await server.close(); }
