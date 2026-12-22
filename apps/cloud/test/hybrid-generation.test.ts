// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import type { TaskRecord } from '@aimo/agent-orchestrator';
import { DEFAULT_THRESHOLDS, freezeProfile, type Json } from '@aimo/hybrid-modeling';
import { SHAPE_GENERATION_SCHEMA, type PartLineage } from '@aimo/hybrid-modeling/adapters';
import { HybridModelingBridge, createManagedBytes, readTripoGeneration, type HybridScope, type SubmitRequest, type TripoGenerationOptions } from '../src/hybrid-modeling/bridge.js';
import { hybridWorkerTools } from '../src/hybrid-modeling/tools.js';
import type { RunRecord } from '../src/records.js';
import { FAKE_TRIPO_KEY, FakeTripo } from '../../../packages/hybrid-modeling/test/support/fake-tripo.js';
import { actor, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

function scratch(): string { const root = resolve(import.meta.dirname, '../../../tmp'); mkdirSync(root, { recursive: true }); return mkdtempSync(root + '/hybrid-generation-'); }
async function fixture(t: test.TestContext, tripo?: Partial<TripoGenerationOptions>, fakeOptions: ConstructorParameters<typeof FakeTripo>[0] = { pollsBeforeDone: 1 }) {
  const fake = await new FakeTripo(fakeOptions).start(), directory = scratch(), service = serviceAt(directory, new ManagedPiFactory(), true);
  const task = newTask(service), origin = service.submit(actor, task.conversation.conversationId, task.intent);
  await eventually(() => service.getRun(actor, origin.runId).run.phase === 'terminal', 'origin run');
  const r = service.store.get<RunRecord>('run', origin.runId)!; service.store.put('run', origin.runId, { ...r, run: { ...r.run, phase: 'running', outcome: null } });
  const bridge = new HybridModelingBridge(service.store, service.artifacts, { enabled: true, maxConcurrent: 1, maxMemoryMb: 128,
    ...(tripo ? { tripo: { apiKey: () => FAKE_TRIPO_KEY, baseUrl: fake.baseUrl, sleep: async () => {}, config: { maxPolls: 3, pollIntervalMs: 1, maxPollIntervalMs: 1 }, ...tripo } } : {}) });
  t.after(async () => { await bridge.close(); await service.close(); await fake.close(); rmSync(directory, { recursive: true, force: true }); });
  const scope: HybridScope = { principalId: (actor as { principalId: string }).principalId, projectId: task.project.projectId, runId: origin.runId };
  return { fake, service, bridge, scope };
}
const request = (over: Partial<SubmitRequest>): SubmitRequest => ({ capability: 'shape.generate', submissionKey: 'g1', schema: SHAPE_GENERATION_SCHEMA, inputRefs: [], representation: 'mesh', unit: 'm', topology: 'independent-parts',
  derivative: 'none', partIds: ['massing'], baselineRevision: 'b1', intentRevision: 'i1', interfaceRevision: 'if1', evaluationProfile: 'e1',
  payload: { prompt: 'A small pavilion', frame: { unit: 'm', origin: [0, 0, 0], rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], scale: 1 } } as unknown as Json, ...over });
const fakeTask = (scope: HybridScope) => ({ id: 'task-1', scope: { principalId: scope.principalId, projectId: scope.projectId, conversationId: 'c', runId: scope.runId } }) as unknown as TaskRecord;

test('paid generation is a second explicit opt-in that needs a credential from the environment', () => {
  assert.equal(readTripoGeneration({}), undefined);
  assert.equal(readTripoGeneration({ AIMO_HYBRID_GENERATION: 'tripo' }), undefined, 'no key, no provider');
  assert.equal(readTripoGeneration({ TRIPO_API_KEY: 'k' }), undefined, 'a key alone does not enable paid calls');
  const env: NodeJS.ProcessEnv = { AIMO_HYBRID_GENERATION: 'tripo', TRIPO_API_KEY: 'k1' }, options = readTripoGeneration(env)!;
  env.TRIPO_API_KEY = 'rotated'; assert.equal(options.apiKey(), 'rotated', 'the key is read at call time, never copied');
});

