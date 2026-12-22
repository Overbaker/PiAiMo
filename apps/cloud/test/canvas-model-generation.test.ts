// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CanvasModelGenerationJob, CanvasModelGenerationList } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { createManagedBytes } from '../src/hybrid-modeling/bridge.js';
import { FAKE_TRIPO_KEY, FakeTripo } from '../../../packages/hybrid-modeling/test/support/fake-tripo.js';
import { account, actor, ManagedPiFactory } from './support/round2.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
async function fixture(t: test.TestContext, generation: boolean, fakeOptions: ConstructorParameters<typeof FakeTripo>[0] = { pollsBeforeDone: 1 }) {
  const root = resolve(import.meta.dirname, '../../../tmp'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(root + '/canvas-generation-'), fake = await new FakeTripo(fakeOptions).start();
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [account, { ...account, principalId: 'outsider', accountName: 'outsider' }], piFactory: new ManagedPiFactory(),
    ...(generation ? { hybridModeling: { maxConcurrent: 1, tripo: { apiKey: () => FAKE_TRIPO_KEY, baseUrl: fake.baseUrl, sleep: async () => {}, config: { maxPolls: 3, pollIntervalMs: 1, maxPollIntervalMs: 1 } } } } : {}) });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); await http.listen(0);
  t.after(async () => { await http.close(); await service.close(); await fake.close(); rmSync(directory, { recursive: true, force: true }); });
  const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`, project = service.createProject(actor, 'Canvas generation');
  const session = service.auth.login('round2', 'round2-test-only');
  const headers = { Cookie: 'aimo_session=' + session.sessionId, Origin: 'http://127.0.0.1:3000', 'X-CSRF-Token': session.session.csrfToken, 'Content-Type': 'application/json' };
  const url = `${base}/api/v1/projects/${project.projectId}/model-generations`;
  const list = async () => (await (await fetch(url, { headers })).json()) as CanvasModelGenerationList;
  const start = async (body: unknown, h: Record<string, string> = headers) => { const r = await fetch(url, { method: 'POST', headers: h, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as CanvasModelGenerationJob & { code?: string } }; };
  const image = (bytes = PNG, mediaType = 'image/png', kind: 'image' | 'pdf' = 'image') => createManagedBytes(service.artifacts, project.projectId, { principalId: 'round2' }, 'source', bytes, kind, mediaType, []);
  const settled = async (jobId: string) => { let job: CanvasModelGenerationJob | undefined;
    for (let i = 0; i < 200; i++) { job = (await list()).jobs.find(j => j.jobId === jobId); if (job && !['queued', 'running'].includes(job.state)) return job; await new Promise(r => setTimeout(r, 20)); }
    return job!; };
  return { fake, service, headers, list, start, image, settled, projectId: project.projectId };
}

test('unavailable: without hybrid modeling or a Tripo credential the list says so and starting is refused', async t => {
  const { list, start, image, fake } = await fixture(t, false);
  assert.deepEqual(await list(), { available: false, jobs: [] });
  const refused = await start({ sourceRef: image(), options: {} });
  assert.equal(refused.status, 503); assert.equal(refused.body.code, 'hybrid_generation_unavailable'); assert.equal(fake.requests.length, 0);
});

test('an image card generates one GLB with provenance; repeats reuse the job; CSRF and project scope are enforced', async t => {
  const { list, start, image, settled, fake, service, headers } = await fixture(t, true);
  assert.equal((await list()).available, true);
  const sourceRef = image();
  const first = await start({ sourceRef, options: { faceLimit: 2000 } }); assert.equal(first.status, 200, JSON.stringify(first.body));
  const again = await start({ sourceRef, options: { faceLimit: 2000 } }); assert.equal(again.body.jobId, first.body.jobId, 'same card version and options is the same job');
  const done = await settled(first.body.jobId);
  assert.equal(done.state, 'succeeded', JSON.stringify(done)); assert.equal(done.creditsConsumed, 20, 'recorded image-to-model price'); assert.equal(done.reconcilable, false);
  const glb = service.artifacts.get(done.resultRef!); assert.equal(glb.mediaType, 'model/gltf-binary'); assert.deepEqual(glb.parentRefs, [sourceRef]); assert.deepEqual([glb.origin, glb.uploadedBy, glb.sourceRunId], ['uploaded', 'round2', undefined]);
  assert.equal(fake.paidSubmissions(), 1);
  assert.equal(JSON.parse(fake.requests.find(r => r.path.endsWith('/image-to-model'))!.body.toString()).face_limit, 2000);
  const other = await start({ sourceRef, options: { faceLimit: 3000 } }); assert.notEqual(other.body.jobId, first.body.jobId, 'different options are a different job');
  const noCsrf = await start({ sourceRef, options: {} }, { ...headers, 'X-CSRF-Token': 'wrong' }); assert.equal(noCsrf.status, 403);
  const foreign = service.createProject({ ...actor, principalId: 'outsider' } as typeof actor, 'Other');
  const crossRef = createManagedBytes(service.artifacts, foreign.projectId, { principalId: 'outsider' }, 'x.png', PNG, 'image', 'image/png', []);
  const cross = await start({ sourceRef: crossRef, options: {} }); assert.equal(cross.status, 403);
});

test('a PDF page needs its rendered raster; the key is the card version, page and options, not the raster', async t => {
  const { start, image, settled, fake } = await fixture(t, true);
  const pdf = image(new TextEncoder().encode('%PDF-1.4'), 'application/pdf', 'pdf');
  const missing = await start({ sourceRef: pdf, page: 2, options: {} }); assert.equal(missing.status, 400); assert.equal(missing.body.code, 'model_generation_image_required');
  const job = await start({ sourceRef: pdf, page: 2, imageRef: image(), options: {} }); assert.equal(job.status, 200);
  const rerender = await start({ sourceRef: pdf, page: 2, imageRef: image(), options: {} }); assert.equal(rerender.body.jobId, job.body.jobId, 're-rendering the page does not pay again');
  const done = await settled(job.body.jobId); assert.equal(done.state, 'succeeded'); assert.equal(done.page, 2); assert.ok(done.imageRef);
  assert.equal(fake.paidSubmissions(), 1);
});

test('failures are reported on the job; a timed-out job is reconciled on retry without paying again', async t => {
  const { start, image, settled, fake } = await fixture(t, true, { pollsBeforeDone: 10 });
  fake.submitReplies.push({ status: 403, body: { code: 2010, message: 'Insufficient credits' } });
  const poorRef = image(), poor = await start({ sourceRef: poorRef, options: {} }), failed = await settled(poor.body.jobId);
  assert.deepEqual([failed.state, failed.errorCode, failed.resultRef], ['failed', 'tripo_insufficient_credits', undefined]);
  // A definite refusal left nothing paid pending, so the same card may try again as a new attempt.
  const topUp = await start({ sourceRef: poorRef, options: {} }); assert.notEqual(topUp.body.jobId, poor.body.jobId);
  assert.equal((await settled(topUp.body.jobId)).state, 'unknown', 'the slow fake keeps it pending');
  const slowRef = image(new Uint8Array([...PNG, 1]));
  const slow = await start({ sourceRef: slowRef, options: {} }), pending = await settled(slow.body.jobId);
  assert.deepEqual([pending.state, pending.errorCode, pending.reconcilable], ['unknown', 'generation_pending', true]);
  fake.options.pollsBeforeDone = 0;
  const retry = await start({ sourceRef: slowRef, options: {} }); assert.equal(retry.body.jobId, slow.body.jobId);
  const recovered = await settled(slow.body.jobId);
  for (let i = 0; i < 100 && recovered.state !== 'succeeded'; i++) { await new Promise(r => setTimeout(r, 20)); Object.assign(recovered, await settled(slow.body.jobId)); }
  assert.equal(recovered.state, 'succeeded'); assert.equal(fake.paidSubmissions(), 3, 'one paid POST per job: refused, retried, slow');
});
