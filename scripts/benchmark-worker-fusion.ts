// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { evaluateWorkerReport } from './worker-model-fixtures.mjs';
import { workerFusionFixtures as workerModelFixtures, fusionContract, assertFusionEligible, fusedPackage, evaluateFusedReport } from './worker-fusion-fixtures.mjs';
import { maxConcurrency } from './benchmark-worker-concurrency.mjs';

const [runtimeRoot, modelsFile, authFile, outputFile, roundsValue = '1', selected = 'astra-high-chain,deepseek-low-chain,deepseek-low-fused'] = process.argv.slice(2);
if (![runtimeRoot, modelsFile, authFile, outputFile].every(value => value && isAbsolute(value))) throw new Error('Usage: benchmark-worker-fusion.ts <SDK1.1 runtime root> <models.json> <auth.json> <output.json> [rounds1..3] [candidate keys]');
const rounds = Number(roundsValue), setupOnly = process.argv.includes('--setup-only');
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 3 || [authFile, modelsFile].some(path => resolve(path) === resolve(outputFile)) || existsSync(outputFile)) throw new Error('Invalid benchmark arguments');
const load = (path: string) => import(pathToFileURL(resolve(runtimeRoot, path)).href);
const sdkVersion = JSON.parse(readFileSync(resolve(runtimeRoot, 'node_modules/@earendil-works/pi-durable/package.json'), 'utf8')).version;
if (sdkVersion !== '1.1.0') throw new Error('Benchmark requires frozen production SDK1.1.0');
const { Harness, createRegistry, defineExtension, MemoryStorage, configure } = await load('node_modules/@earendil-works/pi-durable/dist/index.js');
const { cleanupSessionResources } = await load('node_modules/@earendil-works/pi-ai/dist/index.js');
const { BACKGROUND_CONTEXT: context } = await load('node_modules/@earendil-works/chord/dist/context/index.js');
const { buildModels, validateModels, FileModelCredentials } = await load('packages/durable-host/dist/index.js');
const { workerServices } = await load('packages/durable-host/dist/workers.js');
const { createExtension, IdentityDoc, ScopeDoc, StatusDoc, Reservations, WorkerResults } = await load('packages/ext-aimo-workers/dist/index.js');
const configured = JSON.parse(readFileSync(modelsFile, 'utf8'));
const sourceCredentials = new FileModelCredentials(authFile);
const credentials = { read: sourceCredentials.read.bind(sourceCredentials), list: sourceCredentials.list.bind(sourceCredentials),
  async modify() { throw new Error('benchmark_credential_refresh_disallowed'); }, async delete() { throw new Error('benchmark_credential_write_disallowed'); } };
const catalog = [
  { key: 'astra-high-chain', provider: 'openai-codex', id: 'gpt-6-astra', thinkingLevel: 'high', fused: false },
  { key: 'deepseek-low-chain', provider: 'openrouter', id: 'deepseek/deepseek-v4.1-flash-1017', thinkingLevel: 'low', fused: false },
  { key: 'deepseek-low-fused', provider: 'openrouter', id: 'deepseek/deepseek-v4.1-flash-1017', thinkingLevel: 'low', fused: true },
];
workerModelFixtures.forEach(assertFusionEligible);
const keys = selected.split(',');
if (catalog.some(candidate => !keys.includes(candidate.key)) || keys.length !== 3 || new Set(keys).size !== keys.length || keys.some(key => !catalog.some(candidate => candidate.key === key))) throw new Error('Distinct baseline and candidates required');
const candidates = keys.map(key => catalog.find(candidate => candidate.key === key)!);
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const percentile = (values: number[], p: number) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.ceil(p * sorted.length) - 1] : null; };
const rows: any[] = [], startedAt = new Date().toISOString();
const runtimeDigest = hash(['packages/ext-aimo-workers/dist/tasks.js', 'packages/ext-aimo-workers/dist/index.js', 'packages/durable-host/dist/workers.js'].map(path => [path, readFileSync(resolve(runtimeRoot, path), 'utf8')]));
const manifest = { fusionContract, runtimeDigest, storage: "official-MemoryStorage", providerCacheControl: "uncontrolled-observe-usage-cacheRead", modelConfigDigest: hash(configured), credentialPolicy: "read-only-no-refresh", nodeVersion: process.version, fixtures: workerModelFixtures, candidates, rounds, sdkVersion, limits: { concurrent: 4, perRun: 4, perPrincipal: 4, perProvider: 4, queued: 256, perRunQueued: 32, queueTimeoutMs: 90000, taskTimeoutMs: 60000 }, stream: { maxTokens: 2048, timeoutMs: 45000, maxRetries: 0 }, toolCount: 0 };
const summary = () => candidates.flatMap(candidate => workerModelFixtures.map(fixture => {
  const attempts = rows.filter(row => row.candidate === candidate.key && row.fixtureId === fixture.id);
  const pairs = attempts.map(row => ({ row, baseline: rows.find(base => base.candidate === 'astra-high-chain' && base.fixtureId === fixture.id && base.round === row.round) }));
  return { candidate: candidate.key, fixtureId: fixture.id, attempted: attempts.length, passed: attempts.filter(row => row.passed).length, setupFailures: attempts.filter(row => ['delegation', 'authentication-preflight'].includes(row.failureStage)).length, modelTrials: attempts.filter(row => row.modelCalls > 0).length,
    p50Ms: percentile(attempts.map(row => row.wallMs), .5), p95Ms: percentile(attempts.map(row => row.wallMs), .95),
    pairedSuccessfulSpeedup: percentile(pairs.flatMap(({ row, baseline }) => row.passed && baseline?.passed ? [baseline.wallMs / row.wallMs] : []), .5),
    eligibleForThisSyntheticTask: attempts.length === rounds && attempts.every(row => row.passed) };
}));
const report = () => ({ version: 1, scope: setupOnly ? 'setup-only-no-model-calls' : 'real-model-pure-worker-chain-fusion-experiment', startedAt, observedAt: new Date().toISOString(), manifest, manifestDigest: hash(manifest),
  fullGenerationGoalAccepted: false, note: 'Actual SDK1.1 Harness/model calls, worker host capacity port, queue/dependency handoff and final deterministic output checks. Predeclared fusion contract, original chain plus three new heldout synthetic chains; all stage outputs checked. Synthetic arithmetic/constraint tasks only; no real Rhino, independent visual quality, parent planning or full product delivery. No 10x whole-generation claim.',
  expectedTrials: rounds * workerModelFixtures.length * candidates.length, completedTrials: rows.length, summary: summary(), rows });
