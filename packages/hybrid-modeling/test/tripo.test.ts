// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { HybridModuleRegistry, ModuleJobs, bounds, decodeMesh, meshPoints, object, readGltfMesh, type Json, type ModelingInput } from '../src/core/index.js';
import { MemoryJobs, SHAPE_GENERATION_SCHEMA, TRIPO_MODULE_ID, TRIPO_MODULE_VERSION, TRIPO_RECORD, TripoClient, createFetchTransport, createTripoGenerationModule, mapTripoError, redactCredentials, type TripoExchange } from '../src/adapters/index.js';
import { FileJobs } from '../src/runtime/index.js';
import { FAKE_TRIPO_KEY, FakeTripo, sampleGlb, splitBox } from './support/fake-tripo.js';
import { context, frame, hash, id, outputDir } from './helpers.js';

const config = { model: 'v3.1-20260211', maxPolls: 5, pollIntervalMs: 100, maxPollIntervalMs: 200, faceLimit: 5000 };
const generationInput = (over: Partial<ModelingInput> = {}, payload: Record<string, unknown> = { prompt: 'An L-shaped podium with a tower' }): ModelingInput => ({ schema: SHAPE_GENERATION_SCHEMA, assets: [], representation: 'mesh', unit: 'm', topology: 'independent-parts',
  derivative: 'none', baselineRevision: 'b1', intentRevision: 'i1', partIds: ['massing'], interfaceRevision: 'if1', evaluationProfile: 'e1', payload: { ...payload, frame } as unknown as Json, ...over });
async function setup(t: test.TestContext, options: ConstructorParameters<typeof FakeTripo>[0] = {}, apiKey: string | undefined = FAKE_TRIPO_KEY, store: 'memory' | 'file' = 'memory') {
  const fake = await new FakeTripo(options).start(), exchanges: TripoExchange[] = [], sleeps: number[] = [];
  const client = new TripoClient({ apiKey: () => apiKey, transport: createFetchTransport(fetch, 10_000), baseUrl: fake.baseUrl, recorder: e => exchanges.push(e),
    sleep: async (ms, signal) => { signal.throwIfAborted(); sleeps.push(ms); } });
  const registry = new HybridModuleRegistry(); registry.register(createTripoGenerationModule(client));
  registry.select('shape.generate', { moduleId: TRIPO_MODULE_ID, version: TRIPO_MODULE_VERSION, config });
  const dir = outputDir('tripo'), jobs = store === 'file' ? new FileJobs(dir) : new MemoryJobs();
  t.after(async () => { await fake.close(); if (jobs instanceof FileJobs) jobs.close(); rmSync(dir, { recursive: true, force: true }); });
  return { fake, client, registry, exchanges, sleeps, dir, store: jobs, jobs: new ModuleJobs(registry, jobs, id, hash) };
}

test('text-to-model: one paid POST, bounded backoff polling, credential-free download, Z-up welded neutral mesh plus the original GLB', async t => {
  const { fake, jobs, exchanges, sleeps } = await setup(t, { pollsBeforeDone: 3 });
  const ctx = context(), result = await jobs.prepare('p', 'gen-1', 'shape.generate', generationInput()).run(ctx);
  assert.equal(result.state, 'succeeded', result.error); assert.equal(fake.paidSubmissions(), 1);
  const submit = fake.requests.find(r => r.path === '/v3/generation/text-to-model')!;
  assert.deepEqual(JSON.parse(submit.body.toString()), { prompt: 'An L-shaped podium with a tower', model: 'v3.1-20260211', texture: false, pbr: false, export_uv: false, face_limit: 5000 });
  const download = fake.requests.find(r => r.path.startsWith('/cdn/'))!; assert.equal(download.authorization, undefined, 'the API key never goes to the download host');
  assert.deepEqual(sleeps, [100, 150, 200], 'poll interval grows by 1.5x up to the cap');
  const output = result.output!, [mesh, glb] = output.assets;
  assert.deepEqual([mesh!.mediaType, glb!.mediaType], ['application/vnd.aimo.mesh+json', 'model/gltf-binary']);
  assert.deepEqual(mesh!.sourceRefs, [`${glb!.id}@${glb!.version}#${glb!.hash}`, 'tripo:fixture-task-1']);
  const neutral = decodeMesh(await ctx.assets.read(mesh!, ctx.signal)), b = bounds(meshPoints(neutral));
  // glTF box 2 (x) x 1 (y, up, translated +1) x 3 (z) becomes x: 2, y: 3 (from -z), z: 1 (up) at height 0.5..1.5.
  assert.deepEqual([b.min, b.max].map(v => v.map(x => Math.round(x * 100) / 100)), [[-1, -1.5, 0.5], [1, 1.5, 1.5]]);
  assert.equal(neutral.positions.length / 3, 8, 'seam-split vertices are welded');
  const p = object(output.payload);
  assert.deepEqual([p.provider, p.apiVersion, p.mode, p.requestedModel, p.servedModel, p.modelIdentity, p.creditsConsumed], ['tripo', 'v3', 'text_to_model', 'v3.1-20260211', 'v3.1-20260211', 'provider_reported_match', 10]);
  assert.deepEqual(output.observedModel, { provider: 'tripo', id: 'v3.1-20260211' });
  assert.deepEqual(result.provider, { name: 'tripo', jobId: 'fixture-task-1' });
  const recorded = JSON.stringify(exchanges) + JSON.stringify(result);
  assert.ok(!recorded.includes(FAKE_TRIPO_KEY) && !recorded.includes('Signature=') && recorded.includes('[redacted]'), 'records carry no credential or signed query');
});

