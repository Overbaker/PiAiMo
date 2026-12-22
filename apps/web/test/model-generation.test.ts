// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Artifact, CanvasModelGenerationJob, CanvasPlacement, CanvasTaskArea, DesignResource } from '@aimo/contracts/web';
import { ApiFailure } from '../src/api.js';
import type { DesignCanvasController } from '../src/design-canvas/controller.js';
import type { CanvasModelGenerationAdvice, CanvasModelGenerationDecision } from '@aimo/contracts/web';
import { FACE_TIERS, GENERATION_JUDGING_TEXT, GenerationCard, GenerationOptionsPopover, MODEL_GENERATION_LABEL, MODEL_REGENERATE_LABEL, ModelGenerationChip, ModelGenerationStore, decisionText, generatableSource, generationPlaceholders, generationPopoverControls, generationPopoverView, generationResultDetails, generationStatus, modelGenerationMenuItems, modelGenerationResultMenuItems, modelGenerationStore, optionsSummary, tierAfterAdvice, tierLabel, type GenerationOptionsRequest } from '../src/design-canvas/model-generation.js';
import { sharedModelDownload, untilAborted } from '../src/design-canvas/card-model-preview.js';

const artifact = (over: Partial<Artifact> = {}): Artifact => ({ artifactId: 'img', version: 2, projectId: 'p', name: 'facade.png', origin: 'uploaded', uploadedBy: 'u', mediaType: 'image/png', kind: 'image', size: 10, contentHash: 'sha256:' + 'a'.repeat(64), availability: 'available', previewRefs: [], parentRefs: [], createdAt: '2026-09-28T00:00:00.000Z', ...over });
const job = (over: Partial<CanvasModelGenerationJob> = {}): CanvasModelGenerationJob => ({ jobId: 'job-1', provider: 'tripo', state: 'running', sourceRef: { artifactId: 'img', version: 2 }, options: {}, reconcilable: false, origin: { areaId: 'area-1', placementId: 'card-1' }, createdAt: '2026-09-28T00:00:00.000Z', ...over });
const placement: CanvasPlacement = { placementId: 'card-1', resourceRef: { kind: 'artifact', resourceId: 'img', version: 2, pageId: 'page-1' }, position: { x: 100, y: 50 }, width: 340, height: 250, collapsed: false, locked: false };
const area = { areaId: 'area-1', placements: [placement] } as unknown as CanvasTaskArea;
const resultCard: CanvasPlacement = { placementId: 'generation-job-1', resourceRef: { kind: 'artifact', resourceId: 'glb', version: 1, pageId: 'page-1' }, position: { x: 480, y: 50 }, width: 340, height: 250, collapsed: false, locked: false };

test('status chip text covers progress, credits and each provider failure reason', () => {
  assert.deepEqual(generationStatus(job({ state: 'queued' })), { tone: 'working', text: '三维生成：排队中' });
  assert.deepEqual(generationStatus(job({ state: 'succeeded', creditsConsumed: 20 })), { tone: 'done', text: '三维生成：完成 · 20 credits' });
  for (const [code, text] of [['tripo_auth_failed', '凭据无效'], ['tripo_insufficient_credits', '余额不足'], ['tripo_rate_limited', '过于频繁'], ['tripo_content_refused', '审核'], ['generation_pending', '超时']] as const)
    assert.match(generationStatus(job({ state: code === 'generation_pending' ? 'unknown' : 'failed', errorCode: code }))!.text, new RegExp(text));
  assert.equal(generationStatus(undefined), undefined);
  assert.deepEqual(generationStatus(undefined, { preparing: true }), { tone: 'working', text: '三维生成：准备图片…' });
});

