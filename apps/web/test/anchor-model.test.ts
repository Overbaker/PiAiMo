// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Artifact, ArtifactRef, AuthSession, CanvasPlacement } from '@aimo/contracts/web';
import { ApiClient, routeUrl } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { ANCHOR_MEDIA_TYPE, ANCHOR_SCHEMA, anchorAssetRefs, anchorRefKey, anchorTension, collectAnchors, resolveAnchorPlacement, latestHumanAt, readAnchorWithRetry, isAnchorArtifact, latestByAnchorId, parseAnchor, readAnchorArtifact, tensionDetail, tensionLabel, type AnchorEntry, type AnchorV1 } from '../src/design-canvas/anchor-model.js';
import { anchorAssetPlacement, anchorDefinitionContent, anchorSourceName, prefillAnchorProjection, publishAnchorVersion } from '../src/design-canvas/anchor-selection-panel.js';

const ref: ArtifactRef = { artifactId: 'metric', version: 1 };
export const anchorFixture = (): AnchorV1 => ({
  schemaVersion: ANCHOR_SCHEMA, anchorId: 'facade-cost', title: '幕墙造价', kind: 'metric',
  target: { type: 'artifact.scalar', artifactRef: { ...ref }, jsonPointer: '/cost', valueType: 'number', unit: '(1)' },
  constraint: { operator: 'lte', value: 2.5, unit: '(1)', sourceRefs: [{ kind: 'artifact', artifactRef: { ...ref } }] },
  state: { status: 'observed', value: 2.62, unit: '(1)', observedAt: '2026-10-14T16:40:00Z', sourceRunId: 'run', sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: [{ kind: 'artifact', artifactRef: { ...ref } }], error: null },
  projection: null, assetRefs: [], shared: [], parentAnchorRef: null, authors: [{ kind: 'agent', runId: 'run', toolCallId: 'tool', at: '2026-10-14T16:40:00Z' }],
});
const artifact = (id: string, version = 1, size = 800): Artifact => ({ artifactId: id, version, name: `${id}.anchor.json`, mediaType: ANCHOR_MEDIA_TYPE, size, availability: 'available', createdAt: '2026-10-14T16:40:00Z' }) as Artifact;
const parsed = (a: unknown) => parseAnchor(JSON.stringify(a));

test('four tensions, null requirements and unit mismatches follow D4', () => {
  const a = anchorFixture(); assert.equal(anchorTension(a), 'has_tension'); assert.equal(tensionDetail(a), '超 0.12');
  a.state.value = 2.48; assert.equal(anchorTension(a), 'satisfied');
  a.state.unit = 'm'; assert.equal(anchorTension(a), 'unverified'); assert.equal(tensionDetail(a), '单位不一致');
  a.state.status = 'unverified'; assert.equal(anchorTension(a), 'unverified');
  a.state.status = 'failed'; a.state.error = { code: 'query_failed', message: '对象不存在' }; assert.equal(anchorTension(a), 'resolution_failed'); assert.equal(tensionDetail(a), '对象不存在');
  a.state.status = 'observed'; a.constraint = null; assert.equal(anchorTension(a), 'unverified');
  assert.deepEqual(['has_tension', 'satisfied', 'unverified', 'resolution_failed'].map(t => tensionLabel(t as any)), ['有张力', '满足', '未验证', '解析失败']);
});