test('image-to-model: unbilled upload then one paid POST without a prompt; the GLB keeps the source image lineage', async t => {
  const { fake, jobs } = await setup(t);
  const ctx = context(), png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const image = await ctx.assets.write(png, { mediaType: 'image/png', representation: 'image', frame, sourceRefs: ['upload:photo'] }, ctx.signal);
  const result = await jobs.prepare('p', 'img-1', 'shape.generate', generationInput({ assets: [image] }, {})).run(ctx);
  assert.equal(result.state, 'succeeded', result.error);
  const upload = fake.requests.find(r => r.path === '/v3/files')!;
  assert.match(upload.contentType!, /^multipart\/form-data; boundary=/); assert.ok(upload.body.includes(Buffer.from(png)), 'the image bytes are uploaded');
  const submit = JSON.parse(fake.requests.find(r => r.path === '/v3/generation/image-to-model')!.body.toString());
  assert.deepEqual(submit, { input: 'file_fixture', model: 'v3.1-20260211', texture: false, pbr: false, export_uv: false, face_limit: 5000 });
  assert.equal(object(result.output!.payload).mode, 'image_to_model');
  assert.ok(result.output!.assets[1]!.sourceRefs.includes(`${image.id}@${image.version}#${image.hash}`));
  const prompted = await jobs.prepare('p', 'img-2', 'shape.generate', generationInput({ assets: [image] }, { prompt: 'ignored' })).run(ctx);
  assert.deepEqual([prompted.state, prompted.error], ['failed', 'generation_image_prompt_unsupported']);
  const fakePng = await ctx.assets.write(new TextEncoder().encode('not an image'), { mediaType: 'image/png', representation: 'image', frame, sourceRefs: ['upload:x'] }, ctx.signal);
  const mislabeled = await jobs.prepare('p', 'img-3', 'shape.generate', generationInput({ assets: [fakePng] }, {})).run(ctx);
  assert.deepEqual([mislabeled.state, mislabeled.error], ['failed', 'generation_image_type_unsupported']);
  assert.equal(fake.paidSubmissions(), 1, 'refused inputs never reach a paid submission');
});