test('the menu entry exists only when available and only for image, sketch and PDF-page cards; it opens the confirm step, never pays by itself', () => {
  const store = { available: true, jobFor: () => undefined }, none = () => {};
  assert.equal(modelGenerationMenuItems(store, area, placement, artifact(), undefined, none)[0]?.label, `${MODEL_GENERATION_LABEL}…`);
  assert.deepEqual(modelGenerationMenuItems({ ...store, available: false }, area, placement, artifact(), undefined, none), [], 'hidden when the service reports unavailable');
  assert.deepEqual(modelGenerationMenuItems(store, area, placement, artifact({ kind: 'model', mediaType: 'model/gltf-binary' }), undefined, none), []);
  assert.deepEqual(modelGenerationMenuItems(store, area, placement, artifact({ availability: 'missing' }), undefined, none), []);
  assert.equal(generatableSource(artifact({ kind: 'drawing2d' })), true); assert.equal(generatableSource(artifact({ kind: 'pdf', mediaType: 'application/pdf' })), true);
  const running = modelGenerationMenuItems({ ...store, jobFor: () => job() }, area, placement, artifact(), undefined, none)[0]!;
  assert.equal(running.disabled, true); assert.match(running.label, /进行中/);
  let opened: GenerationOptionsRequest | undefined;
  modelGenerationMenuItems(store, area, placement, artifact({ kind: 'pdf', mediaType: 'application/pdf' }), 3, request => { opened = request; })[0]!.action();
  assert.equal(opened?.mode, 'new'); assert.equal(opened?.mode === 'new' && opened.page, 3, 'a PDF card sends its shown page');
  // 换种子重新生成 sits on the placed result card of a finished job only.
  const glb = artifact({ artifactId: 'glb', version: 1, name: 'facade · 三维模型.glb', kind: 'model', mediaType: 'model/gltf-binary' });
  const finished = job({ state: 'succeeded', resultRef: { artifactId: 'glb', version: 1 }, creditsConsumed: 20 });
  const reseed = modelGenerationResultMenuItems({ available: true, jobForResult: ref => ref.artifactId === 'glb' ? finished : undefined }, glb, request => { opened = request; });
  assert.equal(reseed[0]?.label, `${MODEL_REGENERATE_LABEL}…`); reseed[0]!.action(); assert.equal(opened?.mode, 'reseed');
  assert.deepEqual(modelGenerationResultMenuItems({ available: true, jobForResult: () => job({ state: 'running' }) }, glb, none), []);
  assert.deepEqual(modelGenerationResultMenuItems({ available: true, jobForResult: () => undefined }, glb, none), []);
});

const decision = (over: Partial<CanvasModelGenerationDecision> = {}): CanvasModelGenerationDecision => ({ gate: 'generation_options', subject: 'component', faceTier: 150000, sizeHint: { width: 12, depth: 8.25, height: 6, confidence: 0.7 }, fallback: false, reason: 'A facade element.', model: 'test/fast', confidence: 0.9, at: '2026-09-28T00:00:00.000Z', ...over });

test('option labels, cost and the gate text: tiers, real-world scale and credits read as one line; fallbacks say why', () => {
  assert.deepEqual(FACE_TIERS.map(tier => tier.label), ['体量 4 万面', '组件 15 万面', '精细 30 万面']);
  assert.equal(tierLabel(300000), '精细 30 万面'); assert.equal(tierLabel(2000), '2,000 面');
  assert.equal(optionsSummary({ faceLimit: 150000, autoSize: true, texture: false }, 20), '组件 · 15 万面 · 真实尺度 · 20 credits');
  assert.equal(optionsSummary({ faceLimit: 40000, autoSize: true, texture: false, seed: 7 }, 20), '体量 · 4 万面 · 真实尺度 · 新种子 · 20 credits');
  assert.equal(optionsSummary({ faceLimit: 50000 }, undefined), '自定义 · 5 万面 · 真实尺度', 'a pre-2026-09-28 job: no gate, no tier, no price');
  assert.equal(optionsSummary({ faceLimit: 50000, autoSize: false }, 20, decision()), '组件 · 5 万面 · 归一化尺度 · 20 credits');
  assert.match(decisionText(decision()), /^模型判断：组件 · 组件 15 万面，置信 90% · A facade element\.$/);
  assert.equal(decisionText(decision({ fallback: true, reason: 'fallback:timeout', subject: 'other', confidence: undefined, sizeHint: undefined })), '未能自动判断（timeout），按默认 组件 15 万面');
  assert.equal(decisionText(undefined), '判断中…');
  // The chip: the price before the provider reports, the charged credits after.
  assert.deepEqual(generationStatus(job({ state: 'running', estimatedCredits: 20 })), { tone: 'working', text: '三维生成：生成中 · 20 credits' });
  assert.deepEqual(generationStatus(job({ state: 'succeeded', estimatedCredits: 20, creditsConsumed: 20 })), { tone: 'done', text: '三维生成：完成 · 20 credits' });
  // The result card: imported dimensions (an estimate under auto size) next to the gate's size hint.
  const done = job({ state: 'succeeded', options: { faceLimit: 150000, autoSize: true, texture: false }, decision: decision(), estimatedCredits: 20, creditsConsumed: 20, dimensions: { width: 2, depth: 3, height: 1, unit: 'm', estimated: true } });
  assert.deepEqual(generationResultDetails(done), ['尺寸约 2 × 3 × 1 m（真实尺度为估计，请核对）', '模型判断约 12 × 8.25 × 6 m（置信 70%）', '生成参数：组件 · 15 万面 · 真实尺度 · 20 credits']);
  assert.deepEqual(generationResultDetails(undefined), []);
  // The placeholder shows what the paid call sends.
  const placeholder = generationPlaceholders([job({ state: 'running', options: { faceLimit: 300000, autoSize: true, texture: false }, estimatedCredits: 20 })], area)[0]!;
  const html = renderToStaticMarkup(h(ReactFlowProvider, {}, h(GenerationCard, { data: { placeholder, retry: () => {}, remove: () => {} } } as never)));
  assert.match(html, /generation-params[^>]*>精细 · 30 万面 · 真实尺度 · 20 credits</);
});