test('all numeric operators and inclusive between endpoints (seeded property)', () => {
  let seed = 1407; const next = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 600; i++) {
    const value = Math.floor(next() * 40) - 20, threshold = Math.floor(next() * 40) - 20;
    for (const [operator, pass] of [['eq', value === threshold], ['ne', value !== threshold], ['lt', value < threshold], ['lte', value <= threshold], ['gt', value > threshold], ['gte', value >= threshold]] as const) {
      const a = anchorFixture(); a.state.value = value; a.constraint = { ...a.constraint!, operator, value: threshold }; assert.equal(anchorTension(a), pass ? 'satisfied' : 'has_tension', `${i} ${operator}`);
    }
    for (const value of [threshold - 1, threshold, threshold + 4, threshold + 5]) {
      const a = anchorFixture(); a.state.value = value; a.constraint = { ...a.constraint!, operator: 'between', value: [threshold, threshold + 4] };
      assert.equal(anchorTension(a), value >= threshold && value <= threshold + 4 ? 'satisfied' : 'has_tension');
    }
  }
  for (const value of [true, '幕墙']) {
    const a = anchorFixture(); a.state.value = value; a.constraint = { ...a.constraint!, operator: 'eq', value }; assert.equal(anchorTension(a), 'satisfied');
    a.constraint.operator = 'ne'; assert.equal(anchorTension(a), 'has_tension');
  }
  const a = anchorFixture(); a.state.value = '2.5'; a.constraint!.operator = 'eq'; assert.equal(anchorTension(a), 'unverified');
});

test('all four target shapes, nullable state and Unicode round-trip', () => {
  const base = anchorFixture();
  for (const [kind, target] of [
    ['metric', base.target], ['metric', { type: 'rhino.objectCount', query: { ids: ['object'], visible: false } }],
    ['selection', { type: 'rhino.objects', query: { names: [], selected: false, userStrings: { AiMo: '' } } }],
    ['region', { type: 'world.aabb', min: [0, 1, -1], max: [2, 3, 1], unit: 'm', match: 'intersects' }],
    ['view', { type: 'rhino.openViewport', viewportName: '透视 🏙️' }],
  ] as const) {
    const a = anchorDefinitionContent({ ...base, kind }, target, null); a.title = '幕墙 · façade 🏙️';
    assert.deepEqual(parsed(a), { anchor: a });
    assert.deepEqual(parseAnchor(JSON.stringify(Object.fromEntries(Object.entries(a).reverse()))), { anchor: a });
  }
});

test('unknown fields, wrong types and incompatible targets are rejected with Chinese errors', () => {
  const mutations = [
    (a: any) => a.notes = 'unexpected', (a: any) => a.target.notes = 'unexpected',
    (a: any) => a.state.notes = 'unexpected', (a: any) => a.constraint.notes = 'unexpected',
    (a: any) => a.constraint.sourceRefs[0].artifactRef.extra = true,
    (a: any) => a.authors[0].principalId = 'spoof', (a: any) => a.target.jsonPointer = '~bad',
    (a: any) => a.constraint.sourceRefs = [], (a: any) => a.kind = 'selection',
    (a: any) => a.state.confidence = 2, (a: any) => a.state.truncated = 'false',
    (a: any) => a.constraint.operator = 'between', (a: any) => a.projection = { artifactId: 'p', version: 0 },
    (a: any) => a.shared = [{ anchorId: 'future', count: 1 }], (a: any) => delete a.parentAnchorRef,
  ];
  for (const mutate of mutations) { const a = anchorFixture(); mutate(a); const result = parsed(a); assert.ok('error' in result); assert.match(result.error, /锚点|字段/); }
  assert.ok('error' in parseAnchor('{'));
  assert.ok('error' in parseAnchor(JSON.stringify(anchorFixture()).replace('2.62', '1e999')));
  const a = anchorFixture(); a.state.documentVersion = { generation: 1 }; assert.deepEqual(parsed(a), { anchor: a });
});

test('heads follow parent references, not observation or creation sorting alone; forks retain history', () => {
  const entry = (id: string, time: number, parent?: string): AnchorEntry => ({ ref: { artifactId: id, version: 1 }, createdAt: `2026-10-14T16:${time}:00Z`, anchor: { ...anchorFixture(), parentAnchorRef: parent ? { artifactId: parent, version: 1 } : null } });
  const root = entry('root', 50), left = entry('left', 41, 'root'), right = entry('right', 42, 'root');
  const entries = [root, left, right]; const group = latestByAnchorId(entries).get('facade-cost')!;
  assert.equal(group.head.ref.artifactId, 'right'); assert.equal(group.heads, 2); assert.equal(group.chain.length, 3);
  const confirmed = entry('confirmed', 43, 'left'); confirmed.anchor.authors.push({ kind: 'human', principalId: 'han', at: confirmed.createdAt });
  const next = latestByAnchorId([right, root, confirmed, left, left]).get('facade-cost')!;
  assert.equal(next.head.ref.artifactId, 'confirmed'); assert.equal(next.chain.length, 4);
  assert.deepEqual(entries, [root, left, right], 'aggregation does not mutate inputs');
  assert.equal(latestByAnchorId([root, left]).get('facade-cost')!.head.ref.artifactId, 'left');
});

