// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/**
 * Opt-in REAL Tripo acceptance (task 2.1). Every test is skipped unless AIMO_TRIPO_LIVE selects it; credentials come
 * only from the environment, e.g.
 *   AIMO_TRIPO_LIVE=text    node --env-file=/etc/aimo/tripo.env --import tsx --test test/hybrid-tripo-live.test.ts   (paid, 10 credits)
 *   AIMO_TRIPO_LIVE=image   ...                                                                                   (paid, 20 credits)
 *   AIMO_TRIPO_LIVE=recover AIMO_TRIPO_LIVE_TASK=<task id> ...   (free: restart recovery of an existing task, query only)
 * Redacted exchanges and a summary go to the ignored tmp/tripo-live-evidence/ directory, never into the repository.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { freezeProfile, DEFAULT_THRESHOLDS, boxMesh, decodeMesh, bounds, meshPoints, diagonal, transformMesh, type EvaluationProfile, type Json, type JobRecord, type MeshData } from '@aimo/hybrid-modeling';
import { SAMPLES, combined, defaults } from '@aimo/hybrid-modeling/benchmarks';
import { TripoClient, createFetchTransport, TRIPO_RECORD, SHAPE_GENERATION_SCHEMA, type PartLineage, type TripoExchange } from '@aimo/hybrid-modeling/adapters';
import { HybridModelingBridge, createManagedBytes, type HybridScope, type JobView, type SubmitRequest } from '../src/hybrid-modeling/bridge.js';
import type { RunRecord } from '../src/records.js';
import { actor, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';
import { renderMeshPng } from './support/render-png.js';

const mode = process.env.AIMO_TRIPO_LIVE ?? '';
const tmpRoot = resolve(import.meta.dirname, '../../../tmp');
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((ok, fail) => { const t = setTimeout(ok, ms); signal.addEventListener('abort', () => { clearTimeout(t); fail(signal.reason); }, { once: true }); });
const FRAME = { unit: 'm', origin: [0, 0, 0], rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], scale: 1 };

