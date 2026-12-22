// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { FAST_CANVAS_FIXTURES } from '../apps/cloud/test/support/fast-canvas-fixtures.js';
import { FAST_CANVAS_COHORT_V2 } from '../apps/cloud/test/support/fast-canvas-cohort-v2.js';
import { FAST_CANVAS_COHORT_V3 } from '../apps/cloud/test/support/fast-canvas-selection-cohort.js';
import { fastCanvasPrompt, parseFastCanvasPlan, evaluateFastCanvasPlan } from '../apps/cloud/src/canvas/fast-planner.js';

// Explicit paths only. The runtime's credential store is read in place; credentials never enter output.
const [runtimeRoot, modelsFile, authFile, outputFile, roundsValue = '3', cohort = 'original', modelKeys] = process.argv.slice(2);
if (!runtimeRoot || !modelsFile || !authFile || !outputFile || ![runtimeRoot, modelsFile, authFile, outputFile].every(isAbsolute)) throw new Error('Usage: node --import tsx scripts/benchmark-canvas-planner.ts <absolute-runtime-root> <models-file> <auth-file> <output-json> [rounds]');
const rounds = Number(roundsValue);
if (!['original', 'v2', 'v3'].includes(cohort)) throw new Error('Unknown cohort');
const fixtures = cohort === 'v3' ? FAST_CANVAS_COHORT_V3 : cohort === 'v2' ? FAST_CANVAS_COHORT_V2 : FAST_CANVAS_FIXTURES;
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 5 || resolve(outputFile) === resolve(authFile) || resolve(outputFile) === resolve(modelsFile)) throw new Error('Invalid benchmark output or round count');
const { buildModels, FileModelCredentials } = await import(pathToFileURL(resolve(runtimeRoot, 'packages/durable-host/dist/index.js')).href);
const runtime = buildModels(JSON.parse(readFileSync(modelsFile, 'utf8')), { credentials: new FileModelCredentials(authFile) });
const availableCandidates = [
  { key: 'astra-high', provider: 'openai-codex', id: 'gpt-6-astra', reasoning: 'high' },
  { key: 'luna-low', provider: 'openai-codex', id: 'gpt-6-luna', reasoning: 'low' },
  { key: 'deepseek-low', provider: 'openrouter', id: 'deepseek/deepseek-v4.1-flash-1017', reasoning: 'low' },
  { key: 'mimo-pro-off', provider: 'openrouter', id: 'xiaomi/mimo-v2.6-pro', reasoning: 'off' },
  { key: 'mimo-ultraspeed-off', provider: 'openrouter', id: 'xiaomi/mimo-v2.6-pro-ultraspeed', reasoning: 'off' },
];
const selectedKeys = modelKeys?.split(',');
if (selectedKeys?.some(key => !availableCandidates.some(candidate => candidate.key === key))) throw new Error('Unknown benchmark candidate');
const candidates = availableCandidates.filter(candidate => !selectedKeys || selectedKeys.includes(candidate.key));
if (!candidates.some(candidate => candidate.key === 'astra-high') || candidates.length < 2) throw new Error('Astra baseline and at least one candidate required');
const rows: any[] = [], startedAt = new Date().toISOString();
const jobs = Array.from({ length: rounds }, (_, round) => fixtures.flatMap((fixture, i) => candidates.map((_, j) => ({ fixture, round, candidate: candidates[(j + round + i) % candidates.length]! })))).flat();
const expectedRequests = jobs.length;
const percentile = (values: number[], p: number) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.ceil(p * sorted.length) - 1] : null; };
const digest = createHash('sha256').update(JSON.stringify(fixtures)).digest('hex');
const promptDigest = createHash('sha256').update(JSON.stringify(fixtures.map(fixture => fastCanvasPrompt(fixture.input)))).digest('hex');
const report = () => ({
  version: 1, startedAt, observedAt: new Date().toISOString(), scope: 'planner-component', inputs: 'synthetic', cohort, corpusDigest: digest, promptDigest,
  note: 'Paired narrow prompts only. Excludes admission, apply, Rhino, and final delivery. Heldout fixtures are synthetic, not independent human quality labels. Never establishes tenfold whole-generation acceptance.',
  endToEndTargetAccepted: false, expectedRequests, completedRequests: rows.length, rounds,
  candidates: candidates.map(candidate => {
    const values = rows.filter(row => row.candidate === candidate.key);
    const pairs = values.map(row => [rows.find(b => b.candidate === 'astra-high' && b.fixtureId === row.fixtureId && b.round === row.round), row]);
    const ratios = pairs.flatMap(([base, row]) => base?.passed && row.passed && row.latencyMs > 0 ? [base.latencyMs / row.latencyMs] : []);
    return { ...candidate, attempted: values.length, passed: values.filter(row => row.passed).length,
      heldout: { attempted: values.filter(row => row.split === 'heldout').length, passed: values.filter(row => row.split === 'heldout' && row.passed).length },
      p50Ms: percentile(values.map(row => row.latencyMs), .5), p95Ms: percentile(values.map(row => row.latencyMs), .95),
      matchedSuccessfulPairs: ratios.length, medianPairedComponentSpeedup: percentile(ratios, .5),
      eligibleOnThisFixture: values.length === rounds * fixtures.length && values.every(row => row.passed) };
  }), rows,
});
mkdirSync(dirname(outputFile), { recursive: true, mode: 0o700 });
function save() { writeFileSync(outputFile, JSON.stringify(report(), null, 2), { mode: 0o600 }); }
// Four requests total: below existing global16/provider8 limits. No host or project operation is performed.
await Promise.all(Array.from({ length: 4 }, async () => {
  for (;;) {
    const job = jobs.shift(); if (!job) return;
    const { candidate, fixture, round } = job, started = Date.now(), prompt = fastCanvasPrompt(fixture.input);
    try {
      const model = runtime.models.getModel(candidate.provider, candidate.id);
      if (!model) throw new Error('model unavailable');
      const answer = await runtime.models.completeSimple(model, { systemPrompt: prompt.system, messages: [{ role: 'user', content: prompt.user, timestamp: Date.now() }] }, {
        reasoning: candidate.reasoning, maxTokens: 4096, maxRetries: 0, timeoutMs: 45000, signal: AbortSignal.timeout(45000),
      });
      const text = answer.content.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('');
      const plan = parseFastCanvasPlan(text, fixture.input), passed = answer.stopReason === 'stop' && evaluateFastCanvasPlan(plan, fixture.expected);
      rows.push({ candidate: candidate.key, fixtureId: fixture.id, split: fixture.split, round, latencyMs: Date.now() - started, passed,
        stopReason: answer.stopReason, returnedModel: answer.model, plan, usage: answer.usage, syntheticResponse: text });
    } catch { rows.push({ candidate: candidate.key, fixtureId: fixture.id, split: fixture.split, round, latencyMs: Date.now() - started, passed: false, error: 'model_request_failed' }); }
    save();
    if (rows.length % 18 === 0) process.stdout.write(JSON.stringify({ completed: rows.length, summary: report().candidates.map(c => ({ model: c.key, passed: c.passed, attempted: c.attempted, p50Ms: c.p50Ms })) }) + '\n');
  }
}));
save();
process.stdout.write(JSON.stringify(report().candidates, null, 2) + '\n');