test('asset references union all sources and projection, deduplicate exact versions', () => {
  const a = anchorFixture(), resource = { kind: 'resource' as const, resourceRef: { resourceId: 'doc', contentVersion: 'v1' } };
  a.assetRefs = [{ purpose: 'input', ref: { kind: 'artifact', artifactRef: ref } }, { purpose: 'context', ref: resource }];
  a.state.evidenceRefs.push(resource, { kind: 'artifact', artifactRef: { ...ref, version: 2 } }); a.projection = ref;
  const refs = anchorAssetRefs(a); assert.equal(refs.length, 3); assert.deepEqual(refs[0], { kind: 'artifact', artifactRef: ref });
  assert.equal(isAnchorArtifact(artifact('a')), true); assert.equal(isAnchorArtifact({ name: 'a.ANCHOR.JSON', mediaType: 'application/octet-stream' }), true);
  assert.equal(isAnchorArtifact({ name: 'a.json', mediaType: 'application/json' }), false);
});

test('immutable content caches concurrent reads per artifact version and enforces byte bounds', async t => {
  let calls = 0; const content = JSON.stringify(anchorFixture());
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response(content); });
  const a = artifact('cache-test'); const preview = async () => '/preview';
  const results = await Promise.all([readAnchorArtifact(a, preview), readAnchorArtifact(a, preview)]); assert.deepEqual(results[0], { anchor: anchorFixture() }); assert.equal(calls, 1);
  await readAnchorArtifact(artifact('cache-test', 2), preview); assert.equal(calls, 2);
  const tooLarge = await readAnchorArtifact(artifact('too-large', 1, 1024 * 1024 + 1), preview); assert.ok('error' in tooLarge); assert.equal(calls, 2);
  t.mock.method(globalThis, 'fetch', async () => new Response('x'.repeat(1024 * 1024 + 1)));
  assert.ok('error' in await readAnchorArtifact(artifact('stream-over-limit'), preview));
});

test('failed transport can retry instead of poisoning the immutable cache', async t => {
  let calls = 0; t.mock.method(globalThis, 'fetch', async () => { if (++calls === 1) throw new Error('离线'); return new Response(JSON.stringify(anchorFixture())); });
  const a = artifact('retry-test'); assert.ok('error' in await readAnchorArtifact(a, async () => '/preview'));
  assert.ok('anchor' in await readAnchorArtifact(a, async () => '/preview')); assert.equal(calls, 2);
});

test('human publication uses project POST, exact parent, JSON content and CSRF; definition edit resets observation', async t => {
  const api = new ApiClient(); api.session = { csrfToken: 'csrf', principal: { principalId: 'han' } } as AuthSession;
  const controller = new DesignCanvasController(api, 'project/a', 'board');
  let refreshed = 0; controller.refreshCanvas = async () => { refreshed++; };
  let captured: { url: string; options?: RequestInit } | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => { captured = { url, options }; return new Response(JSON.stringify({ artifactId: 'saved', version: 1 })); });
  const a = anchorFixture(); await publishAnchorVersion(controller, ref, a);
  assert.equal(captured!.url, '/api/v1/projects/project%2Fa/anchors'); assert.equal(captured!.options!.method, 'POST');
  assert.equal(new Headers(captured!.options!.headers).get('X-CSRF-Token'), 'csrf');
  const body = JSON.parse(captured!.options!.body as string); assert.deepEqual(body.parentAnchorRef, ref); assert.deepEqual(JSON.parse(body.content), { ...a, parentAnchorRef: ref }); assert.equal(refreshed, 1);
  assert.equal(routeUrl('publishAnchor', { id: 'p' }), '/api/v1/projects/p/anchors');
  const edited = anchorDefinitionContent(a, a.target, { ...a.constraint!, value: 2.4 }); assert.equal(edited.state.status, 'unverified'); assert.equal(edited.state.observedAt, null); assert.deepEqual(edited.state.evidenceRefs, []); assert.deepEqual(parsed(edited), { anchor: edited });
});

