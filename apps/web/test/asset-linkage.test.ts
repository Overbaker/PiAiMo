// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import React, { Children, createElement as h, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Artifact, ArtifactRef, AuthSession, Board, BoardCard, CanvasPlacement, CanvasTaskArea, DesignResource, Run } from '@aimo/contracts/web';
import { ANCHOR_MEDIA_TYPE, ANCHOR_SCHEMA, readAnchorArtifact, resolveAnchorPlacement, type AnchorV1, type AnchorSourceRef } from '../src/design-canvas/anchor-model.js';
import { anchorArtifactKey, assetLinkage, attachedAnchorArtifacts } from '../src/design-canvas/asset-linkage.js';
import { collapsedOwners, retargetEdges } from '../src/design-canvas/container-nodes.js';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { DialogueDock, prefillDock, setDockAnchorSelection, useAnchorContents } from '../src/design-canvas/dialogue-dock.js';
import { TaskCardBody } from '../src/design-canvas/task-card.js';
import { prefillAnchorProjection, anchorAssetPlacement } from '../src/design-canvas/anchor-selection-panel.js';
import { useAnchorCollection } from '../src/design-canvas/anchor-card.js';
import { Workspace } from '../src/design-canvas/root.js';
import { TooltipProvider } from '../src/ui/tooltip.js';
import { freezeRunIntent } from '../src/board-model.js';

const now = '2026-10-14T00:00:00Z';
const ref = (artifactId: string, version = 1): ArtifactRef => ({ artifactId, version });
const source = (id: string): AnchorSourceRef => ({ kind: 'artifact', artifactRef: ref(id) });
const placement = (id: string, resourceRef: CanvasPlacement['resourceRef'] = { kind: 'artifact', resourceId: id, version: 1 }): CanvasPlacement => ({ placementId: id, resourceRef, position: { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false });
const boardCard = (id: string, artifactId = id): BoardCard => ({ cardId: id, artifactRef: ref(artifactId), pageId: 'page-1', position: { x: 0, y: 0 }, width: 340, height: 250, rotation: 0 });
const anchor = (id: string, refs: AnchorSourceRef[] = []): AnchorV1 => ({ schemaVersion: ANCHOR_SCHEMA, anchorId: id, title: `锚点 ${id}`, kind: 'metric', target: { type: 'rhino.objectCount', query: { visible: true } }, constraint: null, state: { status: 'unverified', value: null, unit: null, observedAt: null, sourceRunId: null, sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: [], error: null }, projection: null, assetRefs: refs.map(value => ({ ref: value, purpose: 'input' })), shared: [], parentAnchorRef: null, authors: [{ kind: 'human', principalId: 'owner', at: now }] });
const artifact = (id: string, isAnchor = false, version = 1): Artifact => ({ artifactId: id, version, projectId: 'p', name: isAnchor ? `${id}.anchor.json` : `${id}.pdf`, kind: isAnchor ? 'json' : 'pdf', mediaType: isAnchor ? ANCHOR_MEDIA_TYPE : 'application/pdf', size: 100, origin: 'uploaded', uploadedBy: 'owner', contentHash: 'hash', availability: 'available', createdAt: now, parentRefs: [], previewRefs: [] });
const run = (id: string, inputs: ArtifactRef[] = []): Run => ({ runId: id, conversationId: 'c', phase: 'terminal', outcome: 'succeeded', acceptedAt: now, revision: 1, eventCursor: 0, frozenInput: { clientRequestId: id, intent: id, boardId: 'b', expectedBoardRevision: 0, inputArtifactRefs: inputs, selectionRefs: [], annotations: [] }, executionSummaries: [], artifactRefs: [], frozenInputRefs: [], cancelSummary: { requested: false, modelStopped: true, executions: [] } });
const rng = (initial: number) => { let seed = initial; return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32); };
const sorted = (values: Iterable<string>) => [...values].sort();

