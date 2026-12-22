// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join, dirname, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { FAST_CANVAS_COHORT_V4 } from '../apps/cloud/test/support/fast-canvas-off-cohort-v4.js';
import { fastCanvasPrompt, parseFastCanvasPlan, evaluateFastCanvasPlan } from '../apps/cloud/src/canvas/fast-planner.js';

const [runtimeRoot, modelsFile, authFile, outputFile] = process.argv.slice(2);
if (![runtimeRoot, modelsFile, authFile, outputFile].every(value => value && isAbsolute(value)) || existsSync(outputFile!)) throw new Error('Supply absolute runtime/config/read-only-auth/new-output paths. Evidence cannot be overwritten.');
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
const fixtures = structuredClone(FAST_CANVAS_COHORT_V4);
const expectedCorpusDigest = '50d1bf7e599c4143e6dbacb69ee182826ae1c3fc97f3db05a326c335614d4b1c';
const expectedPromptDigest = '448c1fe1cd46be1de6fc6d4c1b90d3ba6ec6af9caea3a0a5da44c4e22bd5ed22';
if (fixtures.length !== 28 || hash(fixtures) !== expectedCorpusDigest || hash(fixtures.map(f => fastCanvasPrompt(f.input))) !== expectedPromptDigest) throw new Error('Frozen V4 corpus/prompt changed');
const policies = [{ id: 'latency', override: { sort: 'latency' } }];
const candidate = { provider: 'openrouter', id: 'deepseek/deepseek-v4.1-flash-1017', reasoning: 'low' };
const configBytes = readFileSync(modelsFile!, 'utf8'), config = JSON.parse(configBytes);
const { buildModels, FileModelCredentials } = await import(pathToFileURL(join(runtimeRoot!, 'packages/durable-host/dist/index.js')).href);
const sourceCredentials = new FileModelCredentials(authFile!);
const credentials = { read: sourceCredentials.read.bind(sourceCredentials), list: sourceCredentials.list.bind(sourceCredentials),
  async modify() { throw new Error('benchmark_read_only_credentials'); }, async delete() { throw new Error('benchmark_read_only_credentials'); } };
const runtime = buildModels(config, { credentials });
const model = runtime.models.getModel(candidate.provider, candidate.id);
if (!model) throw new Error('Configured qualified model unavailable.');
const piRoot = join(runtimeRoot!, 'node_modules/@earendil-works/pi-ai'), piPackage = JSON.parse(readFileSync(join(piRoot, 'package.json'), 'utf8'));
const { cleanupSessionResources } = await import(pathToFileURL(resolve(piRoot, piPackage.exports['.'].import)).href);
if (piPackage.version !== '1.1.0') throw new Error('Require frozen production SDK1.1');
const rows: any[] = []; let paidCalls = 0;
const report: any = { version: 1, scope: 'frozen-V4-low-latency-routing-qualification', startedAt: new Date().toISOString(), candidate,
  fixtureStatus: 'Exact frozen V4 28 cases, three repeats, low+latency only. Prior default-low84/84 was a different time window; no speed ratio is computed.', fixtures, corpusDigest: hash(fixtures),
  policies: policies.map(policy => ({ ...policy, hash: hash(policy) })), promptDigest: hash(fixtures.map(f => fastCanvasPrompt(f.input))),
  sourceModelConfigurationSha256: createHash('sha256').update(configBytes).digest('hex'), scriptSha256: createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex'),
  sdkVersion: piPackage.version, rounds: 3, maxPaidCalls: 84, maxConcurrentCalls: 2, quantization: 'unchanged; actual served quantization unknown unless reported',
  timingDefinitions: { firstResponseMs: 'HTTP response callback, not a token', firstProviderEventMs: 'first raw parsed SSE event, possibly an empty role event', firstTokenMs: 'first nonempty thinking or visible text delta', firstTextMs: 'first nonempty visible text delta', totalMs: 'SDK invocation until final response' },
  productionChanged: false, qualificationAccepted: false, comparison: 'qualification-only; noncontemporaneous default is not a paired speed baseline', requestOptions: { reasoning: 'low', maxTokens: 4096, maxRetries: 0, timeoutMs: 45000 }, rows };
mkdirSync(dirname(outputFile!), { recursive: true, mode: 0o700 });
const save = () => { report.observedAt = new Date().toISOString(); report.completed = rows.length; report.paidCalls = paidCalls; report.qualificationAccepted = rows.length === 84 && rows.every(row => row.passed); writeFileSync(outputFile!, JSON.stringify(report, null, 2), { mode: 0o600 }); };
save(); // Frozen cohort, expectations, policies and prompt hashes precede all requests.
const jobs = Array.from({ length: 3 }, (_, round) => fixtures.map((fixture, index) => ({ fixture, round, variants: (round + index) % 2 ? [...policies].reverse() : policies }))).flat();