test('asset placement and source naming use exact artifact versions', () => {
  const controller = new DesignCanvasController(new ApiClient(), 'p', 'b');
  const p = { placementId: 'placed', resourceRef: { kind: 'artifact', resourceId: 'metric', version: 2 } } as any;
  controller.state = { ...controller.state, areas: [{ areaId: 'area', placements: [p] } as any], artifacts: [artifact('metric', 2)], activeAreaId: 'area' };
  assert.equal(anchorAssetPlacement(controller, { kind: 'artifact', artifactRef: ref }), undefined);
  assert.equal(anchorAssetPlacement(controller, { kind: 'artifact', artifactRef: { ...ref, version: 2 } })!.placement.placementId, 'placed');
  assert.equal(anchorSourceName({ kind: 'artifact', artifactRef: { ...ref, version: 2 } }, controller.state.artifacts), 'metric.anchor.json');
});

test('projection options prefill the draft and focus the dock without submitting a run', async t => {
  const api = new ApiClient(); api.session = { csrfToken: 'csrf', principal: { principalId: 'han' } } as AuthSession;
  const controller = new DesignCanvasController(api, 'p', 'b');
  controller.state = { ...controller.state, activeAreaId: 'area', areas: [{ areaId: 'area', draft: { intent: 'old', references: [] }, placements: [] } as any] };
  let intent = '', focused = false; controller.edit = async (_id, mutate) => { intent = mutate(controller.active!).draft.intent; };
  const originalFrame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame'), originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: (callback: () => void) => { callback(); return 1; } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => ({ focus: () => { focused = true; } }) } });
  t.after(() => { if (originalFrame) Object.defineProperty(globalThis, 'requestAnimationFrame', originalFrame); else Reflect.deleteProperty(globalThis, 'requestAnimationFrame'); if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument); else Reflect.deleteProperty(globalThis, 'document'); });
  await prefillAnchorProjection(controller, '幕墙造价', '平面'); assert.equal(intent, '把 幕墙造价 换成 平面 投影'); assert.equal(focused, true);
});


test('evidence bounds and observed null without a constraint agree with Cloud', () => {
  for (const count of [15, 16, 17]) {
    const a = anchorFixture(); a.state.evidenceRefs = Array.from({ length: count }, (_, index) => ({ kind: 'artifact', artifactRef: { artifactId: `e${index}`, version: 1 } }));
    assert.equal('anchor' in parsed(a), count <= 16);
  }
  for (const [kind, target] of [
    ['metric', anchorFixture().target], ['selection', { type: 'rhino.objects', query: { visible: true } }],
    ['region', { type: 'world.aabb', min: [0, 0, 0], max: [1, 1, 1], unit: 'm', match: 'contains' }],
    ['view', { type: 'rhino.openViewport', viewportName: 'Perspective' }],
  ] as const) {
    const a = { ...anchorFixture(), kind, target }; a.state.value = null; a.constraint = null;
    assert.deepEqual(parsed(a), { anchor: a }); assert.equal(anchorTension(a), 'unverified');
    a.constraint = anchorFixture().constraint; assert.ok('error' in parsed(a));
  }
});