test('P5: 200 seeded bipartite graphs are symmetric, direct and leave recycled assets, drafts and the ledger intact', () => {
  const random = rng(0x51a5);
  for (let trial = 0; trial < 200; trial++) {
    const anchorCount = 1 + Math.floor(random() * 50), assetCount = 1 + Math.floor(random() * 100);
    const placements: CanvasPlacement[] = [], anchors = new Map<string, AnchorV1>(), expected = new Map<string, Set<string>>();
    const resources: DesignResource[] = [], references: BoardCard[] = [], graphRelations = [{ relationId: 'existing' }];
    for (let i = 0; i < assetCount; i++) {
      if (i % 3 === 0) {
        placements.push(placement(`p${i}`, { kind: 'resource', resourceId: `res${i}` }));
        resources.push({ resourceId: `res${i}`, projectId: 'p', kind: 'artifact', title: `资产${i}`, revision: 1, artifactRef: ref(`asset${i}`), contentVersion: 'v1', createdAt: now, updatedAt: now, ...(i % 2 ? {} : { trashedAt: now }) });
      } else if (i % 3 === 1) {
        placements.push(placement(`p${i}`, { kind: 'document', resourceId: `doc${i}` }));
        references.push(boardCard(`p${i}`, `asset${i}`));
      } else placements.push(placement(`p${i}`, { kind: 'artifact', resourceId: `asset${i}`, version: 1 }));
    }
    for (let c = 0; c < anchorCount; c++) {
      const id = `c${c}`, refs: AnchorSourceRef[] = [];
      placements.push(placement(id)); expected.set(id, new Set());
      for (let a = 0; a < assetCount; a++) if (random() < .15) {
        const value: AnchorSourceRef = a % 3 === 0 && random() < .5 ? { kind: 'resource', resourceRef: { resourceId: `res${a}`, contentVersion: 'v1' } } : source(`asset${a}`);
        refs.push(value); expected.get(id)!.add(`p${a}`);
      }
      // References to removed cards do not manufacture nodes or resurrect assets.
      refs.push(source('recycled-without-placement'));
      anchors.set(id, anchor(id, refs));
    }
    const localDrafts = [{ draftId: 'local', promoted: false }, { draftId: 'synced', promoted: false, artifact: artifact('asset0') }];
    const before = structuredClone({ placements, anchors, resources, references, localDrafts, graphRelations });
    const model = assetLinkage({ placements, anchors, resources, references, localDrafts, runs: [] });
    for (const [id, assets] of expected) {
      if (anchors.get(id)!.assetRefs.some(asset => asset.ref.kind === 'artifact' && asset.ref.artifactRef.artifactId === 'asset0')) assets.add('local-synced');
      assert.deepEqual(sorted(model.neighbors(id)), sorted(assets), `trial ${trial}: ${id}`);
      for (const asset of assets) assert.equal(model.neighbors(asset).has(id), true);
      assert.equal(model.highlightSets([id]).highlight.has('local-local'), false);
    }
    assert.equal(model.neighbors('recycled-without-placement').size, 0);
    assert.deepEqual({ placements, anchors, resources, references, localDrafts, graphRelations }, before);
  }
});

test('all four anchor reference channels deduplicate; neighbors are defensive copies and never a transitive closure', () => {
  const a = anchor('c', [source('input')]);
  a.constraint = { operator: 'eq', value: 1, unit: null, sourceRefs: [source('requirement')] };
  a.state.evidenceRefs = [source('evidence'), source('input')]; a.projection = ref('projection');
  const placements = ['c', 'other', 'input', 'requirement', 'evidence', 'projection', 'unrelated'].map(id => placement(id));
  const model = assetLinkage({ anchors: new Map([['c', a], ['other', anchor('other', [source('input')])]]), runs: [], references: [], placements });
  assert.deepEqual(sorted(model.neighbors('c')), ['evidence', 'input', 'projection', 'requirement']);
  model.neighbors('c').clear();
  assert.equal(model.neighbors('c').size, 4);
  assert.deepEqual(sorted(model.highlightSets(['c']).highlight), ['c', 'evidence', 'input', 'projection', 'requirement']);
  assert.deepEqual(sorted(model.highlightSets(['input']).highlight), ['c', 'input', 'other']);
  assert.deepEqual(sorted(model.highlightSets([]).dim), []);
});