test('the confirm popover shows the gate choice, lets the person override the tier and only 「生成」 submits; a reseed is a new paid job with its cost', async () => {
  const advice: CanvasModelGenerationAdvice = { decision: decision(), options: { faceLimit: 150000, autoSize: true, texture: false }, estimatedCredits: 20, faceTiers: [40000, 150000, 300000] };
  const started: unknown[][] = [], regenerated: unknown[] = [];
  const store = { advise: async () => advice, start: async (...args: unknown[]) => { started.push(args); }, regenerate: async (value: unknown) => { regenerated.push(value); } };
  const request: GenerationOptionsRequest = { mode: 'new', area, placement, artifact: artifact(), page: undefined };
  // Opening the popover (a portal; rendered here only as its anchor) pays nothing; before advice the view is the waiting state.
  renderToStaticMarkup(h(GenerationOptionsPopover, { x: 10, y: 20, request, store, close: () => {}, report: () => {} }));
  assert.equal(started.length, 0, 'opening the popover pays nothing');
  const waiting = generationPopoverView(request, undefined, undefined);
  assert.deepEqual([waiting.title, waiting.decisionLine, waiting.chosen, waiting.summary], ['生成三维模型（Tripo）：facade.png', '判断中…', 150000, '将发送：组件 · 15 万面 · 真实尺度']);
  // With the advice: the gate's choice is pre-filled and explained; overriding the tier changes what is sent and says so.
  const advised = generationPopoverView(request, advice, undefined);
  assert.deepEqual([advised.chosen, advised.overridden, advised.summary, advised.sizeHint, advised.note], [150000, false, '将发送：组件 · 15 万面 · 真实尺度 · 20 credits', '估计尺寸约 12 × 8.25 × 6 m（置信 70%，真实尺度为估计）', '真实尺度、无贴图、模型 v3.1 为固定参数；提交后无法取消。']);
  assert.match(advised.decisionLine, /^模型判断：组件 · 组件 15 万面，置信 90%/);
  const overridden = generationPopoverView(request, advice, 300000);
  assert.deepEqual([overridden.chosen, overridden.overridden, overridden.options, overridden.summary, overridden.confirmLabel], [300000, true, { faceLimit: 300000, autoSize: true, texture: false }, '将发送：精细 · 30 万面 · 真实尺度 · 20 credits（已改自模型判断）', '生成']);
  assert.equal(generationPopoverView(request, { ...advice, existingJobId: 'job-1' }, undefined).note, '该卡片已有相同参数的生成任务时将直接复用，不再付费。');
  const fallback = generationPopoverView(request, { ...advice, decision: decision({ fallback: true, reason: 'fallback:timeout', subject: 'other', confidence: undefined, sizeHint: undefined }) }, undefined);
  assert.deepEqual([fallback.decisionLine, fallback.chosen, fallback.overridden, fallback.sizeHint], ['未能自动判断（timeout），按默认 组件 15 万面', 150000, false, undefined]);
  // A reseed: the previous parameters, a fresh seed in the option set and the price on the confirm button.
  const reseedRequest: GenerationOptionsRequest = { mode: 'reseed', title: 'facade · 三维模型.glb', job: job({ state: 'succeeded', options: { faceLimit: 150000, autoSize: true, texture: false }, decision: decision(), estimatedCredits: 20, creditsConsumed: 20, resultRef: { artifactId: 'glb', version: 1 } }) };
  const reseed = generationPopoverView(reseedRequest, { ...advice, options: reseedRequest.job.options }, undefined);
  assert.deepEqual([reseed.title, reseed.decisionLine, reseed.note, reseed.summary, reseed.confirmLabel], ['换种子重新生成：facade · 三维模型.glb', '上次参数：组件 · 15 万面 · 真实尺度 · 20 credits', '将用新的随机种子创建新的付费任务（20 credits），原结果保留。', '将发送：组件 · 15 万面 · 真实尺度 · 新种子 · 20 credits', '生成（20 credits）']);
  assert.ok(Number.isInteger(reseed.options.seed) && reseed.options.seed! >= 0);
  assert.equal(regenerated.length, 0);
});