async function liveFixture(t: test.TestContext) {
  assert.ok(process.env.TRIPO_API_KEY?.trim(), 'TRIPO_API_KEY must come from the environment (EnvironmentFile), never from the repository');
  mkdirSync(tmpRoot, { recursive: true });
  const directory = mkdtempSync(tmpRoot + '/tripo-live-'), exchanges: TripoExchange[] = [];
  const service = serviceAt(directory, new ManagedPiFactory(), true);
  const task = newTask(service), origin = service.submit(actor, task.conversation.conversationId, task.intent);
  await eventually(() => service.getRun(actor, origin.runId).run.phase === 'terminal', 'origin run');
  const r = service.store.get<RunRecord>('run', origin.runId)!; service.store.put('run', origin.runId, { ...r, run: { ...r.run, phase: 'running', outcome: null } });
  const scope: HybridScope = { principalId: (actor as { principalId: string }).principalId, projectId: task.project.projectId, runId: origin.runId };
  const bridge = new HybridModelingBridge(service.store, service.artifacts, { enabled: true, maxConcurrent: 1, maxAssetBytes: 256 * 1024 * 1024,
    tripo: { apiKey: () => process.env.TRIPO_API_KEY, recorder: e => exchanges.push(e), config: { faceLimit: 5000, pollIntervalMs: 3000, maxPollIntervalMs: 15_000, maxPolls: 150 } } });
  t.after(async () => { await bridge.close(); await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const client = new TripoClient({ apiKey: () => process.env.TRIPO_API_KEY, transport: createFetchTransport(fetch), sleep });
  return { service, bridge, scope, exchanges, client };
}
const request = (over: Partial<SubmitRequest>): SubmitRequest => ({ capability: 'shape.generate', submissionKey: 'live-1', schema: SHAPE_GENERATION_SCHEMA, inputRefs: [], representation: 'mesh', unit: 'm',
  topology: 'independent-parts', derivative: 'none', partIds: ['massing'], baselineRevision: 'b1', intentRevision: 'i1', interfaceRevision: 'if1', evaluationProfile: 'live-e1', payload: { frame: FRAME } as unknown as Json, ...over });
/** Uniform, centred normalization so a generated mesh (provider units) can be compared with a known reference. */
function normalized(mesh: MeshData): MeshData {
  const b = bounds(meshPoints(mesh)), c = [0, 1, 2].map(k => (b.min[k]! + b.max[k]!) / 2), s = 1 / diagonal(b);
  return transformMesh(mesh, p => [(p[0] - c[0]!) * s, (p[1] - c[1]!) * s, (p[2] - c[2]!) * s]);
}
const profile = (id: string, referenceRevision: string): EvaluationProfile => freezeProfile({ id, version: 1, unit: 'm', referenceRevision, intentRevision: 'i1', topology: 'independent-parts', scale: 'normalized',
  thresholds: { ...DEFAULT_THRESHOLDS }, sampling: { count: 2000, seed: 7 }, silhouette: { axis: 'z', resolution: 64 }, openings: [], dimensions: [], anchors: [], sections: [] });

/** Mesh pipeline (2.3) and evaluation (5.1) on a delivered generation, with the evidence summary. */
async function pipeline(ctx: Awaited<ReturnType<typeof liveFixture>>, done: JobView, summary: Record<string, unknown>, reference?: MeshData) {
  const { service, bridge, scope } = ctx;
  assert.equal(done.state, 'succeeded', JSON.stringify(done));
  const [meshRef, glbRef] = done.outputRefs; assert.ok(meshRef && glbRef);
  assert.equal(service.artifacts.get(glbRef).mediaType, 'model/gltf-binary');
  assert.ok(service.artifacts.get(meshRef).parentRefs.some(p => p.artifactId === glbRef.artifactId), 'neutral mesh keeps the provider GLB as parent');
  summary.meshSummary = bridge.read(scope, meshRef, { kind: 'summary' });
  const decompose = bridge.submit(scope, request({ capability: 'shape.decompose', submissionKey: 'decompose-' + meshRef.artifactId, schema: 'mesh-decompose/v1', inputRefs: [meshRef], payload: {} }));
  await bridge.settle(decompose.jobId); const parts = bridge.status(scope, decompose.jobId);
  assert.equal(parts.state, 'succeeded', JSON.stringify(parts).slice(0, 400));
  const lineage = (parts.payload as unknown as { parts: PartLineage[] }).parts; assert.ok(lineage.length >= 1 && lineage.every(p => p.sourceAsset.startsWith(meshRef.artifactId + '@1')));
  summary.parts = { count: lineage.length, segmentation: (parts.payload as { segmentation: string }).segmentation, largestTriangles: Math.max(...lineage.map(p => p.triangles)) };
  const mesh = decodeMesh(new Uint8Array(readFileSync(service.artifacts.path(meshRef)))), b = bounds(meshPoints(mesh));
  const candidates: [string, ReturnType<typeof bridge.saveCandidate>['meshRef'], ReturnType<typeof bridge.saveCandidate>['meshRef']][] = [['self', meshRef, meshRef], ['bbox-proxy', meshRef, bridge.saveCandidate(scope, 'bbox-proxy', boxMesh(b.min, b.max), [meshRef]).meshRef]];
  if (reference) candidates.push(['known-reference', bridge.saveCandidate(scope, 'reference-normalized', normalized(reference), []).meshRef, bridge.saveCandidate(scope, 'generated-normalized', normalized(mesh), [meshRef]).meshRef]);
  const evaluations: Record<string, unknown> = {};
  for (const [name, ref, candidate] of candidates) {
    const ev = bridge.submit(scope, request({ capability: 'shape.evaluate', submissionKey: 'eval-' + name + meshRef.artifactId, schema: 'mesh-evaluate/v1', inputRefs: [ref, candidate], payload: { profile: profile('tripo-live-' + name, ref.artifactId + '@1'), candidateId: name } as unknown as Json }));
    await bridge.settle(ev.jobId); const result = bridge.status(scope, ev.jobId); assert.equal(result.state, 'succeeded', JSON.stringify(result).slice(0, 400));
    evaluations[name] = result.payload;
  }
  assert.equal((evaluations.self as { passed: boolean }).passed, true, 'a mesh evaluated against itself passes');
  summary.evaluations = evaluations;
}
function writeEvidence(name: string, exchanges: TripoExchange[], summary: Record<string, unknown>) {
  const out = tmpRoot + '/tripo-live-evidence'; mkdirSync(out, { recursive: true });
  writeFileSync(`${out}/${name}.exchanges.redacted.json`, JSON.stringify(exchanges, null, 2)); writeFileSync(`${out}/${name}.summary.json`, JSON.stringify(summary, null, 2));
}

test('REAL Tripo v3 text-to-model: one paid task, imported, decomposed and evaluated', { skip: mode !== 'text' && 'AIMO_TRIPO_LIVE=text (paid)', timeout: 30 * 60_000 }, async t => {
  const ctx = await liveFixture(t), { bridge, scope, exchanges, client } = ctx;
  const before = await client.balance(AbortSignal.timeout(30_000)); assert.ok(before.balance >= 20, 'refusing to spend: balance below 20 credits');
  const sample = SAMPLES.find(s => s.id === 'massing-l-podium-tower')!;
  const req = request({ submissionKey: 'live-text-1', payload: { prompt: `${sample.prompt} Plain white architectural massing model, simple solid volumes, no people, no vegetation.`, frame: FRAME } as unknown as Json });
  const job = bridge.submit(scope, req); await bridge.settle(job.jobId);
  const done = bridge.status(scope, job.jobId), again = bridge.submit(scope, req), posts = exchanges.filter(e => e.method === 'POST' && e.url.includes('/generation/'));
  const summary: Record<string, unknown> = { at: new Date().toISOString(), mode: 'text', pinned: TRIPO_RECORD.model.pinned, before, job: done, sameKeyJob: again.jobId === job.jobId, paidPosts: posts.length };
  try {
    assert.equal(again.jobId, job.jobId); assert.equal(posts.length, 1, 'exactly one paid submission');
    await pipeline(ctx, done, summary);
  } finally { summary.after = await client.balance(AbortSignal.timeout(30_000)); writeEvidence('text', exchanges, summary); }
});

test('REAL Tripo v3 image-to-model from a synthetic render: one paid task, compared with the known reference', { skip: mode !== 'image' && 'AIMO_TRIPO_LIVE=image (paid)', timeout: 30 * 60_000 }, async t => {
  const ctx = await liveFixture(t), { service, bridge, scope, exchanges, client } = ctx;
  const before = await client.balance(AbortSignal.timeout(30_000)); assert.ok(before.balance >= 30, 'refusing to spend: balance below 30 credits');
  const sample = SAMPLES.find(s => s.id === 'massing-stacked-offset')!, reference = combined(sample.build(defaults(sample)));
  const imageRef = createManagedBytes(service.artifacts, scope.projectId, scope.runId, 'massing-stacked-offset.png', renderMeshPng(reference), 'image', 'image/png', []);
  const req = request({ submissionKey: 'live-image-1', inputRefs: [imageRef] });
  const job = bridge.submit(scope, req); await bridge.settle(job.jobId);
  const done = bridge.status(scope, job.jobId), posts = exchanges.filter(e => e.method === 'POST' && e.url.includes('/generation/'));
  const summary: Record<string, unknown> = { at: new Date().toISOString(), mode: 'image', sample: sample.id, pinned: TRIPO_RECORD.model.pinned, before, job: done, paidPosts: posts.length };
  try {
    assert.equal(posts.length, 1, 'exactly one paid submission');
    const glbRef = done.outputRefs[1]; assert.ok(glbRef && service.artifacts.get(glbRef).parentRefs.some(p => p.artifactId === imageRef.artifactId), 'the GLB keeps the source image as parent');
    await pipeline(ctx, done, summary, reference);
  } finally { summary.after = await client.balance(AbortSignal.timeout(30_000)); writeEvidence('image', exchanges, summary); }
});

test('REAL Tripo restart recovery: an interrupted job with a receipt is reconciled by query only (free)', { skip: mode !== 'recover' && 'AIMO_TRIPO_LIVE=recover AIMO_TRIPO_LIVE_TASK=<id>', timeout: 10 * 60_000 }, async t => {
  const taskId = process.env.AIMO_TRIPO_LIVE_TASK; assert.ok(taskId, 'AIMO_TRIPO_LIVE_TASK is required');
  const ctx = await liveFixture(t), { service, bridge, scope, exchanges, client } = ctx;
  const before = await client.balance(AbortSignal.timeout(30_000));
  const task = await client.task(taskId, AbortSignal.timeout(30_000));
  const req = request({ submissionKey: 'live-recover-1', payload: { prompt: 'recovered', frame: FRAME } as unknown as Json });
  // Simulated crash after the paid submission: the durable record holds the receipt; the process restarted.
  const prepared = bridge.jobs.prepare(`${scope.projectId}/${scope.runId}`, req.submissionKey, 'shape.generate', { schema: req.schema, assets: [], representation: 'mesh', unit: 'm', topology: 'independent-parts', derivative: 'none',
    baselineRevision: 'b1', intentRevision: 'i1', partIds: ['massing'], interfaceRevision: 'if1', evaluationProfile: 'live-e1', payload: req.payload });
  const record = service.store.get<JobRecord>('hybrid_job', prepared.record.id)!;
  service.store.put('hybrid_job', record.id, { ...record, state: 'interrupted', error: 'process_restarted', provider: { name: 'tripo', jobId: taskId },
    receipt: { provider: 'tripo', taskId, model: TRIPO_RECORD.model.pinned, apiVersion: 'v3', mode: task.type === 'image_to_model' ? 'image_to_model' : 'text_to_model' } });
  const recovered = await bridge.reconcile(scope, record.id);
  const summary: Record<string, unknown> = { at: new Date().toISOString(), mode: 'recover', before, action: recovered.action, job: recovered };
  try {
    assert.equal(recovered.action, 'recovered', JSON.stringify(recovered));
    assert.equal(exchanges.filter(e => e.method === 'POST').length, 0, 'recovery never submits');
    await pipeline(ctx, bridge.status(scope, record.id), summary);
  } finally { summary.after = await client.balance(AbortSignal.timeout(30_000)); writeEvidence('recover', exchanges, summary); }
});