test('P6: 200 seeded graphs expose exactly frozen task–anchor pairs incident to the focus, for active and ended runs', () => {
  const random = rng(0x6a6);
  for (let trial = 0; trial < 200; trial++) {
    const anchors = new Map(Array.from({ length: 1 + Math.floor(random() * 8) }, (_, i) => [`c${i}`, anchor(`c${i}`)]));
    const placements = [...anchors.keys()].map(id => placement(id)); placements.push(placement('asset'));
    const runs = Array.from({ length: 1 + Math.floor(random() * 8) }, (_, i) => {
      placements.push(placement(`t${i}`, { kind: 'task', resourceId: `r${i}` }));
      const value = run(`r${i}`, [...anchors.keys()].filter(() => random() < .5).map(id => ref(id)));
      if (random() < .5) { value.phase = 'running'; value.outcome = null; }
      return value;
    });
    const model = assetLinkage({ anchors, placements, runs, references: [boardCard('c0')] });
    for (const focus of [[], ['asset'], ['c0'], ['t0'], ['t0', 'c0'], placements.map(value => value.placementId)]) {
      const expected = runs.flatMap((value, i) => value.frozenInput.inputArtifactRefs.filter(input => focus.includes(`t${i}`) || focus.includes(input.artifactId)).map(input => `${`t${i}`}>${input.artifactId}`));
      assert.deepEqual(model.tensionEdges(focus).map(edge => `${edge.source}>${edge.target}`).sort(), expected.sort());
      assert.equal(model.tensionEdges([]).length, 0, 'clearing focus always removes edges');
    }
  }
});

test('tension edges retarget before drawing collapsed groups and ignore draft-only or different-version anchors', () => {
  const placements = [placement('c'), placement('t', { kind: 'task', resourceId: 'r' }), placement('g', { kind: 'group', resourceId: 'g' })];
  placements[0]!.parentPlacementId = 'g'; placements[2]!.collapsed = true;
  const input = { anchors: new Map([['c', anchor('c')]]), placements, references: [boardCard('c')], runs: [run('r', [ref('c')])] };
  const model = assetLinkage(input), edges = retargetEdges(model.tensionEdges(['t']), collapsedOwners(placements));
  assert.deepEqual(edges.map(edge => [edge.source, edge.target]), [['t', 'g']]);
  placements[2]!.collapsed = false;
  assert.deepEqual(retargetEdges(model.tensionEdges(['c']), collapsedOwners(placements)).map(edge => edge.target), ['c']);
  for (const refs of [[], [ref('c', 2)]]) assert.equal(assetLinkage({ ...input, runs: [run('r', refs)] }).tensionEdges(['t']).length, 0);
});

test('P10: adding and deleting anchors and draft references never changes asset cards or their states', () => {
  const random = rng(0xa55e7), assets = Array.from({ length: 25 }, (_, i) => placement(`asset${i}`));
  const resources = assets.map((p, i) => ({ resourceId: p.placementId, trashedAt: i % 2 ? now : undefined, contentVersion: `v${i}` }));
  const original = structuredClone({ assets, resources }), anchors = new Map<string, AnchorV1>();
  for (let trial = 0; trial < 200; trial++) {
    const id = `c${Math.floor(random() * 40)}`;
    if (random() < .5) anchors.delete(id); else anchors.set(id, anchor(id, [source(`asset${Math.floor(random() * assets.length)}`)]));
    const placements = [...assets, ...[...anchors.keys()].map(value => placement(value))], references = [...anchors.keys()].filter(() => random() < .5).map(value => boardCard(value));
    const before = structuredClone({ placements, references });
    const model = assetLinkage({ anchors, placements, references, runs: [] }); model.highlightSets([id]); model.tensionEdges([id]);
    assert.deepEqual({ placements, references }, before);
    assert.deepEqual({ assets, resources }, original);
    assert.equal(placements.filter(p => p.placementId.startsWith('asset')).length, 25);
  }
});