test('while the gate judges (up to 8 s) the popover says 「判断中…」, the tiers stay usable, 「生成」 opens once a tier is picked, and a late answer never replaces the pick', () => {
  const advice: CanvasModelGenerationAdvice = { decision: decision(), options: { faceLimit: 150000, autoSize: true, texture: false }, estimatedCredits: 20, faceTiers: [40000, 150000, 300000] };
  assert.equal(GENERATION_JUDGING_TEXT, '判断中…');
  assert.deepEqual(generationPopoverControls(undefined, undefined, '', false), { judging: true, tiersDisabled: false, confirmDisabled: true }, 'waiting: tiers usable, nothing chosen yet');
  assert.deepEqual(generationPopoverControls(undefined, 300000, '', false), { judging: true, tiersDisabled: false, confirmDisabled: false }, 'a picked tier can be sent without waiting for the gate');
  assert.deepEqual(generationPopoverControls(advice, undefined, '', false), { judging: false, tiersDisabled: false, confirmDisabled: false });
  assert.deepEqual(generationPopoverControls(undefined, undefined, '无法判断生成参数', false), { judging: false, tiersDisabled: false, confirmDisabled: false }, 'an advice error falls back to the default tier');
  assert.deepEqual(generationPopoverControls(advice, 300000, '', true), { judging: false, tiersDisabled: true, confirmDisabled: true }, 'submitting locks everything');
  assert.equal(tierAfterAdvice(undefined, advice), 150000, 'no pick: the gate choice is pre-filled');
  assert.equal(tierAfterAdvice(40000, { ...advice, decision: decision({ subject: 'fine_detail', faceTier: 300000 }), options: { ...advice.options, faceLimit: 300000 } }), 40000, 'a late answer after the person chose is ignored');
  const request: GenerationOptionsRequest = { mode: 'new', area, placement, artifact: artifact(), page: undefined };
  const picked = generationPopoverView(request, undefined, 40000);
  assert.deepEqual([picked.decisionLine, picked.chosen, picked.options.faceLimit, picked.overridden], ['判断中…', 40000, 40000, false]);
});

