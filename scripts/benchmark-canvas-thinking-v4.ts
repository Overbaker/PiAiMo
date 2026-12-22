// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { FAST_CANVAS_COHORT_V4 } from '../apps/cloud/test/support/fast-canvas-off-cohort-v4.js';
import { fastCanvasPrompt, parseFastCanvasPlan, evaluateFastCanvasPlan } from '../apps/cloud/src/canvas/fast-planner.js';

const [runtimeRoot, modelsFile, authFile, outputFile] = process.argv.slice(2);
if (![runtimeRoot, modelsFile, authFile, outputFile].every(value => value && isAbsolute(value)) || existsSync(outputFile)) throw new Error('Require absolute runtime/models/auth/new-output paths');
const load = (path: string) => import(pathToFileURL(resolve(runtimeRoot, path)).href);
const sdkVersion = JSON.parse(readFileSync(resolve(runtimeRoot, 'node_modules/@earendil-works/pi-ai/package.json'), 'utf8')).version;
if (sdkVersion !== '1.1.0') throw new Error('Expected production Pi AI1.1.0');
const { buildModels, FileModelCredentials } = await load('packages/durable-host/dist/index.js');
const { getSupportedThinkingLevels } = await load('node_modules/@earendil-works/pi-ai/dist/models.js');
const { cleanupSessionResources } = await load('node_modules/@earendil-works/pi-ai/dist/index.js');
const config = JSON.parse(readFileSync(modelsFile, 'utf8')), sourceCredentials = new FileModelCredentials(authFile);
const credentials = { read: sourceCredentials.read.bind(sourceCredentials), list: sourceCredentials.list.bind(sourceCredentials), async modify() { throw new Error('benchmark_read_only_credentials'); }, async delete() { throw new Error('benchmark_read_only_credentials'); } };
const runtime = buildModels(config, { credentials }), model = runtime.models.getModel('openrouter', 'deepseek/deepseek-v4.1-flash-1017');
if (!model || !getSupportedThinkingLevels(model).includes('off') || !getSupportedThinkingLevels(model).includes('low')) throw new Error('Required reasoning levels unavailable');
const rounds = 3, candidates = ['low', 'off'] as const, rows: any[] = [];
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const percentile = (values: number[], p: number) => { const a = [...values].sort((a, b) => a - b); return a.length ? a[Math.ceil(p * a.length) - 1] : null; };
const metadata = { provider: model.provider, id: model.id, api: model.api, reasoning: model.reasoning, thinkingLevelMap: model.thinkingLevelMap, supportedThinkingLevels: getSupportedThinkingLevels(model), thinkingFormat: model.compat?.thinkingFormat };
const manifest = { version: 1, sdkVersion, metadata, rounds, candidates, requestConcurrency: 2, timeoutMs: 45000, maxTokens: 4096, maxRetries: 0, inputs: FAST_CANVAS_COHORT_V4,
  corpusDigest: hash(FAST_CANVAS_COHORT_V4), promptDigest: hash(FAST_CANVAS_COHORT_V4.map(f => fastCanvasPrompt(f.input))), configDigest: hash(config), providerCacheControl: 'uncontrolled-observe-usage-cacheRead' };
const jobs = Array.from({ length: rounds }, (_, round) => FAST_CANVAS_COHORT_V4.flatMap((fixture, i) => candidates.map((_, j) => ({ fixture, round, reasoning: candidates[(j + round + i) % candidates.length]! })))).flat();
const startedAt = new Date().toISOString();
const report = () => ({ version: 1, scope: 'real-model-canvas-planner-component', fullGenerationGoalAccepted: false, productionConfigurationChanged: false, startedAt, observedAt: new Date().toISOString(), manifest, manifestDigest: hash(manifest), expectedRequests: rounds * candidates.length * FAST_CANVAS_COHORT_V4.length, completedRequests: rows.length,
  summary: candidates.map(reasoning => { const values = rows.filter(row => row.reasoning === reasoning); const pairs = values.map(row => ({ row, low: rows.find(low => low.reasoning === 'low' && low.fixtureId === row.fixtureId && low.round === row.round) })); return { reasoning, attempted: values.length, passed: values.filter(row => row.passed).length,
    p50Ms: percentile(values.map(row => row.latencyMs), .5), p95Ms: percentile(values.map(row => row.latencyMs), .95), medianPairedLowToCandidate: percentile(pairs.flatMap(({ row, low }) => row.passed && low?.passed ? [low.latencyMs / row.latencyMs] : []), .5),
    thinkingTokens: values.reduce((sum, row) => sum + (row.usage?.reasoning ?? 0), 0), eligibleOnThisCohort: values.length === rounds * FAST_CANVAS_COHORT_V4.length && values.every(row => row.passed) }; }), rows });
mkdirSync(dirname(outputFile), { recursive: true, mode: 0o700 });
const save = () => writeFileSync(outputFile, JSON.stringify(report(), null, 2), { mode: 0o600 });
save();
await Promise.all(Array.from({ length: manifest.requestConcurrency }, async () => {
  for (;;) {
    const job = jobs.shift(); if (!job) return;
    const { fixture, round, reasoning } = job, prompt = fastCanvasPrompt(fixture.input), started = Date.now();
    let sentReasoning: unknown;
    try {
      const answer = await runtime.models.completeSimple(model, { systemPrompt: prompt.system, messages: [{ role: 'user', content: prompt.user, timestamp: Date.now() }] }, {
        reasoning, maxTokens: manifest.maxTokens, maxRetries: 0, timeoutMs: manifest.timeoutMs, signal: AbortSignal.timeout(manifest.timeoutMs),
        onPayload(payload: any) { sentReasoning = payload.reasoning; },
      });
      const text = answer.content.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('');
      const plan = parseFastCanvasPlan(text, fixture.input), semanticPassed = evaluateFastCanvasPlan(plan, fixture.expected);
      const wirePassed = JSON.stringify(sentReasoning) === JSON.stringify({ effort: reasoning === 'off' ? 'none' : 'low' });
      rows.push({ fixtureId: fixture.id, category: fixture.category, round, reasoning, latencyMs: Date.now() - started, passed: answer.stopReason === 'stop' && semanticPassed && wirePassed && answer.model === model.id,
        semanticPassed, wirePassed, sentReasoning, stopReason: answer.stopReason, returnedModel: answer.model, usage: answer.usage,
        thinkingCharacters: answer.content.filter((part: any) => part.type === 'thinking').reduce((sum: number, part: any) => sum + String(part.thinking ?? '').length, 0), plan, syntheticResponse: text });
    } catch (error) { rows.push({ fixtureId: fixture.id, category: fixture.category, round, reasoning, latencyMs: Date.now() - started, passed: false, error: 'model_request_failed', errorName: error instanceof Error ? error.name : 'Other', sentReasoning }); }
    save();
    if (rows.length % 14 === 0) process.stdout.write(JSON.stringify({ completed: rows.length, summary: report().summary }) + '\n');
  }
}));
save(); await cleanupSessionResources(); process.stdout.write(JSON.stringify(report().summary, null, 2) + '\n');