function globals(t: TestContext) {
  const storage = new Map<string, string>();
  const values = { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) }, location: { href: 'https://aimo.test/projects/p/canvas' }, window: { innerWidth: 1200, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} }, requestAnimationFrame: (callback: () => void) => { setImmediate(callback); return 0; } };
  for (const [key, value] of Object.entries(values)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key); Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
}
function fixture(t: TestContext) {
  globals(t);
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  const controller = new DesignCanvasController(api, 'p', 'b'); t.after(() => controller.dispose());
  const area: CanvasTaskArea = { areaId: 'a', projectId: 'p', boardId: 'b', revision: 1, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: [], runRefs: ['r'], adoptedRefs: [], placements: [placement('c'), placement('d'), placement('asset'), placement('t', { kind: 'task', resourceId: 'r' })], draft: { intent: '', references: [boardCard('asset')] }, collapsed: false, createdAt: now, updatedAt: now };
  controller.state.areas = [area]; controller.state.activeAreaId = area.areaId;
  controller.state.artifacts = [artifact('c', true), artifact('d', true), artifact('asset')]; controller.state.runs = [run('r', [ref('c')])];
  const requests: string[] = [];
  api.request = async <T>(operation: string, options?: any): Promise<T> => {
    requests.push(operation);
    if (operation === 'updateCanvasTaskArea') return { ...controller.active, ...options.body, revision: controller.active!.revision + 1 } as T;
    if (operation === 'getBoard') return { boardId: 'b', projectId: 'p', revision: 0, cards: [], annotations: [], relations: [] } as T;
    throw Error(`Unexpected operation: ${operation}`);
  };
  return { controller, requests };
}

test('P9: 200 reference → freeze → remove round trips preserve every other input', async t => {
  const { controller } = fixture(t), random = rng(0x91);
  const board = { boardId: 'b', projectId: 'p', revision: 0, cards: [], annotations: [] } as unknown as Board;
  for (let trial = 0; trial < 200; trial++) {
    const id = random() < .5 ? 'c' : 'd', before = structuredClone(controller.active!.draft.references);
    await controller.referenceMany([id, id], 'a');
    const chips = controller.active!.draft.references;
    const frozen = freezeRunIntent({ clientRequestId: `req${trial}`, intent: '检查', board, selectedCardIds: new Set(), referenceCards: chips, preference: 'auto' });
    assert.equal(frozen.inputArtifactRefs.some(input => input.artifactId === id && input.version === 1), true);
    assert.equal(attachedAnchorArtifacts({ frozenInput: frozen }, controller.state.artifacts).length, 1);
    await controller.unreference(id, 'a');
    assert.deepEqual(controller.active!.draft.references, before);
  }
});