test('placeholders come from the service job list and sit exactly where the service places the result', () => {
  const [running] = generationPlaceholders([job({ state: 'queued' })], area);
  assert.deepEqual([running!.id, running!.phase, running!.anchorId, running!.position, running!.width], ['generation-job-1', 'queued', 'card-1', { x: 100 + 340 + 40, y: 50 }, 340]);
  assert.equal(generationPlaceholders([job({ state: 'running' })], area)[0]!.phase, 'running');
  // Finished: placing until the service records it, gone once the card is on the canvas (the placeholder is replaced in place).
  assert.equal(generationPlaceholders([job({ state: 'succeeded', resultRef: { artifactId: 'glb', version: 1 } })], area)[0]!.phase, 'placing');
  const placedJob = job({ state: 'succeeded', resultRef: { artifactId: 'glb', version: 1 }, placement: { state: 'placed', areaId: 'area-1', placementId: 'generation-job-1', at: '2026-09-28T00:01:00.000Z' } });
  assert.equal(generationPlaceholders([placedJob], area, [], [], new Set(['job-1']))[0]!.phase, 'placing', 'kept while the canvas refreshes');
  assert.deepEqual(generationPlaceholders([placedJob], area), [], 'a placed card the person later removed does not come back as a placeholder');
  assert.deepEqual(generationPlaceholders([placedJob], { ...area, placements: [placement, resultCard] } as CanvasTaskArea, [], [], new Set(['job-1'])), []);
  // The result shown through its project resource also counts.
  const resources = [{ resourceId: 'artifact:glb:v1', artifactRef: { artifactId: 'glb', version: 1 } }] as DesignResource[];
  assert.deepEqual(generationPlaceholders([placedJob], { ...area, placements: [placement, { ...resultCard, resourceRef: { kind: 'resource', resourceId: 'artifact:glb:v1' } }] } as CanvasTaskArea, resources, [], new Set(['job-1'])), []);
  // Failures stay beside the card with the reason; a failed placement says the model exists.
  const failed = generationPlaceholders([job({ state: 'failed', errorCode: 'tripo_insufficient_credits' })], area)[0]!;
  assert.deepEqual([failed.phase, failed.text], ['failed', 'Tripo 余额不足']);
  const unplaced = generationPlaceholders([job({ state: 'succeeded', resultRef: { artifactId: 'glb', version: 1 }, placement: { state: 'failed', errorCode: 'model_generation_area_missing', at: '2026-09-28T00:01:00.000Z' } })], area)[0]!;
  assert.equal(unplaced.phase, 'unplaced'); assert.match(unplaced.text, /模型已生成.*源卡片已不在画布上/);
  // Removed, other areas and older attempts are not shown; a job without origin anchors on the source card itself.
  assert.deepEqual(generationPlaceholders([job({ state: 'failed', dismissed: true })], area), []);
  assert.deepEqual(generationPlaceholders([job({ origin: { areaId: 'other', placementId: 'card-1' } })], area), []);
  assert.deepEqual(generationPlaceholders([job({ jobId: 'job-2', state: 'running' }), job({ state: 'failed' })], area).map(value => value.id), ['generation-job-2']);
  const { origin: _origin, ...legacy } = job();
  assert.equal(generationPlaceholders([legacy], area)[0]!.anchorId, 'card-1');
  // A request still being prepared locally (PDF page render, POST in flight) shows at once and hides the older attempt.
  const local = generationPlaceholders([job({ state: 'failed' })], area, [], [{ key: 'img@2#', areaId: 'area-1', placementId: 'card-1', sourceRef: { artifactId: 'img', version: 2 }, preparing: true, startedAt: '2026-09-28T00:00:00.000Z' }]);
  assert.deepEqual(local.map(value => value.phase), ['preparing']);
});

function fakeController(reply: (operation: string, options: any) => unknown) {
  const calls: { operation: string; options: any }[] = [];
  let refreshes = 0;
  const state = { projectId: 'p', areas: [structuredClone(area)], artifacts: [artifact()], resources: [] as DesignResource[] };
  const controller = {
    state, api: { session: { principal: { principalId: 'u' } }, request: async (operation: string, options: any) => { calls.push({ operation, options }); return reply(operation, options); } },
    acceptArtifact: (value: Artifact) => { state.artifacts.push(value); },
    refreshCanvas: async () => { refreshes++; },
  } as unknown as DesignCanvasController;
  return { controller, calls, refreshes: () => refreshes };
}

test('start sends the source card placement; the canvas refreshes once when the service has placed the result', async () => {
  let current = job({ state: 'queued' });
  const fake = fakeController(operation => operation === 'listCanvasModelGenerations' ? { available: true, jobs: [current] } : operation === 'startCanvasModelGeneration' ? current : undefined);
  const store = new ModelGenerationStore(fake.controller, 60_000);
  await store.load(); assert.equal(store.available, true);
  await store.start(area, placement, artifact(), undefined);
  const post = fake.calls.find(c => c.operation === 'startCanvasModelGeneration')!;
  assert.deepEqual(post.options.body, { sourceRef: { artifactId: 'img', version: 2 }, options: {}, origin: { areaId: 'area-1', placementId: 'card-1' } }, 'raster cards are sent as-is, with the card they came from');
  assert.equal(store.placeholders(area)[0]!.phase, 'queued');
  current = job({ state: 'succeeded', creditsConsumed: 20, resultRef: { artifactId: 'glb', version: 1 } });
  await store.load(); assert.equal(fake.refreshes(), 0, 'not placed yet: nothing to show');
  current = job({ state: 'succeeded', creditsConsumed: 20, resultRef: { artifactId: 'glb', version: 1 }, placement: { state: 'placed', areaId: 'area-1', placementId: 'generation-job-1', relationId: 'model-generation-job-1', at: '2026-09-28T00:01:00.000Z' } });
  await store.load(); assert.equal(fake.refreshes(), 1, 'the placed card is fetched without a reload');
  await store.load(); assert.equal(fake.refreshes(), 1, 'once, not on every poll');
  assert.equal(fake.calls.filter(c => c.operation === 'updateCanvasTaskArea' || c.operation === 'updateDesignGraphRelation').length, 0, 'the browser never places or links the result itself');
  store.dispose();
});