test('auto_size profile (2026-09-28): the request asks for real-world metres, the seed is forwarded and the imported bounding box is reported as an estimate', async t => {
  const { fake, registry, jobs } = await setup(t);
  registry.select('shape.generate', { moduleId: TRIPO_MODULE_ID, version: TRIPO_MODULE_VERSION, config: { ...config, faceLimit: 150_000, autoSize: true } });
  const ctx = context(), png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9, 9]);
  const image = await ctx.assets.write(png, { mediaType: 'image/png', representation: 'image', frame, sourceRefs: ['upload:photo'] }, ctx.signal);
  const result = await jobs.prepare('p', 'auto-1', 'shape.generate', generationInput({ assets: [image] }, { modelSeed: 42 })).run(ctx);
  assert.equal(result.state, 'succeeded', result.error);
  const submit = JSON.parse(fake.requests.find(r => r.path === '/v3/generation/image-to-model')!.body.toString());
  assert.deepEqual(submit, { input: 'file_fixture', model: 'v3.1-20260211', texture: false, pbr: false, export_uv: false, model_seed: 42, face_limit: 150_000, auto_size: true });
  const payload = object(result.output!.payload);
  assert.equal(payload.autoSize, true); assert.equal(payload.scale, 'provider_auto_size_estimate');
  // The fixture GLB is a 2 x 1 x 3 (x, y-up, z) box translated +1 along glTF Y: Z-up width 2, depth 3, height 1, never rescaled.
  assert.deepEqual(object(payload.bounds), { unit: 'm', min: [-1, -1.5, 0.5], max: [1, 1.5, 1.5], size: [2, 3, 1] });
  assert.ok(result.output!.diagnostics.includes('scale_provider_estimate') && result.output!.diagnostics.includes('scale_requires_verification'));
  assert.throws(() => registry.select('shape.generate', { moduleId: TRIPO_MODULE_ID, version: TRIPO_MODULE_VERSION, config: { ...config, autoSize: 'yes' } }), /config_unsupported/);
});

test('durable idempotency: same key is one paid task; restart mid-poll reconciles by query only', async t => {
  const { fake, jobs, registry, store } = await setup(t, { pollsBeforeDone: 0 }, FAKE_TRIPO_KEY, 'file');
  const a = jobs.prepare('p', 'k', 'shape.generate', generationInput()), b = jobs.prepare('p', 'k', 'shape.generate', generationInput());
  assert.equal(a.record.id, b.record.id);
  assert.throws(() => jobs.prepare('p', 'k', 'shape.generate', generationInput({}, { prompt: 'Another building' })), /submission_conflict/);
  assert.equal((await a.run(context())).state, 'succeeded'); assert.equal((await b.run(context())).state, 'succeeded');
  assert.equal(fake.paidSubmissions(), 1);
  // Crash window: the receipt is durable, the process dies while polling, a new process reconciles.
  let release!: () => void; fake.hold = new Promise(r => { release = r; });
  const abandoned = new AbortController(), job = jobs.prepare('p', 'k2', 'shape.generate', generationInput({}, { prompt: 'A pavilion' }));
  const running = job.run(context(abandoned.signal));
  while (!store.get('p', job.record.id)?.provider) await new Promise(r => setTimeout(r, 5));
  const restarted = new ModuleJobs(registry, store, id, hash);
  assert.deepEqual(restarted.recoverAfterRestart('p').map(r => [r.state, r.provider?.jobId]), [['interrupted', 'fixture-task-2']]);
  fake.hold = undefined; release();
  const recovered = await restarted.reconcile('p', job.record.id, context());
  assert.equal(recovered.action, 'recovered'); assert.equal(fake.paidSubmissions(), 2, 'k2 was submitted once; recovery added nothing');
  abandoned.abort(); await running;
  assert.equal(store.get('p', job.record.id)?.state, 'succeeded');
});