test('Cloud bridge: Tripo generation lands as managed GLB + neutral mesh, then decomposes and evaluates; one paid task per key', async t => {
  const { fake, service, bridge, scope } = await fixture(t, {});
  assert.equal(bridge.generation, 'tripo');
  const job = bridge.submit(scope, request({})); await bridge.settle(job.jobId);
  const done = bridge.status(scope, job.jobId); assert.equal(done.state, 'succeeded', JSON.stringify(done));
  assert.deepEqual(done.provider, { name: 'tripo', jobId: 'fixture-task-1' }); assert.equal(done.module, 'tripo-generation@2');
  const [meshRef, glbRef] = done.outputRefs;
  assert.equal(service.artifacts.get(glbRef!).name, 'hybrid-mesh.glb'); assert.deepEqual(service.artifacts.get(meshRef!).parentRefs, [glbRef]);
  assert.equal(bridge.submit(scope, request({})).jobId, job.jobId); assert.equal(fake.paidSubmissions(), 1, 'same key, one paid task');
  const decompose = bridge.submit(scope, request({ capability: 'shape.decompose', submissionKey: 'd1', schema: 'mesh-decompose/v1', inputRefs: [meshRef!], payload: {} }));
  await bridge.settle(decompose.jobId); const parts = bridge.status(scope, decompose.jobId);
  assert.equal(parts.state, 'succeeded'); assert.equal((parts.payload as unknown as { parts: PartLineage[] }).parts.length, 1, 'welded generated box is one component');
  const profile = freezeProfile({ id: 'gen', version: 1, unit: 'm', referenceRevision: 'r', intentRevision: 'i1', topology: 'independent-parts', scale: 'normalized', thresholds: { ...DEFAULT_THRESHOLDS },
    sampling: { count: 200, seed: 1 }, silhouette: { axis: 'z', resolution: 32 }, openings: [], dimensions: [], anchors: [], sections: [] });
  const evaluation = bridge.submit(scope, request({ capability: 'shape.evaluate', submissionKey: 'e1', schema: 'mesh-evaluate/v1', inputRefs: [meshRef!, meshRef!], payload: { profile, candidateId: 'self' } as unknown as Json }));
  await bridge.settle(evaluation.jobId); const result = bridge.status(scope, evaluation.jobId);
  assert.equal(result.state, 'succeeded', JSON.stringify(result)); assert.equal((result.payload as { passed: boolean }).passed, true);
  const persisted = JSON.stringify(service.store.all('hybrid_job')) + JSON.stringify(service.artifacts.list(scope.projectId)) + readFileSync(service.artifacts.path(glbRef!)).toString('latin1');
  assert.ok(!persisted.includes(FAKE_TRIPO_KEY) && !persisted.includes('Signature='), 'no credential or signed URL is persisted');
});

test('image input: the source image artifact is the GLB parent; failures surface as stable job errors', async t => {
  const { fake, service, bridge, scope } = await fixture(t, {});
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const imageRef = createManagedBytes(service.artifacts, scope.projectId, scope.runId, 'photo.png', png, 'image', 'image/png', []);
  const job = bridge.submit(scope, request({ submissionKey: 'img', inputRefs: [imageRef], payload: { frame: { unit: 'm', origin: [0, 0, 0], rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], scale: 1 } } as unknown as Json }));
  await bridge.settle(job.jobId); const done = bridge.status(scope, job.jobId);
  assert.equal(done.state, 'succeeded', JSON.stringify(done)); assert.deepEqual(service.artifacts.get(done.outputRefs[1]!).parentRefs, [imageRef]);
  fake.submitReplies.push({ status: 403, body: { code: 2010, message: 'Insufficient credits' } });
  const poor = bridge.submit(scope, request({ submissionKey: 'poor' })); await bridge.settle(poor.jobId);
  assert.deepEqual([bridge.status(scope, poor.jobId).state, bridge.status(scope, poor.jobId).error], ['failed', 'tripo_insufficient_credits']);
});

test('timeouts reconcile by query only through the bridge; worker tools only offer generation when it is configured', async t => {
  const { fake, service, bridge, scope } = await fixture(t, {}, { pollsBeforeDone: 10 });
  const job = bridge.submit(scope, request({})); await bridge.settle(job.jobId);
  assert.deepEqual([bridge.status(scope, job.jobId).state, bridge.status(scope, job.jobId).error], ['unknown', 'generation_pending']);
  fake.options.pollsBeforeDone = 0;
  const recovered = await bridge.reconcile(scope, job.jobId);
  assert.equal(recovered.action, 'recovered'); assert.equal(recovered.state, 'succeeded'); assert.equal(fake.paidSubmissions(), 1);
  const record = service.store.get<RunRecord>('run', scope.runId)!;
  const schema = (b: HybridModelingBridge) => JSON.stringify(hybridWorkerTools(b, fakeTask(scope), record).find(x => x.name === 'aimo_hybrid_submit')!.parameters);
  assert.match(schema(bridge), /shape\.generate/);
  const plain = new HybridModelingBridge(service.store, service.artifacts, { enabled: true }); t.after(() => plain.close());
  assert.doesNotMatch(schema(plain), /shape\.generate/); assert.match(schema(plain), /shape\.evaluate/);
  assert.throws(() => plain.submit(scope, request({ submissionKey: 'x' })), /profile_not_configured/);
});