test('opening the canvas does not refresh for history; a failed read keeps polling and availability', async () => {
  let fail = false;
  const placedJob = job({ state: 'succeeded', resultRef: { artifactId: 'glb', version: 1 }, placement: { state: 'placed', areaId: 'area-1', placementId: 'generation-job-1', at: '2026-09-28T00:01:00.000Z' } });
  const fake = fakeController(operation => { if (fail) throw new Error('offline'); return operation === 'listCanvasModelGenerations' ? { available: true, jobs: [placedJob] } : undefined; });
  const store = new ModelGenerationStore(fake.controller, 60_000);
  await store.load(); assert.equal(fake.refreshes(), 0);
  fail = true; await store.load(); assert.equal(store.available, true, 'a network blip does not hide the entry');
  store.dispose();
});

test('retry asks again for the same card; remove dismisses the job for every device', async () => {
  const failed = job({ state: 'failed', errorCode: 'tripo_rate_limited' });
  let current: CanvasModelGenerationJob = failed;
  const fake = fakeController((operation, options) => {
    if (operation === 'listCanvasModelGenerations') return { available: true, jobs: [current] };
    if (operation === 'startCanvasModelGeneration') return (current = job({ jobId: 'job-2', state: 'queued' }));
    if (operation === 'dismissCanvasModelGeneration') return { ...current, jobId: options.params.jobId, dismissed: true };
    return undefined;
  });
  const store = new ModelGenerationStore(fake.controller, 60_000); await store.load();
  const [placeholder] = store.placeholders(area);
  await store.retry(placeholder!);
  assert.deepEqual(fake.calls.at(-1)!.options.body.origin, { areaId: 'area-1', placementId: 'card-1' });
  assert.equal(store.placeholders(area)[0]!.id, 'generation-job-2');
  current = { ...current, state: 'failed' }; await store.load();
  await store.remove(store.placeholders(area)[0]!);
  assert.deepEqual(fake.calls.at(-1)!.options.params, { id: 'p', jobId: 'job-2' });
  assert.deepEqual(store.placeholders(area), []);
  store.dispose();
});

test('service refusals show on the card and as a local placeholder that can be removed', async () => {
  const fake = fakeController(operation => {
    if (operation === 'listCanvasModelGenerations') return { available: true, jobs: [] };
    throw new ApiFailure(503, { code: 'hybrid_generation_unavailable', category: 'capability', message: 'off', retryPolicy: 'never' });
  });
  const store = modelGenerationStore(fake.controller); await store.load();
  await store.start(area, placement, artifact(), undefined);
  assert.deepEqual(store.statusFor({ artifactId: 'img', version: 2 }, undefined), { tone: 'failed', text: '三维生成：三维生成当前不可用' });
  const [refused] = store.placeholders(area);
  assert.deepEqual([refused!.phase, refused!.text], ['failed', '三维生成当前不可用']);
  const html = renderToStaticMarkup(h(ModelGenerationChip, { controller: fake.controller, sourceRef: { artifactId: 'img', version: 2 }, page: undefined }));
  assert.match(html, /card-generation-status is-failed/); assert.match(html, /role="alert"/);
  await store.remove(refused!); assert.deepEqual(store.placeholders(area), []);
  store.dispose();
});

test('a model preview download survives the viewer that started it and is shared by the next one', async () => {
  let fetches = 0, finish!: (value: ArrayBuffer) => void;
  const fetchBytes = () => { fetches++; return new Promise<ArrayBuffer>(resolve => { finish = resolve; }); };
  const first = new AbortController();
  const waiting = untilAborted(sharedModelDownload('model@1', fetchBytes), first.signal);
  first.abort(new Error('left the viewport'));
  await assert.rejects(waiting, /left the viewport/);
  const second = untilAborted(sharedModelDownload('model@1', fetchBytes), new AbortController().signal);
  finish(new Uint8Array([1, 2, 3]).buffer);
  assert.equal((await second).byteLength, 3); assert.equal(fetches, 1, 'one download, not restarted');
  // Over the budget, older finished downloads are dropped.
  await sharedModelDownload('big@1', async () => new ArrayBuffer(10), 12);
  await sharedModelDownload('bigger@1', async () => new ArrayBuffer(10), 12);
  let again = 0; await sharedModelDownload('big@1', async () => { again++; return new ArrayBuffer(10); }, 12);
  assert.equal(again, 1);
});