/** Same hook driver pattern as existing canvas tests; effects are opt-in for the isolated artifact reader. */
function hooks<T>(render: () => T) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: any[] = []; let cursor = 0; const effects: Array<() => void> = [];
  const memo = (factory: () => unknown, deps?: unknown[]) => { const i = cursor++; if (!slots[i] || !deps || deps.some((dep, j) => !Object.is(dep, slots[i].deps[j]))) slots[i] = { value: factory(), deps }; return slots[i].value; };
  const dispatcher = {
    useState(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
    useRef(initial: any) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useMemo: memo, useCallback: (callback: unknown, deps?: unknown[]) => memo(() => callback, deps),
    useEffect(effect: () => void, deps?: unknown[]) { const i = cursor++; if (!slots[i] || !deps || deps.length !== slots[i].length || deps.some((dep, j) => !Object.is(dep, slots[i][j]))) { slots[i] = deps; effects.push(effect); } }, useLayoutEffect() { cursor++; },
    useSyncExternalStore(_subscribe: unknown, snapshot: () => unknown) { cursor++; return snapshot(); },
  };
  return { render() { cursor = 0; effects.length = 0; const old = internals.H; try { internals.H = dispatcher; return render(); } finally { internals.H = old; } }, effects };
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
type Element = React.ReactElement<any>;
const find = (tree: React.ReactNode, name: string): Element[] => Children.toArray(tree).flatMap(child => !isValidElement(child) ? [] : [...(typeof child.type === 'function' && child.type.name === name ? [child as Element] : []), ...find((child.props as any).children, name)]);

test('explicit projection prefill replaces an unsaved dock buffer without sending a run', async t => {
  const { controller, requests } = fixture(t);
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document'); let focused = 0;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => ({ focus() { focused++; } }) } });
  t.after(() => { if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else Reflect.deleteProperty(globalThis, 'document'); });
  const dock = hooks(() => DialogueDock({ controller, area: controller.active! }));
  const field = (tree: React.ReactNode): Element | undefined => {
    for (const child of Children.toArray(tree)) if (isValidElement(child)) {
      if (child.type === 'textarea') return child as Element;
      const nested = field((child.props as any).children); if (nested) return nested;
    }
    return undefined;
  };
  let tree = dock.render(); dock.effects.forEach(effect => effect());
  field(tree)!.props.onChange({ target: { value: '未保存的旧文字' } });
  tree = dock.render(); assert.equal(field(tree)!.props.value, '未保存的旧文字');
  await prefillAnchorProjection(controller, '幕墙造价', '表格');
  dock.render(); dock.effects.forEach(effect => effect()); tree = dock.render();
  assert.equal(field(tree)!.props.value, '把 幕墙造价 换成 表格 投影');
  await settle(); assert.equal(focused, 1);
  assert.equal(requests.some(operation => /submit|startRun|createRun/i.test(operation)), false);
});

test('the dock addresses selected cards; task chips use exact frozen inputs and parsed titles', async t => {
  const { controller } = fixture(t);
  t.mock.method(controller, 'previewUrl', async ref => `/anchor/${ref.artifactId}`);
  t.mock.method(globalThis, 'fetch', async url => new Response(JSON.stringify(anchor(String(url).split('/').at(-1)!, [source('asset')]))));
  const reader = hooks(() => useAnchorContents(controller)); reader.render(); reader.effects.forEach(effect => effect());
  for (let i = 0; i < 8; i++) await settle();
  assert.equal(reader.render().get(anchorArtifactKey(ref('c')))?.title, '锚点 c');
  const dock = () => renderToStaticMarkup(h(TooltipProvider, {}, h(DialogueDock, { controller, area: controller.active! })));
  setDockAnchorSelection(controller, 'a', ['c', 'asset', 'd']);
  assert.match(dock(), /class="aimo-dock-address"[^>]*>对着：锚点 c/);
  setDockAnchorSelection(controller, 'a', ['asset']); assert.match(dock(), /对着：asset.pdf/);
  setDockAnchorSelection(controller, 'other-area', ['c']); assert.match(dock(), /对着：当前轮/);
  const html = renderToStaticMarkup(h(TaskCardBody, { controller, run: controller.state.runs[0]!, devices: [], decisions: [] }));
  assert.match(html, /挂在：锚点 c/);
  const value = run('r', [ref('c', 2)]);
  assert.doesNotMatch(renderToStaticMarkup(h(TaskCardBody, { controller, run: value, devices: [], decisions: [] })), /挂在/);
});

test('root menus prefill and focus without sending; selection derives transient edges and direct highlight classes', async t => {
  const { controller, requests } = fixture(t);
  t.mock.method(controller, 'previewUrl', async ref => `/anchor/${ref.artifactId}`);
  t.mock.method(globalThis, 'fetch', async url => new Response(JSON.stringify(anchor(String(url).split('/').at(-1)!, [source('asset')]))));
  const reader = hooks(() => useAnchorContents(controller)); reader.render(); reader.effects.forEach(effect => effect());
  for (let i = 0; i < 8; i++) await settle();
  let focused = 0;
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => ({ focus: () => { focused++; } }) } });
  t.after(() => { if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else Reflect.deleteProperty(globalThis, 'document'); });
  const view = hooks(() => Workspace({ controller })); let tree = view.render();
  const flow = () => find(tree, 'FlowSurface')[0]!;
  const node = (id: string) => flow().props.nodes.find((value: any) => value.id === id);
  const select = (ids: string[]) => { flow().props.onNodesChange(['c', 'd', 'asset', 't'].map(id => ({ type: 'select', id, selected: ids.includes(id) }))); tree = view.render(); };
  select(['c']);
  assert.match(node('asset').className, /is-highlight-target/); assert.match(node('t').className, /is-highlight-target/);
  assert.equal(flow().props.edges.filter((edge: any) => edge.data?.transient).length, 1);
  assert.match(node('d').className, /is-dimmed/);
  select([]); assert.equal(flow().props.edges.filter((edge: any) => edge.data?.transient).length, 0);
  assert.doesNotMatch(node('asset').className ?? '', /is-highlight-target|is-dimmed/);
  node('c').data.onOpenContextMenu(10, 20); tree = view.render();
  const menu = () => find(tree, 'ContextMenu')[0]!.props.state;
  const item = (label: string) => menu().groups.flatMap((group: any) => group.items).find((entry: any) => entry.label === label);
  assert.ok(item('添加引用')); assert.ok(item('关联到…'));
  item('换投影').action(); await new Promise(resolve => setTimeout(resolve, 5)); tree = view.render();
  item('表格').action(); await settle(); await settle();
  assert.equal(controller.active!.draft.intent, '把 锚点 c 换成 表格 投影');
  assert.equal(focused, 1); assert.equal(requests.some(operation => /submit|startRun|createRun/i.test(operation)), false);
  assert.equal(controller.state.graphRelations.length, 0);
});