async function run(fixture: typeof fixtures[number], round: number, policy: typeof policies[number]) {
  const started = performance.now(), at = new Date().toISOString(), prompt = fastCanvasPrompt(fixture.input);
  let firstResponseMs: number | null = null, firstProviderEventMs: number | null = null, firstTokenMs: number | null = null, firstTextMs: number | null = null;
  let wirePolicy: unknown, basePolicy: unknown, wireReasoning: unknown, wireModel: unknown, payloadStableExceptSort: boolean | null = null;
  const providerObservations: Array<{ field: string; value: string }> = [];
  const observeProvider = (field: string, value: unknown) => {
    if (typeof value === 'string' && value && value.toLowerCase() !== 'openrouter' && !providerObservations.some(item => item.field === field && item.value === value)) providerObservations.push({ field, value });
  };
  try {
    if (paidCalls >= 84) throw new Error('qualification_call_budget_exhausted');
    paidCalls++;
    const stream = runtime.models.streamSimple(model, { systemPrompt: prompt.system, messages: [{ role: 'user', content: prompt.user, timestamp: Date.now() }] }, {
      reasoning: 'low', maxTokens: 4096, maxRetries: 0, timeoutMs: 45000, signal: AbortSignal.timeout(45000),
      onPayload(payload: any) {
        wireModel = payload.model; wireReasoning = payload.reasoning; basePolicy = structuredClone(payload.provider ?? {});
        if (payload.model !== candidate.id || JSON.stringify(payload.reasoning) !== JSON.stringify({ effort: 'low' }) || payload.provider?.order?.length) throw new Error('ineligible_frozen_routing_configuration');
        const updated = { ...payload, provider: { ...(payload.provider ?? {}), sort: 'latency' } };
        wirePolicy = structuredClone(updated.provider ?? {});
        const before = structuredClone(payload), after = structuredClone(updated);
        before.provider ??= {}; after.provider ??= {}; delete before.provider.sort; delete after.provider.sort;
        payloadStableExceptSort = canonical(before) === canonical(after);
        if (!payloadStableExceptSort) throw new Error('payload_scope_changed');
        return updated;
      },
      onResponse() { firstResponseMs ??= performance.now() - started; },
      onProviderStreamEvent(chunk: any) {
        firstProviderEventMs ??= performance.now() - started;
        observeProvider('sse.provider', chunk?.provider); observeProvider('sse.provider_name', chunk?.provider_name);
      },
    });
    for await (const event of stream) if ((event.type === 'text_delta' || event.type === 'thinking_delta') && event.delta) {
      firstTokenMs ??= performance.now() - started;
      if (event.type === 'text_delta') firstTextMs ??= performance.now() - started;
    }
    const answer = await stream.result(), totalMs = performance.now() - started;
    const text = answer.content.filter((part: any) => part.type === 'text').map((part: any) => part.text).join('');
    const plan = parseFastCanvasPlan(text, fixture.input), semanticPassed = evaluateFastCanvasPlan(plan, fixture.expected);
    const served = [...new Set(providerObservations.map(value => value.value))];
    rows.push({ fixtureId: fixture.id, round, variant: policy.id, policyHash: hash(policy), at, firstResponseMs, firstProviderEventMs, firstTokenMs, firstTextMs, totalMs,
      providerDurationMs: answer.durationMs ?? null, servedProvider: served.length === 1 ? served[0] : 'unknown', providerObservations, servedQuantization: 'unknown',
      basePolicy, wirePolicy, wirePolicyHash: hash(wirePolicy), wireReasoning, wireModel, payloadStableExceptSort,
      stopReason: answer.stopReason, usage: answer.usage, thinkingCharacters: answer.content.filter((part: any) => part.type === 'thinking').reduce((sum: number, part: any) => sum + String(part.thinking ?? '').length, 0), responseId: answer.responseId, responseModel: answer.responseModel ?? answer.model,
      text, plan, semanticPassed, passed: answer.stopReason === 'stop' && semanticPassed && payloadStableExceptSort === true });
  } catch (error) {
    // No credentials or raw HTTP error bodies enter the evidence.
    rows.push({ fixtureId: fixture.id, round, variant: policy.id, policyHash: hash(policy), at, firstResponseMs, firstProviderEventMs, firstTokenMs, firstTextMs,
      totalMs: performance.now() - started, servedProvider: 'unknown', providerObservations, servedQuantization: 'unknown', basePolicy, wirePolicy, wireReasoning, wireModel, payloadStableExceptSort,
      passed: false, error: error instanceof Error ? error.name : 'request_failed' });
  }
  save(); const row = rows.at(-1);
  console.log(JSON.stringify({ completed: rows.length, fixtureId: fixture.id, round, variant: policy.id, passed: row.passed, totalMs: row.totalMs, servedProvider: row.servedProvider }));
}

try {
  await Promise.all(Array.from({ length: 2 }, async () => { for (;;) { const job = jobs.shift(); if (!job) return; for (const policy of job.variants) await run(job.fixture, job.round, policy); } }));
} finally { save(); await cleanupSessionResources(); }