mkdirSync(dirname(outputFile), { recursive: true, mode: 0o700 });
const save = () => writeFileSync(outputFile, JSON.stringify(report(), null, 2), { mode: 0o600 });
save();
for (let round = 0; round < rounds; round++) for (let fixtureIndex = 0; fixtureIndex < workerModelFixtures.length; fixtureIndex++) {
  const fixture = workerModelFixtures[fixtureIndex]!;
  for (let offset = 0; offset < candidates.length; offset++) {
    const candidate = candidates[(offset + round + fixtureIndex) % candidates.length]!;
    const workPackages = candidate.fused ? [fusedPackage(fixture)] : fixture.packages;
    const trialStartedAt = Date.now();
    const runtime = buildModels(configured, { credentials, roles: { ...configured.models, workerFast: { provider: candidate.provider, id: candidate.id, thinkingLevel: candidate.thinkingLevel } } });
    try { await validateModels(runtime, AbortSignal.timeout(30000)); if (!runtime.roles.workerFast || !runtime.health.workerFast?.available) throw new Error('worker_model_role_unavailable'); } catch {
      rows.push({ candidate: candidate.key, fixtureId: fixture.id, round, passed: false, failed: true, failureStage: 'authentication-preflight', failureCode: 'benchmark_authentication_preflight_failed', modelCalls: 0, wallMs: Date.now() - trialStartedAt });
      save(); continue;
    }
    const calls: any[] = [], reservations: Record<string, { queuedAt: number; runningAt?: number; releasedAt?: number }> = {};
    const stream = runtime.models.streamSimple.bind(runtime.models);
    runtime.models.streamSimple = (model: any, transcript: any, options: any = {}) => {
      const call: any = { startedAt: Date.now(), model: candidate.id };
      calls.push(call);
      const events = stream(model, transcript, { ...options, ...manifest.stream, signal: AbortSignal.any([options.signal, AbortSignal.timeout(45000)].filter(Boolean)) });
      void events.result().then((message: any) => Object.assign(call, { finishedAt: Date.now(), stopReason: message.stopReason, returnedModel: message.model, usage: message.usage })).catch(() => { call.finishedAt = Date.now(); call.failed = true; });
      return events;
    };
    const storage = new MemoryStorage(), registry = createRegistry();
    registry.install(defineExtension({ name: 'aimo-core' }));
    const host: any = { scope: { read: async () => ({ ok: true, value: { revision: 1, entries: [] } }) }, artifacts: { authorize: async () => ({ ok: true, value: undefined }) } };
    const extension = createExtension(host); registry.install(extension);
    const harness = await Harness.open(storage, { models: runtime.models, registry, settings: { model: runtime.parent.model } }, context);
    host.workers = workerServices({ harness, models: runtime, limits: manifest.limits, runKey: () => 'synthetic-benchmark', authorize: () => true });
    if (!host.workers.waitForCapacity) throw new Error('Actual worker host capacity port required');
    const conversation = await harness.createConversation({ ownership: { kind: 'ownerless' }, init: async (tx: any, id: any) => {
      Object.assign(await tx.doc(IdentityDoc, id), { tenant: 'synthetic', principalId: 'benchmark', projectId: 'public-fixture', conversationId: 'benchmark-parent' });
      Object.assign(await tx.doc(ScopeDoc, id), { revision: 1, entries: [] });
      await tx.doc(StatusDoc, id); await configure(tx, id, { extensions: registry.snapshot().installed() });
    } }, context);
    const unsubscribe = harness.observeCommits({ advance: (publication: any) => {
      try {
        for (const change of publication.changes) if (change.type === 'document' && change.kind === 'change' && change.record.kind === Reservations.definition.kind) {
          for (const entry of Object.values(change.value.entries) as any[]) {
            const row = reservations[entry.packageId] ??= { queuedAt: entry.createdAt };
            if (entry.startedAt) row.runningAt = entry.startedAt;
            if (entry.state === 'released' && !row.releasedAt) row.releasedAt = Date.now();
          }
        }
      } catch (error) { console.error('Benchmark commit observer:', error); }
    }, end: () => {} });
    const acceptedAt = Date.now(); let timedOut = false, failed = false, failureStage: string | undefined, failureCode: string | undefined, errorName: string | undefined, stage = 'delegation';
    const timer = setTimeout(() => { timedOut = true; void conversation.abort(context, { background: true }); }, 90000);
    try {
      await extension.tools[0].execute({ packages: workPackages.map(pack => ({ ...pack, scope: [], inputRefs: [], role: 'workerFast' })) }, {
        conversationId: conversation.id, callId: 'benchmark-delegate', registry: registry.snapshot(), snapshot: harness.snapshot.bind(harness), commit: (change: any) => conversation.commit(change, context),
      }, context);
      if (!setupOnly) { stage = 'worker-runtime'; harness.resume(); await conversation.waitForIdle(context); }
    } catch (error) {
      failed = true; failureStage = stage;
      const value = error as { code?: unknown; message?: unknown; name?: unknown };
      failureCode = typeof value.code === 'string' && /^[A-Za-z0-9_]+$/.test(value.code) ? value.code : typeof value.message === 'string' ? value.message.match(/worker_[a-z_]+(?::[A-Za-z0-9_]+)?/)?.[0] ?? 'unclassified' : 'unclassified';
      errorName = ['Error', 'TypeError', 'RangeError'].includes(String(value.name)) ? String(value.name) : 'OtherError';
    }
    const results = Object.values((await harness.snapshot(WorkerResults, conversation.id, context))?.tasks ?? {}) as any[];
    const fusedResult = results.find(value => value.packageId === 'fused');
    const quality = candidate.fused
      ? evaluateFusedReport(fusedResult?.text ?? '', fixture).map(value => ({ ...value, passed: fusedResult?.state === 'completed' && value.passed, state: fusedResult?.state ?? 'missing' }))
      : fixture.packages.map(pack => { const result = results.find(value => value.packageId === pack.id); return { packageId: pack.id, passed: result?.state === 'completed' && evaluateWorkerReport(result.text, (fixture.expected as any)[pack.id]), state: result?.state ?? 'missing', syntheticOutput: result?.text ?? '', usage: result?.usage }; });
    const finishedAt = Date.now(), passed = !failed && !timedOut && quality.every(value => value.passed) && calls.length === workPackages.length;
    rows.push({ candidate: candidate.key, fixtureId: fixture.id, round, trialStartedAt, acceptedAt, finishedAt, setupMs: acceptedAt - trialStartedAt, workerWallMs: finishedAt - acceptedAt, wallMs: finishedAt - trialStartedAt, passed, ...(setupOnly ? { setupPassed: !failed && calls.length === 0 } : {}), failed, failureStage, failureCode, errorName, timedOut, observedModelConcurrency: maxConcurrency(calls.map(call => ({ start: call.startedAt, end: call.finishedAt })), finishedAt), expectedModelCalls: workPackages.length, modelCalls: calls.length, calls, reservations, quality, split: fixture.split, fused: candidate.fused, rawReports: results.map(result => ({ packageId: result.packageId, state: result.state, syntheticOutput: result.text, usage: result.usage })), executionPromptDigest: hash(workPackages), inputDigest: hash(fixture.packages), qualityDigest: hash(fixture.expected) });
    clearTimeout(timer); unsubscribe.detach(); await harness.close(context);
    save(); process.stdout.write(JSON.stringify({ completed: rows.length, fixture: fixture.id, candidate: candidate.key, passed, ...(setupOnly ? { setupPassed: !failed && calls.length === 0 } : {}), wallMs: finishedAt - trialStartedAt, modelCalls: calls.length }) + '\n');
  }
}
process.stdout.write(JSON.stringify(summary(), null, 2) + '\n');

// Direct Harness callers own provider session resources; close idle Codex sockets after all results are saved.
await cleanupSessionResources();