test('display, input freezing, dock address and task linkage agree on the delivered head, preserving history', async t => {
  const { controller } = fixture(t);
  const old = { ...artifact('revision-old', true), origin: 'generated' as const, presentation: 'deliverable' as const };
  const middle = { ...artifact('revision-middle', true), origin: 'generated' as const, presentation: 'deliverable' as const, createdAt: '2026-10-14T01:00:00Z' };
  const head = { ...artifact('revision-head', true), origin: 'generated' as const, presentation: 'deliverable' as const, createdAt: '2026-10-14T02:00:00Z' };
  const draft = { ...artifact('revision-unpublished', true), origin: 'generated' as const, presentation: 'intermediate' as const, createdAt: '2026-10-14T03:00:00Z' };
  const contents = new Map([old, middle, head, draft].map((artifact, index, values) => [artifact.artifactId, { ...anchor('revision-logical'), title: artifact.artifactId, parentAnchorRef: index ? ref(values[index - 1]!.artifactId) : null, authors: [{ kind: 'agent' as const, runId: 'agent', toolCallId: 'call', at: now }] }]));
  t.mock.method(globalThis, 'fetch', async url => new Response(JSON.stringify(contents.get(String(url)))));
  await Promise.all([old, middle, head, draft].map(artifact => readAnchorArtifact(artifact, async ref => ref.artifactId)));
  const pOld = placement('revision-p-old', { kind: 'artifact', resourceId: old.artifactId, version: 1 });
  const pMiddle = placement('revision-p-middle', { kind: 'artifact', resourceId: middle.artifactId, version: 1 });
  controller.state.artifacts = [old, middle, head, draft];
  controller.active!.placements = [pOld, pMiddle, placement('new-task', { kind: 'task', resourceId: 'new-run' }), placement('old-task', { kind: 'task', resourceId: 'old-run' })];
  controller.active!.draft.references = [];
  const historicalRun = run('old-run', [ref(old.artifactId)]), before = structuredClone(historicalRun);
  controller.state.runs = [historicalRun];
  const canvas = hooks(() => Workspace({ controller })); const tree = canvas.render();
  const nodes = find(tree, 'FlowSurface')[0]!.props.nodes;
  const headNode = nodes.find((node: any) => node.id === pMiddle.placementId), historyNode = nodes.find((node: any) => node.id === pOld.placementId);
  assert.equal(headNode.data.manage.artifact.artifactId, head.artifactId); assert.equal(headNode.data.body.props.anchor.title, head.artifactId);
  assert.equal(historyNode.data.manage.artifact.artifactId, old.artifactId); assert.equal(historyNode.data.body.props.historical, true);
  assert.equal(resolveAnchorPlacement(pMiddle, controller.active!.placements, controller.state.artifacts, []).artifact!.artifactId, head.artifactId);
  const select = async (id: string) => {
    find(tree, 'FlowSurface')[0]!.props.onNodesChange([pOld, pMiddle].map(placement => ({ type: 'select', id: placement.placementId, selected: placement.placementId === id })));
    canvas.render();
    canvas.effects.filter(effect => String(effect).includes('setDockAnchorSelection')).forEach(effect => effect());
    for (let i = 0; i < 8; i++) await settle();
  };
  await select(pOld.placementId); assert.deepEqual(controller.active!.draft.references, []);
  await select(pMiddle.placementId); assert.deepEqual(controller.active!.draft.references.map(card => card.artifactRef), [ref(head.artifactId)]);
  const board = { boardId: 'b', projectId: 'p', revision: 0, cards: [], annotations: [] } as unknown as Board;
  const frozen = freezeRunIntent({ clientRequestId: 'new-request', intent: '检查', board, selectedCardIds: new Set(), referenceCards: controller.active!.draft.references, preference: 'auto' });
  assert.deepEqual(frozen.inputArtifactRefs, [ref(head.artifactId)]);
  const newRun = { ...run('new-run'), frozenInput: frozen };
  const model = assetLinkage({ anchors: new Map([[pOld.placementId, contents.get(old.artifactId)!], [pMiddle.placementId, contents.get(head.artifactId)!]]), runs: [historicalRun, newRun], references: [boardCard(pMiddle.placementId, old.artifactId)], placements: controller.active!.placements, resolveReference: placement => controller.placementReference(placement)?.artifactRef });
  assert.equal(model.tensionEdges([pMiddle.placementId])[0]!.source, 'new-task');
  assert.equal(model.tensionEdges([pOld.placementId])[0]!.source, 'old-task');
  assert.deepEqual(historicalRun, before);
  assert.equal(anchorAssetPlacement(controller, { kind: 'artifact', artifactRef: ref(head.artifactId) })!.placement.placementId, pMiddle.placementId);
  const reader = hooks(() => useAnchorContents(controller)); reader.render(); reader.effects.forEach(effect => effect());
  for (let i = 0; i < 8; i++) await settle();
  setDockAnchorSelection(controller, 'a', [pMiddle.placementId]);
  assert.match(renderToStaticMarkup(h(TooltipProvider, {}, h(DialogueDock, { controller, area: controller.active! }))), /对着：revision-head/);
  setDockAnchorSelection(controller, 'a', [pOld.placementId]);
  assert.match(renderToStaticMarkup(h(TooltipProvider, {}, h(DialogueDock, { controller, area: controller.active! }))), /对着：revision-old/);
  // A selected head revision replaces the earlier draft reference belonging to that same placement.
  draft.presentation = 'deliverable';
  controller.state.artifacts = [...controller.state.artifacts];
  canvas.render(); canvas.effects.filter(effect => String(effect).includes('setDockAnchorSelection')).forEach(effect => effect());
  for (let i = 0; i < 8; i++) await settle();
  assert.deepEqual(controller.active!.draft.references.map(card => card.artifactRef), [ref(draft.artifactId)]);
});