test('head candidates exclude generated intermediate/missing classifications but always include human publication', () => {
  const a = anchorFixture(), human = { ...anchorFixture(), authors: [{ kind: 'human' as const, principalId: 'han', at: '2026-10-14T17:00:00Z' }] };
  const artifacts = ['delivered', 'intermediate', 'missing', 'evidence', 'human'].map(id => ({ ...artifact(id), origin: 'generated' as const, presentation: id === 'delivered' ? 'deliverable' as const : id === 'evidence' ? 'evidence' as const : id === 'intermediate' ? 'intermediate' as const : undefined }));
  const results = new Map(artifacts.map(artifact => [anchorRefKey(artifact), { anchor: artifact.artifactId === 'human' ? human : a }]));
  assert.deepEqual(collectAnchors(artifacts, results).entries.map(entry => entry.ref.artifactId), ['delivered', 'evidence', 'human']);
  const published = artifacts[0]!, draft = { ...artifacts[1]!, createdAt: '2026-10-14T18:00:00Z' };
  results.set(anchorRefKey(draft), { anchor: { ...a, parentAnchorRef: published } });
  assert.equal(collectAnchors([published, draft], results).latest.get(a.anchorId)!.head.ref.artifactId, 'delivered');
  draft.presentation = 'deliverable';
  assert.equal(collectAnchors([published, draft], results).latest.get(a.anchorId)!.head.ref.artifactId, 'intermediate');
});

test('human confirmation converges forks even with a later agent side branch, retaining descendants and history', () => {
  const entry = (id: string, at: string, parent: string | null = null, humanAt?: string): AnchorEntry => ({ ref: { artifactId: id, version: 1 }, createdAt: at, anchor: { ...anchorFixture(), parentAnchorRef: parent ? { artifactId: parent, version: 1 } : null, ...(humanAt ? { authors: [{ kind: 'human', principalId: 'han', at: humanAt }] } : {}) } });
  const time = (minute: number) => `2026-10-14T17:${minute}:00Z`;
  const root = entry('root', time(10)), left = entry('left', time(11), 'root'), right = entry('right', time(59), 'root');
  const human = entry('human', time(12), 'left', time(12));
  const next = entry('next', time(13), 'human');
  let group = latestByAnchorId([root, left, right, human, next]).get(root.anchor.anchorId)!;
  assert.equal(group.head.ref.artifactId, 'next'); assert.equal(group.heads, 1); assert.equal(group.chain.length, 5);
  const fork = entry('fork', time(14), 'human');
  group = latestByAnchorId([...group.chain, fork]).get(root.anchor.anchorId)!;
  assert.equal(group.heads, 2); assert.equal(group.head.ref.artifactId, 'fork');
  const confirmedRight = entry('confirm-right', time(15), 'right', time(15));
  group = latestByAnchorId([...group.chain, confirmedRight]).get(root.anchor.anchorId)!;
  assert.equal(group.head.ref.artifactId, 'confirm-right'); assert.equal(group.heads, 1);
  const tiedConfirmation = entry('tied-confirmation', time(16), 'next', time(15));
  group = latestByAnchorId([...group.chain, tiedConfirmation]).get(root.anchor.anchorId)!;
  assert.equal(group.head.ref.artifactId, 'tied-confirmation'); assert.equal(group.heads, 1);
  const uploaded = { ...entry('spoof', time(58), 'right', time(58)), trustedAuthors: false };
  group = latestByAnchorId([...group.chain, uploaded]).get(root.anchor.anchorId)!;
  assert.equal(group.head.ref.artifactId, 'tied-confirmation'); assert.equal(latestHumanAt(uploaded, group.chain), -Infinity);
});