test('error mapping: definite refusals fail without a task; a lost POST stays unknown and is never retried', async t => {
  const cases: [number, unknown, Record<string, string> | undefined, string][] = [
    [401, { code: 2, message: 'Invalid API key' }, undefined, 'tripo_auth_failed'],
    [403, { code: 2010, message: 'Insufficient credits' }, undefined, 'tripo_insufficient_credits'],
    [400, { code: 2008, message: 'Content policy violation' }, undefined, 'tripo_content_refused'],
    [400, { code: 2002, message: 'Unsupported request parameter' }, undefined, 'tripo_invalid_request'],
  ];
  for (const [status, body, headers, code] of cases) {
    const { fake, jobs } = await setup(t); fake.submitReplies.push({ status, body, ...(headers ? { headers } : {}) });
    const r = await jobs.prepare('p', 'e-' + code, 'shape.generate', generationInput()).run(context());
    assert.deepEqual([r.state, r.error, r.provider], ['failed', code, undefined], code);
  }
  { // 429 rate limit (task not created) is retried after Retry-After; the next attempt creates the one task.
    const { fake, jobs, sleeps } = await setup(t); fake.submitReplies.push({ status: 429, body: { code: 1007, message: 'Rate limit exceeded' }, headers: { 'retry-after': '2' } });
    const r = await jobs.prepare('p', 'rl', 'shape.generate', generationInput()).run(context());
    assert.equal(r.state, 'succeeded'); assert.equal(sleeps[0], 2000); assert.equal(fake.submissions, 1);
  }
  { // Persistent concurrency limit: bounded retries, then a definite failure.
    const { fake, jobs } = await setup(t); for (let i = 0; i < 4; i++) fake.submitReplies.push({ status: 429, body: { code: 2000, message: 'You have exceeded the limit of generation' }, headers: { 'retry-after': '1' } });
    const r = await jobs.prepare('p', 'cl', 'shape.generate', generationInput()).run(context());
    assert.deepEqual([r.state, r.error], ['failed', 'tripo_concurrency_limited']); assert.equal(fake.paidSubmissions(), 4);
  }
  { // Server error after the POST left: the outcome is unknown, not retried, not reconcilable without a receipt.
    const { fake, jobs } = await setup(t); fake.submitReplies.push({ status: 500, body: { code: 5000, message: 'internal' } });
    const r = await jobs.prepare('p', 'se', 'shape.generate', generationInput()).run(context());
    assert.deepEqual([r.state, r.error], ['unknown', 'tripo_submission_outcome_unknown']); assert.equal(fake.paidSubmissions(), 1);
    assert.equal((await jobs.reconcile('p', r.id, context())).action, 'not_reconcilable');
  }
  assert.equal(mapTripoError(429, { code: 1007 }, { 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 5) }).retryAfterMs! > 3000, true);
  assert.equal(mapTripoError(404, { code: 2001 }, {}).code, 'tripo_task_not_found');
  assert.equal(mapTripoError(400, { code: 2015 }, {}).code, 'tripo_version_deprecated');
  assert.equal(mapTripoError(503, 'gateway', {}).code, 'tripo_server_error');
  const client = 'tcli' + '_0123abcd', key = 'tsk' + '_AbC-9_z'; // built at run time so credential scanners stay clean
  assert.equal(redactCredentials(`x ${client} y ${key}`), 'x tcli_[redacted] y tsk_[redacted]');
});

test('terminal provider states are definite failures; a timeout keeps the receipt and later reconciles', async t => {
  for (const [status, code] of [['banned', 'tripo_content_refused'], ['failed', 'tripo_task_failed'], ['expired', 'tripo_output_expired'], ['cancelled', 'tripo_task_cancelled']] as const) {
    const { jobs } = await setup(t, { finalStatus: status, pollsBeforeDone: 0 });
    const r = await jobs.prepare('p', 's-' + status, 'shape.generate', generationInput()).run(context());
    assert.deepEqual([r.state, r.error], ['failed', code]);
  }
  const { fake, jobs } = await setup(t, { pollsBeforeDone: 50 });
  const r = await jobs.prepare('p', 'slow', 'shape.generate', generationInput()).run(context());
  assert.deepEqual([r.state, r.error, r.provider?.jobId], ['unknown', 'generation_pending', 'fixture-task-1']);
  const pending = await jobs.reconcile('p', r.id, context()); assert.equal(pending.action, 'still_unknown');
  fake.options.pollsBeforeDone = 0;
  const recovered = await jobs.reconcile('p', r.id, context()); assert.equal(recovered.action, 'recovered'); assert.equal(fake.paidSubmissions(), 1);
  // A download failure is also delivery-only: reconciling downloads again, never regenerates.
  const second = await setup(t, { pollsBeforeDone: 0 }); second.fake.downloadStatus = 500;
  const d = await second.jobs.prepare('p', 'dl', 'shape.generate', generationInput()).run(context());
  assert.deepEqual([d.state, d.error], ['unknown', 'tripo_download_failed']);
  second.fake.downloadStatus = 200; assert.equal((await second.jobs.reconcile('p', d.id, context())).action, 'recovered'); assert.equal(second.fake.paidSubmissions(), 1);
  // A reconcile that finds the original task ended is a confirmed failure, not a new attempt.
  const third = await setup(t, { pollsBeforeDone: 50 }), slow = await third.jobs.prepare('p', 'f', 'shape.generate', generationInput()).run(context());
  third.fake.options.finalStatus = 'failed'; third.fake.options.pollsBeforeDone = 0;
  const confirmed = await third.jobs.reconcile('p', slow.id, context());
  assert.deepEqual([confirmed.action, confirmed.record.state, confirmed.record.error], ['failure_confirmed', 'failed', 'tripo_task_failed']);
});