test('dock retries are bounded, clear failure markers and reuse card-cache reads on refresh', async t => {
  const { controller } = fixture(t); const a = artifact('dock-cache-retry', true); controller.state.artifacts = [a];
  let calls = 0, offline = true;
  t.mock.method(controller, 'previewUrl', async () => '/retry');
  t.mock.method(globalThis, 'fetch', async () => { calls++; if (offline) return new Response('', { status: 503 }); return new Response(JSON.stringify(anchor('dock-cache-retry'))); });
  const reader = hooks(() => useAnchorContents(controller)); reader.render(); reader.effects.forEach(effect => effect());
  const cards = hooks(() => useAnchorCollection(controller.state.artifacts, ref => controller.previewUrl(ref)));
  cards.render(); cards.effects.forEach(effect => effect());
  for (let i = 0; i < 8; i++) await settle();
  assert.equal(calls, 3); assert.ok('error' in cards.render().results.get(anchorArtifactKey(a))!); assert.equal(reader.render().size, 0);
  reader.effects.forEach(effect => effect()); await settle(); assert.equal(calls, 3);
  offline = false; controller.state.artifacts = [a]; reader.render(); reader.effects.forEach(effect => effect());
  for (let i = 0; i < 8; i++) await settle();
  assert.equal(reader.render().get(anchorArtifactKey(a))?.anchorId, a.artifactId); assert.equal(calls, 4);
  assert.equal(cards.render().latest.size, 1); assert.equal(calls, 4);
});