test('only the newest stored placement follows head; aliases and historical placements resolve exact versions', () => {
  const artifacts = ['stored-old', 'stored-new', 'head'].map((id, index) => ({ ...artifact(id), origin: 'generated' as const, presentation: 'deliverable' as const, createdAt: `2026-10-14T17:0${index}:00Z` }));
  const results = new Map(artifacts.map((artifact, index) => [anchorRefKey(artifact), { anchor: { ...anchorFixture(), title: artifact.artifactId, parentAnchorRef: index ? artifacts[index - 1]! : null } }]));
  const collection = collectAnchors(artifacts, results);
  const placements = ['stored-old', 'stored-new'].map(id => ({ placementId: id, resourceRef: { kind: 'artifact', resourceId: id, version: 1 } }) as CanvasPlacement);
  let shown = resolveAnchorPlacement(placements[0]!, placements, artifacts, [], collection);
  assert.equal(shown.artifact!.artifactId, 'stored-old'); assert.equal(shown.historical, true);
  shown = resolveAnchorPlacement(placements[1]!, placements, artifacts, [], collection);
  assert.equal(shown.artifact!.artifactId, 'head'); assert.equal(shown.historical, false);
  assert.equal(resolveAnchorPlacement(placements[0]!, [placements[0]!], artifacts, [], collection).artifact!.artifactId, 'head');
  const alias = { ...placements[1]!, placementId: 'zz-alias' };
  assert.equal(resolveAnchorPlacement(alias, [...placements, alias], artifacts, [], collection).historical, true);
  const resources = [{ resourceId: 'resource', artifactRef: { artifactId: 'stored-new', version: 1 } }] as any;
  const resourcePlacement = { ...placements[1]!, resourceRef: { kind: 'resource', resourceId: 'resource' } } as CanvasPlacement;
  assert.equal(resolveAnchorPlacement(resourcePlacement, [placements[0]!, resourcePlacement], artifacts, resources, collection).artifact!.artifactId, 'head');
  // An unplaced human revision between placed versions must not make the older placement follow head.
  const confirmation = { ...artifact('unplaced-human'), origin: 'generated' as const, createdAt: '2026-10-14T17:00:30Z' };
  results.get(anchorRefKey(artifacts[0]!))!.anchor.authors = [{ kind: 'human', principalId: 'han', at: '2026-10-14T17:00:00Z' }];
  results.set(anchorRefKey(confirmation), { anchor: { ...anchorFixture(), parentAnchorRef: { artifactId: 'stored-old', version: 1 }, authors: [{ kind: 'human', principalId: 'han', at: confirmation.createdAt }] } });
  results.get(anchorRefKey(artifacts[1]!))!.anchor.parentAnchorRef = { artifactId: confirmation.artifactId, version: 1 };
  const withHuman = collectAnchors([...artifacts, confirmation], results);
  assert.equal(resolveAnchorPlacement(placements[0]!, placements, [...artifacts, confirmation], [], withHuman).historical, true);
  assert.equal(resolveAnchorPlacement(placements[1]!, placements, [...artifacts, confirmation], [], withHuman).historical, false);
});

test('publishAnchor route validates request and a bare ArtifactRef response', async t => {
  const api = new ApiClient(); let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response(JSON.stringify({ artifactRef: { artifactId: 'saved', version: 1 } })); });
  await assert.rejects(api.request('publishAnchor', { params: { id: 'p' }, body: { content: JSON.stringify(anchorFixture()), unknown: true } }));
  assert.equal(calls, 0);
  await assert.rejects(api.request('publishAnchor', { params: { id: 'p' }, body: { content: JSON.stringify(anchorFixture()), parentAnchorRef: null } }));
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ artifactId: 'saved', version: 1 })));
  assert.deepEqual(await api.request('publishAnchor', { params: { id: 'p' }, body: { content: JSON.stringify(anchorFixture()), parentAnchorRef: null } }), { artifactId: 'saved', version: 1 });
});

test('shared readers retry transport at most three times, reuse success and do not retry invalid content', async t => {
  let calls = 0; const a = artifact('bounded-shared-read');
  t.mock.method(globalThis, 'fetch', async () => { if (++calls < 3) return new Response('', { status: 503 }); return new Response(JSON.stringify(anchorFixture())); });
  const readers = await Promise.all([readAnchorWithRetry(a, async () => '/preview'), readAnchorWithRetry(a, async () => '/preview')]);
  assert.ok(readers.every(result => 'anchor' in result)); assert.equal(calls, 3);
  await readAnchorArtifact(a, async () => '/preview'); assert.equal(calls, 3);
  calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('offline'); });
  assert.ok('error' in await readAnchorWithRetry(artifact('bounded-offline'), async () => '/preview')); assert.equal(calls, 3);
  calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('{}'); });
  assert.ok('error' in await readAnchorWithRetry(artifact('bounded-invalid'), async () => '/preview')); assert.equal(calls, 1);
});
