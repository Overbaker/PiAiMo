// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { resolve } from 'node:path';
import type { CanvasModelGenerationAdvice, CanvasModelGenerationJob, CanvasModelGenerationList, CanvasTaskArea } from '@aimo/contracts';
import type { WorkerModelPolicy } from '@aimo/agent-orchestrator';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { CANVAS_FACE_LIMIT, CANVAS_GENERATION_CREDITS, createManagedBytes } from '../src/hybrid-modeling/bridge.js';
import { DEFAULT_GENERATION_GATE_SETTINGS, FACE_TIERS, FALLBACK_FACE_TIER, GATE_REASONING, consultGenerationGate, createPiGenerationGatePort, generationGateSettingsFromEnv, gateInputDigest, generationGatePrompt, parseGenerationAnswer, resolveGateModel, type GenerationGateInput, type GenerationGatePort } from '../src/decisions/generation-options.js';
import { FAKE_TRIPO_KEY, FakeTripo, sampleGlb } from '../../../packages/hybrid-modeling/test/support/fake-tripo.js';
import { account, actor, eventually, ManagedPiFactory } from './support/round2.js';

/** Canvas 11.8 / hybrid 2.6 (2026-09-28): the generation_options gate judges the card before the paid call. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const input = (over: Partial<GenerationGateInput['context']> = {}): GenerationGateInput => ({ image: { data: Buffer.from(PNG).toString('base64'), mimeType: 'image/png' }, context: { cardTitle: 'facade.png', mediaType: 'image/png', linkPurposes: [], ...over } });
const answer = (value: unknown): GenerationGatePort => async () => ({ text: typeof value === 'string' ? value : JSON.stringify(value), model: 'test/fast' });
const good = { subject: 'component', faceTier: 150000, sizeHint: { width: 12, depth: 8.25, height: 6, confidence: 0.7 }, confidence: 0.9, reason: 'A facade element with legible joints.' };

test('parsing: the first JSON object in the answer is read; a subject without a tier implies its tier; junk is unusable', () => {
  assert.deepEqual(parseGenerationAnswer(JSON.stringify(good)), { subject: 'component', faceTier: 150000, sizeHint: { width: 12, depth: 8.25, height: 6, confidence: 0.7 }, confidence: 0.9, reason: good.reason });
  assert.equal(parseGenerationAnswer('Sure! ```json\n{"subject":"massing","confidence":0.8,"reason":"whole block"}\n```')!.faceTier, 40000, 'tier derived from the subject');
  assert.equal(parseGenerationAnswer('{"subject":"fine_detail","faceTier":"300000","confidence":1}')!.faceTier, 300000, 'a numeric string tier is accepted');
  assert.equal(parseGenerationAnswer('{"subject":"other","faceTier":99999,"confidence":1}'), undefined, 'a tier outside the three is refused');
  assert.equal(parseGenerationAnswer('{"subject":"building","confidence":1}'), undefined);
  assert.equal(parseGenerationAnswer('no json here'), undefined);
  const noHint = parseGenerationAnswer('{"subject":"component","faceTier":150000,"sizeHint":{"width":-1,"depth":2,"height":3,"confidence":0.5},"confidence":0.7}')!;
  assert.equal(noHint.sizeHint, undefined, 'an impossible size hint is dropped, the decision kept');
  assert.equal(parseGenerationAnswer('{"subject":"component","faceTier":150000,"confidence":0.7,"reason":"' + 'x'.repeat(400) + '"}')!.reason.length, 200);
  assert.equal(parseGenerationAnswer('{"subject":"component","faceTier":150000,"confidence":"high"}')!.confidence, null);
});

test('prompt shape: JSON contract in the system text, bounded task context and the image question in the user turn', () => {
  const prompt = generationGatePrompt({ cardTitle: 'T'.repeat(500), mediaType: 'image/png', page: 3, areaTitle: 'Facade study', intent: 'I'.repeat(5000), linkPurposes: ['reference -> site plan'] });
  assert.match(prompt.system, /"subject":"massing"\|"component"\|"fine_detail"\|"other"/); assert.match(prompt.system, /40000\|150000\|300000/); assert.match(prompt.system, /sizeHint/);
  assert.match(prompt.user, /^Card: T{160} \(image\/png, page 3\)\n/); assert.match(prompt.user, /Task area: Facade study/); assert.match(prompt.user, /Current task intent: I{2000}\n/); assert.match(prompt.user, /reference -> site plan/);
  const digestA = gateInputDigest(input({ intent: 'a' })), digestB = gateInputDigest(input({ intent: 'b' }));
  assert.notEqual(digestA, digestB); assert.equal(gateInputDigest(input({ intent: 'a' })), digestA, 'same image and context, same digest');
});

test('consult: the model answer is applied; timeout, unavailable, invalid, low confidence and failure fall back to 150k with a reason and never throw', async () => {
  const applied = await consultGenerationGate(answer(good), input());
  assert.deepEqual([applied.gate, applied.subject, applied.faceTier, applied.fallback, applied.reason, applied.model, applied.confidence, applied.sizeHint], ['generation_options', 'component', 150000, false, good.reason, 'test/fast', 0.9, good.sizeHint]);
  assert.ok(applied.inputDigest.startsWith('sha256:') && applied.latencyMs >= 0 && Date.parse(applied.at) > 0);
  const none = await consultGenerationGate(undefined, input());
  assert.deepEqual([none.subject, none.faceTier, none.fallback, none.reason], ['other', FALLBACK_FACE_TIER, true, 'fallback:gate_unavailable']);
  let lateSeen = false;
  const slow: GenerationGatePort = (_input, signal) => new Promise(resolve => { setTimeout(() => { lateSeen = !signal.aborted; resolve({ text: JSON.stringify(good) }); }, 60); });
  const timedOut = await consultGenerationGate(slow, input(), { ...DEFAULT_GENERATION_GATE_SETTINGS, timeoutMs: 15 });
  assert.deepEqual([timedOut.faceTier, timedOut.fallback, timedOut.reason], [150000, true, 'fallback:timeout']);
  await new Promise(r => setTimeout(r, 80)); assert.equal(lateSeen, false, 'the late answer arrives on an aborted signal and is discarded');
  assert.equal((await consultGenerationGate(async () => ({ unavailable: 'model_no_vision' }), input())).reason, 'fallback:model_no_vision');
  assert.equal((await consultGenerationGate(answer('not json'), input())).reason, 'fallback:invalid_answer');
  const low = await consultGenerationGate(answer({ ...good, confidence: 0.2 }), input());
  assert.deepEqual([low.reason, low.confidence, low.faceTier], ['fallback:low_confidence', 0.2, 150000]);
  assert.equal((await consultGenerationGate(async () => { throw new Error('boom'); }, input())).reason, 'fallback:gate_failed');
  assert.equal(DEFAULT_GENERATION_GATE_SETTINGS.timeoutMs, 8_000, 'measured 3.5–3.9 s in production (2026-09-29); the old 1500 ms always fell back');
});

test('model resolution: the fast tier preset (the "luna" preset in production), else the service fast model; none configured means no port call', () => {
  const policy: WorkerModelPolicy = { revision: 'r', allowed: [{ provider: 'openai-codex', id: 'gpt-6-sol' }, { provider: 'openai-codex', id: 'gpt-6-luna' }], aliases: { 'code-sol': { provider: 'openai-codex', id: 'gpt-6-sol' }, 'routine-luna': { provider: 'openai-codex', id: 'gpt-6-luna' } },
    serviceFastModel: 'code-sol', presets: { code: { model: 'code-sol' }, luna: { model: 'routine-luna' } }, tiers: { fast: 'luna' } };
  assert.deepEqual(resolveGateModel(policy), { provider: 'openai-codex', id: 'gpt-6-luna' });
  assert.deepEqual(resolveGateModel({ ...policy, tiers: {} }), { provider: 'openai-codex', id: 'gpt-6-sol' }, 'without a fast tier the service fast model');
  assert.deepEqual(resolveGateModel({ ...policy, tiers: {}, fastModel: 'routine-luna' }), { provider: 'openai-codex', id: 'gpt-6-luna' });
  assert.equal(resolveGateModel({ revision: 'r', allowed: [] }), undefined);
  assert.equal(resolveGateModel({ ...policy, tiers: {}, serviceFastModel: 'missing' }), undefined, 'an unresolvable choice is no model, not a throw');
});

async function fixture(t: test.TestContext, port: GenerationGatePort | undefined, fakeOptions: ConstructorParameters<typeof FakeTripo>[0] = { pollsBeforeDone: 1 }) {
  const root = resolve(import.meta.dirname, '../../../tmp'); mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(root + '/generation-gate-'), fake = await new FakeTripo({ glb: sampleGlb(), ...fakeOptions }).start();
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [account], piFactory: new ManagedPiFactory(), ...(port ? { generationGate: port } : {}),
    hybridModeling: { maxConcurrent: 1, generationGateSettings: { ...DEFAULT_GENERATION_GATE_SETTINGS, timeoutMs: 400 }, tripo: { apiKey: () => FAKE_TRIPO_KEY, baseUrl: fake.baseUrl, sleep: async () => {}, config: { maxPolls: 3, pollIntervalMs: 1, maxPollIntervalMs: 1 } } } });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); await http.listen(0);
  t.after(async () => { await http.close(); await service.close(); await fake.close(); rmSync(directory, { recursive: true, force: true }); });
  const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`, project = service.createProject(actor, 'Gate'), board = service.createBoard(actor, project.projectId, 'Board');
  const session = service.auth.login('round2', 'round2-test-only');
  const headers = { Cookie: 'aimo_session=' + session.sessionId, Origin: 'http://127.0.0.1:3000', 'X-CSRF-Token': session.session.csrfToken, 'Content-Type': 'application/json' };
  const url = `${base}/api/v1/projects/${project.projectId}/model-generations`;
  const list = async () => (await (await fetch(url, { headers })).json()) as CanvasModelGenerationList;
  const post = async <T>(path: string, body: unknown) => { const r = await fetch(url + path, { method: 'POST', headers, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as T & { code?: string } }; };
  const advise = (body: unknown) => post<CanvasModelGenerationAdvice>('/advice', body);
  const start = (body: unknown) => post<CanvasModelGenerationJob>('', body);
  const image = (bytes = PNG, name = '立面照片.png') => createManagedBytes(service.artifacts, project.projectId, { principalId: 'round2' }, name, bytes, 'image', 'image/png', []);
  const area = (title: string, intent: string, sourceRef: { artifactId: string; version: number }) => {
    const areas = new CanvasTaskAreas(service), created = areas.create(actor, project.projectId, { boardId: board.boardId, expectedBoardRevision: service.board(actor, board.boardId).revision, title, clientRequestId: 'area-' + title.replace(/\W+/g, '-') });
    const { areaId: _a, projectId: _p, boardId: _b, revision, boardRevision, createdAt: _c, updatedAt: _u, ...fields } = created;
    return areas.update(actor, created.areaId, { ...fields, draft: { ...created.draft, intent }, placements: [{ placementId: 'source-card', resourceRef: { kind: 'artifact', resourceId: sourceRef.artifactId, version: sourceRef.version, pageId: 'page-1' }, position: { x: 100, y: 60 }, width: 340, height: 250, collapsed: false, locked: false }], expectedRevision: revision, expectedBoardRevision: boardRevision }) as CanvasTaskArea;
  };
  const settled = async (jobId: string) => { let job: CanvasModelGenerationJob | undefined;
    for (let i = 0; i < 200; i++) { job = (await list()).jobs.find(j => j.jobId === jobId); if (job && !['queued', 'running'].includes(job.state)) return job; await new Promise(r => setTimeout(r, 20)); }
    return job!; };
  return { fake, service, list, advise, start, image, area, settled, projectId: project.projectId };
}

test('advice: the gate sees the image and the task context once per input digest; the job carries the decision, the normalized options and the imported dimensions', async t => {
  const seen: GenerationGateInput[] = [];
  const port: GenerationGatePort = async request => { seen.push(request); return { text: JSON.stringify(good), model: 'test/fast' }; };
  const f = await fixture(t, port), sourceRef = f.image(), area = f.area('Facade study', 'Rebuild the entrance canopy as a component', sourceRef);
  const origin = { areaId: area.areaId, placementId: 'source-card' };
  const first = await f.advise({ sourceRef, origin }); assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.options, { faceLimit: 150000, autoSize: true, texture: false });
  assert.deepEqual([first.body.decision.subject, first.body.decision.faceTier, first.body.decision.fallback, first.body.decision.model, first.body.decision.sizeHint, first.body.estimatedCredits, first.body.faceTiers, first.body.existingJobId],
    ['component', 150000, false, 'test/fast', good.sizeHint, CANVAS_GENERATION_CREDITS, [40000, 150000, 300000], undefined]);
  assert.equal(seen.length, 1); assert.equal(seen[0]!.image.data, Buffer.from(PNG).toString('base64'));
  assert.deepEqual(seen[0]!.context, { cardTitle: '立面照片.png', mediaType: 'image/png', areaTitle: 'Facade study', intent: 'Rebuild the entrance canopy as a component', linkPurposes: [] });
  const again = await f.advise({ sourceRef, origin }); assert.deepEqual(again.body.decision, first.body.decision); assert.equal(seen.length, 1, 'same card, page and context: the stored decision, no second model call');
  // Starting with the advised options attaches the decision without asking again; the request's empty options mean the same normalized set.
  const started = await f.start({ sourceRef, options: first.body.options, origin }); assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.deepEqual(started.body.decision, first.body.decision); assert.deepEqual(started.body.options, { faceLimit: 150000, autoSize: true, texture: false }); assert.equal(started.body.estimatedCredits, 20);
  const rejoined = await f.start({ sourceRef, options: {}, origin }); assert.equal(rejoined.body.jobId, started.body.jobId, 'defaults normalize to the same option set and reuse the job');
  assert.equal(seen.length, 1);
  const done = await f.settled(started.body.jobId); assert.equal(done.state, 'succeeded', JSON.stringify(done));
  assert.deepEqual(done.dimensions, { width: 2, depth: 3, height: 1, unit: 'm', estimated: true }, 'the fixture box, Z-up, in metres');
  const submitted = JSON.parse(f.fake.requests.find(r => r.path.endsWith('/image-to-model'))!.body.toString());
  assert.deepEqual([submitted.face_limit, submitted.auto_size, submitted.texture, submitted.pbr, submitted.model], [150000, true, false, false, 'v3.1-20260211']);
  assert.equal((await f.advise({ sourceRef, origin })).body.existingJobId, started.body.jobId, 'advice names the job that already exists for the card');
  assert.equal(seen.length, 1, 'the link the placement saved (result -> source) is not task context: no new consultation after completion');
  // A changed task context is a new input digest: the gate is consulted again and the newer decision is stored.
  const moved = f.area('Massing', 'Whole block massing', sourceRef);
  await f.advise({ sourceRef, origin: { areaId: moved.areaId, placementId: 'source-card' } }); assert.equal(seen.length, 2); assert.equal(seen[1]!.context.intent, 'Whole block massing');
});

test('identity: the option set is part of the job identity — another tier or a new seed is another paid job, texture is refused, defaults never match the pre-2026-09-28 jobs', async t => {
  const f = await fixture(t, answer(good)), sourceRef = f.image();
  const base = await f.start({ sourceRef, options: {} }); assert.equal(base.status, 200, JSON.stringify(base.body));
  assert.deepEqual(base.body.options, { faceLimit: CANVAS_FACE_LIMIT, autoSize: true, texture: false }); assert.equal(CANVAS_FACE_LIMIT, 150000);
  const overridden = await f.start({ sourceRef, options: { faceLimit: 300000 } }); assert.notEqual(overridden.body.jobId, base.body.jobId, 'an overridden tier is a different job');
  assert.equal(overridden.body.options.faceLimit, 300000); assert.equal(overridden.body.decision?.faceTier, 150000, 'the gate choice stays on the job for comparison');
  const reseeded = await f.start({ sourceRef, options: { seed: 4242 } }); assert.notEqual(reseeded.body.jobId, base.body.jobId); assert.equal(reseeded.body.options.seed, 4242);
  const sameSeed = await f.start({ sourceRef, options: { faceLimit: 150000, autoSize: true, seed: 4242 } }); assert.equal(sameSeed.body.jobId, reseeded.body.jobId, 'the same seed and options rejoin');
  await f.settled(reseeded.body.jobId);
  const seeded = f.fake.requests.filter(r => r.path.endsWith('/image-to-model')).map(r => JSON.parse(r.body.toString()));
  assert.ok(seeded.some(body => body.model_seed === 4242), 'the seed reaches the provider'); assert.equal(f.fake.paidSubmissions(), 3, 'three option sets, three paid jobs');
  const textured = await f.start({ sourceRef, options: { texture: true } }); assert.equal(textured.status, 400); assert.equal(textured.body.code, 'model_generation_texture_unsupported');
  // A legacy record (identity v1, 50k faces, normalized scale) is never picked up by a default request.
  const legacyIdentity = 'sha256:' + 'l'.repeat(64);
  f.service.store.put('hybrid_canvas_generation', 'legacy-job', { jobId: 'legacy-job', projectId: f.projectId, principalId: 'round2', identity: legacyIdentity, attempt: 1, sourceRef, options: { faceLimit: 50000 }, createdAt: '2026-09-28T00:00:00.000Z' });
  assert.equal((await f.start({ sourceRef, options: {} })).body.jobId, base.body.jobId);
  assert.equal(FACE_TIERS.length, 3);
});

test('without a gate port every canvas job records the fallback decision and still pays exactly once; a slow gate does not block the person', async t => {
  const f = await fixture(t, undefined), sourceRef = f.image();
  const advice = await f.advise({ sourceRef }); assert.equal(advice.status, 200);
  assert.deepEqual([advice.body.decision.fallback, advice.body.decision.reason, advice.body.options.faceLimit], [true, 'fallback:gate_unavailable', 150000]);
  const job = await f.start({ sourceRef, options: advice.body.options }); assert.equal(job.body.decision?.fallback, true);
  assert.equal((await f.settled(job.body.jobId)).state, 'succeeded'); assert.equal(f.fake.paidSubmissions(), 1);
  const slow = await fixture(t, () => new Promise(() => {}));
  const started = Date.now(), stuck = await slow.advise({ sourceRef: slow.image() });
  assert.equal(stuck.body.decision.reason, 'fallback:timeout'); assert.ok(Date.now() - started < 2000, 'bounded by the gate timeout');
});

/** A real (tiny, valid) PNG so the Pi port's image normalization runs. */
function validPng(width = 8, height = 8): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buffer: Buffer) => { let c = 0xffffffff; for (const byte of buffer) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const length = Buffer.alloc(4); length.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([length, body, sum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 0;
  const rows = Buffer.concat(Array.from({ length: height }, (_, y) => Buffer.from([0, ...Array.from({ length: width }, (_, x) => (x + y) % 2 ? 40 : 220)])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

test('timeout and reasoning (2026-09-29): 8 s by default, `AIMO_GENERATION_GATE_TIMEOUT_MS` moves it; the Pi port asks for minimal reasoning with the image; a scripted model slower than 1.5 s still answers', async () => {
  assert.equal(generationGateSettingsFromEnv({}).timeoutMs, 8_000);
  assert.equal(generationGateSettingsFromEnv({ AIMO_GENERATION_GATE_TIMEOUT_MS: '6000' }).timeoutMs, 6_000);
  assert.equal(generationGateSettingsFromEnv({ AIMO_GENERATION_GATE_TIMEOUT_MS: '0' }).timeoutMs, 8_000, 'zero or junk keeps the default');
  assert.equal(generationGateSettingsFromEnv({ AIMO_GENERATION_GATE_TIMEOUT_MS: '100' }).timeoutMs, 500, 'bounded below');
  assert.equal(generationGateSettingsFromEnv({ AIMO_GENERATION_GATE_TIMEOUT_MS: '600000' }).timeoutMs, 60_000, 'bounded above: the popover waits for it');
  const calls: { context: any; options: any }[] = [];
  const model = { provider: 'openai-codex', id: 'gpt-6-luna', api: 'openai-codex-responses', input: ['text', 'image'], reasoning: true };
  const runtime = { getModel: () => model, hasConfiguredAuth: () => true,
    completeSimple: async (_m: unknown, context: unknown, options: any) => { calls.push({ context, options }); await new Promise(resolve => setTimeout(resolve, 1_600)); options.signal.throwIfAborted(); return { content: [{ type: 'text', text: JSON.stringify(good) }] }; } };
  const policy = { revision: 'r', allowed: [{ provider: 'openai-codex', id: 'gpt-6-luna' }], aliases: { 'routine-luna': { provider: 'openai-codex', id: 'gpt-6-luna' } }, presets: { routine: { model: 'routine-luna', thinkingLevel: 'max' } }, tiers: { fast: 'routine' } } as unknown as WorkerModelPolicy;
  const port = createPiGenerationGatePort({ runtime: async () => runtime as unknown as ModelRuntime, policy });
  const request: GenerationGateInput = { image: { data: validPng().toString('base64'), mimeType: 'image/png' }, context: { cardTitle: 'facade.png', mediaType: 'image/png', linkPurposes: [] } };
  const decision = await consultGenerationGate(port, request);
  assert.equal(decision.fallback, false, decision.reason); assert.equal(decision.model, 'openai-codex/gpt-6-luna'); assert.ok(decision.latencyMs >= 1_500, 'slower than the old bound, inside the new one');
  assert.equal(calls.length, 1); assert.equal(calls[0]!.options.reasoning, GATE_REASONING); assert.equal(calls[0]!.options.maxTokens, 400);
  assert.deepEqual(calls[0]!.context.messages[0].content.map((part: { type: string }) => part.type), ['text', 'image']);
});

test('a transient advice fallback (the gate was late) is consulted once more for the same card; the model\'s own answer is final', async t => {
  let calls = 0, hang = true;
  const port: GenerationGatePort = async (_input, signal) => { calls++; if (hang) { await new Promise(resolve => signal.addEventListener('abort', resolve)); return undefined; } return { text: JSON.stringify(good), model: 'test/fast' }; };
  const f = await fixture(t, port), sourceRef = f.image();
  const late = await f.advise({ sourceRef }); assert.equal(late.body.decision.reason, 'fallback:timeout'); assert.equal(calls, 1);
  hang = false;
  const retried = await f.advise({ sourceRef }); assert.equal(retried.body.decision.fallback, false); assert.equal(retried.body.decision.subject, 'component'); assert.equal(calls, 2);
  assert.deepEqual((await f.advise({ sourceRef })).body.decision, retried.body.decision); assert.equal(calls, 2, 'an answered decision is stored for good');
  // A spent retry budget stays a fallback: two timeouts for one input, then the stored fallback.
  hang = true; const other = f.image(validPng(4, 4) as unknown as Uint8Array, 'other.png');
  await f.advise({ sourceRef: other }); await f.advise({ sourceRef: other }); const spent = await f.advise({ sourceRef: other });
  assert.equal(spent.body.decision.reason, 'fallback:timeout'); assert.equal(calls, 4);
});

test('a person who already picked a tier is not held by a gate still thinking: the paid job starts with their tier and the late judgement is only recorded', async t => {
  let calls = 0;
  const port: GenerationGatePort = async () => { calls++; await new Promise(resolve => setTimeout(resolve, 250)); return { text: JSON.stringify({ ...good, subject: 'massing', faceTier: 40000 }), model: 'test/fast' }; };
  const f = await fixture(t, port), sourceRef = f.image();
  const started = Date.now(), job = await f.start({ sourceRef, options: { faceLimit: 300000 } });
  assert.equal(job.status, 200, JSON.stringify(job.body)); assert.ok(Date.now() - started < 200, 'no wait for the gate');
  assert.equal(job.body.options.faceLimit, 300000); assert.equal(job.body.decision, undefined, 'no judgement yet');
  await eventually(() => calls === 1, 'gate not asked');
  let recorded: CanvasModelGenerationJob | undefined;
  for (let i = 0; i < 100 && !recorded?.decision; i++) { recorded = (await f.list()).jobs.find(j => j.jobId === job.body.jobId); if (!recorded?.decision) await new Promise(r => setTimeout(r, 20)); }
  assert.equal(recorded?.decision?.subject, 'massing', 'the late judgement is recorded on the job'); assert.equal(recorded?.options.faceLimit, 300000, 'and never changes what was sent');
  const submitted = JSON.parse(f.fake.requests.find(r => r.path.endsWith('/image-to-model'))!.body.toString()); assert.equal(submitted.face_limit, 300000);
  assert.equal(calls, 1);
});