test('cancellation is local (v3 has no cancel endpoint): nothing publishes, a late result is recorded for accounting', async t => {
  const { fake, jobs } = await setup(t, { pollsBeforeDone: 50 }), controller = new AbortController();
  let release!: () => void; fake.hold = new Promise(r => { release = r; });
  const job = jobs.prepare('p', 'c', 'shape.generate', generationInput()), running = job.run(context(controller.signal));
  while (fake.requests.filter(r => r.path.startsWith('/v3/tasks/')).length < 1) await new Promise(r => setTimeout(r, 5));
  controller.abort(); const r = await running; fake.hold = undefined; release();
  assert.equal(r.state, 'cancelled'); assert.equal(r.output, undefined);
  assert.ok(!fake.requests.some(q => /cancel/.test(q.path)), 'no provider cancel call exists or is invented');
  assert.equal(TRIPO_RECORD.api.cancel, null);
  fake.options.pollsBeforeDone = 0;
  const late = await jobs.reconcile('p', r.id, context());
  assert.equal(late.action, 'late_result_recorded'); assert.equal(late.record.state, 'cancelled'); assert.equal(late.record.lateResult?.assets.length, 2);
});

test('credentials, pins and download hosts are enforced before any paid work', async t => {
  const missing = await setup(t, {}, '');
  const r = await missing.jobs.prepare('p', 'nokey', 'shape.generate', generationInput()).run(context());
  assert.deepEqual([r.state, r.error], ['failed', 'tripo_credentials_missing']); assert.equal(missing.fake.requests.length, 0);
  assert.throws(() => missing.registry.select('shape.generate', { moduleId: TRIPO_MODULE_ID, version: TRIPO_MODULE_VERSION, config: { ...config, model: 'latest' } }), /generation_model_must_be_pinned/);
  assert.throws(() => missing.registry.select('shape.generate', { moduleId: TRIPO_MODULE_ID, version: TRIPO_MODULE_VERSION, config: { ...config, faceLimit: 10 } }), /invalid_face_limit/);
  assert.throws(() => new TripoClient({ apiKey: () => 'k', transport: async () => { throw new Error('x'); }, sleep: async () => {}, baseUrl: 'http://api.example.com/v3' }), /tripo_base_url_insecure/);
  const client = new TripoClient({ apiKey: () => 'k', transport: async () => ({ status: 200, headers: {}, body: new Uint8Array() }), sleep: async () => {} });
  await assert.rejects(client.download('https://evil.example.com/model.glb', new AbortController().signal), /tripo_download_host_not_allowed/);
  await assert.rejects(client.download('http://tripo-data.rg1.data.tripo3d.com/x.glb', new AbortController().signal), /tripo_download_insecure/);
  assert.equal(TRIPO_RECORD.model.allowed.includes(TRIPO_RECORD.model.pinned), true);
  assert.equal(TRIPO_RECORD.terms.source, 'https://developers.tripo3d.ai/en/terms'); assert.ok(TRIPO_RECORD.terms.unverified.length > 0);
});

test('general GLB import: node transforms, index widths and refusal of compressed geometry', () => {
  const { mesh, report } = readGltfMesh(sampleGlb(splitBox(), [0, 0, 0]));
  assert.equal(report.triangles, 12); assert.equal(report.vertices, 36); assert.equal(report.axisConversion, 'gltf-y-up-to-z-up');
  assert.equal(mesh.indices.length, 36);
  const glb = sampleGlb(), jsonLength = new DataView(glb.buffer).getUint32(12, true), json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
  for (const ext of ['EXT_meshopt_compression', 'KHR_draco_mesh_compression']) {
    const patched = new TextEncoder().encode(JSON.stringify({ ...json, extensionsUsed: [ext] }).padEnd(jsonLength + 64, ' '));
    const out = new Uint8Array(20 + patched.length + (glb.length - 20 - jsonLength)), view = new DataView(out.buffer);
    out.set(glb.subarray(0, 20)); out.set(patched, 20); out.set(glb.subarray(20 + jsonLength), 20 + patched.length);
    view.setUint32(8, out.length, true); view.setUint32(12, patched.length, true);
    assert.throws(() => readGltfMesh(out), /glb_compression_unsupported/);
  }
  assert.throws(() => readGltfMesh(new Uint8Array(40)), /glb_invalid/);
});
