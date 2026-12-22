// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { Children, createElement as h, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Annotation, Artifact, ArtifactRef, AuthSession, CanvasPlacement, CanvasTaskArea } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { ANCHOR_SCHEMA, anchorTension, constraintTargetKey, parseAnchor, tensionDetail, type AnchorV1, type AnchorScopeSuggestion } from '../src/design-canvas/anchor-model.js';
import { anchorRequirement } from '../src/design-canvas/anchor-card.js';
import { anchorDependencies, staleAnchors } from '../src/design-canvas/attention.js';
import { constraintsByTarget, constraintLine, stillHoldsContent } from '../src/design-canvas/constraint-badges.js';
import { applyConstraintChoice, ConstraintFormView, constraintCardKind, constraintContent, inferConstraintTarget, IntentScopeFields, markConstraintCandidate, suggestConstraintScope, textConstraintCandidate, type ConstraintTargetCandidate } from '../src/design-canvas/constraint-authoring.js';
import { MarkActions, MarkList } from '../src/design-canvas/annotation-overlay.js';
import { TooltipProvider } from '../src/ui/tooltip.js';

const ref = (artifactId = 'image', version = 1): ArtifactRef => ({ artifactId, version });
const art = (artifactId = 'image', mediaType = 'image/png', version = 1): Artifact => ({ artifactId, version, projectId: 'p', name: artifactId, mediaType, availability: 'available', createdAt: '2026-10-15T12:00:00Z', parentRefs: [] } as unknown as Artifact);
const mark = (): Annotation => ({ annotationId: 'mark:region', artifactRef: ref(), pageId: 'page-2', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, color: 'var(--md-sys-color-primary)', kind: 'stroke', points: [{ x: .2, y: .1 }, { x: .8, y: .1 }, { x: .8, y: .7 }, { x: .2, y: .7 }, { x: .2, y: .1 }], width: .01, text: '保持竖向节奏' });
const whole = (): ConstraintTargetCandidate => (inferConstraintTarget({ artifact: art() }) as ConstraintTargetCandidate[])[0]!;
const form = (candidate = whole()) => ({ candidate, title: '立面节奏', operator: '' as const, value: '', unit: '', text: '保持竖向节奏' });
const anchor = (candidate = whole()): AnchorV1 => {
  const content = constraintContent(form(candidate), 'owner', '2026-10-15T12:00:00Z', 'intent:rhythm');
  assert.ok(!('error' in content)); return content;
};
const judged = (candidate = whole()): AnchorV1 => {
  const a = anchor(candidate);
  a.state = { ...a.state, status: 'observed', value: true, sourceRunId: 'r3', observedAt: '2026-10-15T12:01:00Z', confidence: .9, evidenceRefs: [{ kind: 'artifact', artifactRef: ref('facade') }] };
  return a;
};

test('intent shapes round-trip with copied region, optional text offsets and whole-card targets', () => {
  for (const candidate of [whole(), markConstraintCandidate(mark())!, textConstraintCandidate(ref('brief'), '首层退台', '任务书：首层退台不小于三米'), textConstraintCandidate(ref('brief'), '首层退台')]) {
    const a = anchor(candidate);
    assert.equal(a.schemaVersion, ANCHOR_SCHEMA); assert.equal(a.kind, 'intent');
    assert.deepEqual(parseAnchor(JSON.stringify(a)), { anchor: a });
    assert.deepEqual(a.constraint, { text: '保持竖向节奏', sourceRefs: [candidate.source] });
    assert.equal(Object.hasOwn(a, 'scope'), false); assert.equal(Object.hasOwn(a, 'scopeSuggestion'), false);
    assert.equal(anchorRequirement(a), '保持竖向节奏'); assert.equal(constraintLine(a, false), '立面节奏 保持竖向节奏 · 未验证');
  }
});

test('intent parser rejects structural drift, invalid bounds, offsets, sources and non-boolean observations', () => {
  const mutate = [
    (a: any) => a.scope = 'turn', (a: any) => a.scopeSuggestion = {}, (a: any) => a.constraint.operator = 'eq',
    (a: any) => a.constraint = null, (a: any) => a.constraint.text = '', (a: any) => a.constraint.text = 'x'.repeat(121),
    (a: any) => a.constraint.sourceRefs = [], (a: any) => a.target.pageId = '', (a: any) => delete a.target.pageId,
    (a: any) => a.target.box.x = -.1, (a: any) => a.target.box.w = 0, (a: any) => a.target.box.h = 2,
    (a: any) => a.target.box = { x: .7, y: .1, w: .5, h: .2 }, (a: any) => a.target.box.extra = true,
    (a: any) => a.target.artifactRef.version = 0, (a: any) => a.target.extra = true,
    (a: any) => a.state.value = 1, (a: any) => a.state.unit = 'm',
  ];
  for (const change of mutate) { const a = judged(markConstraintCandidate(mark())!); change(a); assert.ok('error' in parseAnchor(JSON.stringify(a)), JSON.stringify(a)); }
  for (const target of [{ type: 'artifact.text', artifactRef: ref(), excerpt: '' }, { type: 'artifact.text', artifactRef: ref(), excerpt: 'a'.repeat(281) }, { type: 'artifact.text', artifactRef: ref(), excerpt: 'a', start: 2 }, { type: 'artifact.text', artifactRef: ref(), excerpt: 'a', start: 3, end: 2 }, { type: 'artifact.whole', artifactRef: ref(), box: {} }]) {
    assert.ok('error' in parseAnchor(JSON.stringify({ ...anchor(), target })));
  }
  const numeric = anchor(); numeric.kind = 'metric'; assert.ok('error' in parseAnchor(JSON.stringify(numeric)));
});

test('observations are boolean judgments and display tension without numeric units', () => {
  const a = judged(); assert.ok('anchor' in parseAnchor(JSON.stringify(a)));
  assert.equal(anchorTension(a), 'satisfied'); assert.equal(tensionDetail(a), '满足');
  a.state.value = false; assert.equal(anchorTension(a), 'has_tension'); assert.equal(tensionDetail(a), '有张力');
  a.state.status = 'failed'; a.state.error = { code: 'failed', message: 'could not judge' };
  assert.equal(anchorTension(a), 'resolution_failed');
  assert.equal(anchorTension(anchor()), 'unverified');
});

test('intent identities include text and ignore annotation ids, optional offsets and object key order', () => {
  const target = markConstraintCandidate(mark())!.target;
  assert.notEqual(constraintTargetKey('intent', target, 'A'), constraintTargetKey('intent', target, 'B'));
  assert.equal(constraintTargetKey('intent', target, 'A'), constraintTargetKey('intent', { ...target, annotationId: 'edited' }, 'A'));
  const text = textConstraintCandidate(ref(), '摘录').target;
  assert.equal(constraintTargetKey('intent', text, 'A'), constraintTargetKey('intent', { end: 2, start: 0, ...text }, 'A'));
});

test('cards offer intent targets; regions copy exact source coordinates and selections use excerpt identity', () => {
  for (const mediaType of ['image/png', 'application/pdf', 'text/markdown', 'text/plain; charset=utf-8', 'text/html']) assert.equal(constraintCardKind(undefined, art('card', mediaType)), 'intent');
  assert.equal(constraintCardKind(undefined, art('model', 'model/gltf-binary')), 'none');
  const saved = mark(), candidate = markConstraintCandidate(saved)!;
  assert.deepEqual(candidate.target, { type: 'artifact.region', artifactRef: ref(), pageId: 'page-2', box: { x: .2, y: .1, w: .8 - .2, h: .7 - .1 }, annotationId: saved.annotationId });
  saved.points[0]!.x = 0; saved.text = 'changed'; assert.equal((candidate.target.box as any).x, .2); assert.equal(candidate.mark!.text, '保持竖向节奏');
  const wrong = { ...mark(), pageId: 'page-1' };
  assert.equal((inferConstraintTarget({ artifact: art(), marks: [mark(), wrong], pageId: 'page-2' }) as ConstraintTargetCandidate[]).length, 2);
  const text = textConstraintCandidate(ref('brief'), '首层退台', '说明：首层退台不小于三米');
  assert.deepEqual(text.target, { type: 'artifact.text', artifactRef: ref('brief'), excerpt: '首层退台', start: 3, end: 7 });
  assert.equal(Object.hasOwn(textConstraintCandidate(ref('brief'), '渲染出的摘录', '原文不同').target, 'start'), false);
  const inferred = inferConstraintTarget({ artifact: art('brief', 'text/markdown'), excerpt: '退台' }) as ConstraintTargetCandidate[];
  assert.equal(inferred[0]!.target.type, 'artifact.text');
  assert.equal((inferConstraintTarget({ artifact: art('brief', 'text/markdown') }) as ConstraintTargetCandidate[])[1]!.target.type, 'artifact.text', 'manual excerpt remains available when the browser selection is lost');
});

test('all intent targets feed exact-version badges, dependency distance and review after target or judged evidence changes', () => {
  for (const candidate of [whole(), markConstraintCandidate(mark())!, textConstraintCandidate(ref(), '摘录')]) {
    const a = judged(candidate); a.constraint!.sourceRefs = [{ kind: 'artifact', artifactRef: ref('requirements') }];
    assert.deepEqual(anchorDependencies(a).map(value => value.kind === 'artifact' && value.artifactRef.artifactId), ['image', 'requirements', 'facade']);
    const placement = { placementId: 'picture', resourceRef: { kind: 'artifact', resourceId: 'image', version: 1 } } as CanvasPlacement;
    const heads = [{ ref: ref('anchor'), anchor: a }];
    assert.equal(constraintsByTarget(heads, [placement], [art()], []).get('picture')!.length, 1);
    assert.equal(constraintsByTarget(heads, [{ ...placement, resourceRef: { kind: 'artifact', resourceId: 'image', version: 2 } }], [art('image', 'image/png', 2)], []).size, 0);
    for (const basis of ['image', 'facade']) {
      const child = { ...art(basis, 'image/png', 2), parentRefs: [ref(basis)], sourceRunId: 'r4' };
      const input = { runRefs: ['r3', 'r4'], runs: [{ runId: 'r4', artifactRefs: [ref(basis, 2)] }], artifacts: [art(), art('facade'), child], resources: [] };
      const stale = staleAnchors({ ...input, anchors: new Map([['a', a]]) });
      assert.equal(stale.get('a')?.reason, 'artifact');
      assert.equal(staleAnchors({ ...input, anchors: new Map([['a', stillHoldsContent(a, input)]]) }).size, 0);
      assert.equal(staleAnchors({ ...input, anchors: new Map([['a', anchor(candidate)]]) }).size, 0, 'unobserved intents stay unverified');
    }
  }
});

function fakeController() {
  const placement: CanvasPlacement = { placementId: 'picture', resourceRef: { kind: 'artifact', resourceId: 'image', version: 1 }, position: { x: 0, y: 0 }, width: 320, height: 240, collapsed: false, locked: false };
  const area = { areaId: 'a', placements: [placement], runRefs: [], draft: { intent: '', references: [] } } as unknown as CanvasTaskArea;
  const published: any[] = [];
  const controller = {
    state: { projectId: 'p', areas: [area], artifacts: [art()], resources: [], runs: [], board: { annotations: [mark()] } },
    active: area, api: { session: null, request: async (operation: string, options: any) => { assert.equal(operation, 'publishAnchor'); published.push(JSON.parse(options.body.content)); return ref('anchor'); } },
    assertMutable() {}, refreshCanvas: async () => {}, addArtifact: async () => {}, setPlacementCollapsed: async () => {}, clearAnswering() {}, annotationRunId() { return undefined; },
    selectArea() {}, edit: async (_areaId: string, update: (area: CanvasTaskArea) => CanvasTaskArea) => { controller.state.areas[0] = update(controller.state.areas[0]!); },
  };
  return { controller: controller as unknown as DesignCanvasController, placement, published };
}

test('only persistent choices publish; turn text and annotated-region requirements enter the existing dock with references', async () => {
  const previous = globalThis.requestAnimationFrame; globalThis.requestAnimationFrame = () => 0;
  try {
    const { controller, placement, published } = fakeController();
    await applyConstraintChoice(controller, form(), 'persistent', { areaId: 'a', placement });
    assert.equal(published.length, 1); assert.equal(published[0].kind, 'intent');
    await applyConstraintChoice(controller, form(textConstraintCandidate(ref('brief'), '首层退台')), 'turn', { areaId: 'a', placement });
    assert.equal(published.length, 1); assert.equal(controller.state.areas[0]!.draft.intent, '按「首层退台」：保持竖向节奏');
    assert.deepEqual(controller.state.areas[0]!.draft.references[0]!.artifactRef, ref('brief'));
    await applyConstraintChoice(controller, form(markConstraintCandidate(mark())!), 'turn', { areaId: 'a', placement });
    assert.equal(published.length, 1); assert.equal(controller.state.areas[0]!.draft.intent, '保持竖向节奏');
    assert.equal(controller.state.areas[0]!.draft.references[0]!.pageId, 'page-2');
    assert.deepEqual(controller.state.board!.annotations, [mark()]);
    await assert.rejects(applyConstraintChoice(controller, { ...form(), text: '' }, 'persistent', { areaId: 'a', placement }), /要求/);
  } finally { globalThis.requestAnimationFrame = previous; }
});

test('controller uses the Cloud suggestion request shape without mutating canvas state; transport failure falls back to turn', async () => {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  const controller = new DesignCanvasController(api, 'p', 'board');
  const answer: AnchorScopeSuggestion = { scope: 'persistent', confidence: .9, reason: '贯穿方案', fallback: false, suggestedAt: '2026-10-15T12:00:00Z' };
  const before = controller.state, request = { kind: 'intent' as const, target: whole().target as any, text: '保持竖向节奏', areaId: 'a' };
  const abort = new AbortController();
  api.request = async <T>(operation: string, options: any) => { assert.equal(operation, 'suggestAnchorScope'); assert.deepEqual(options.params, { id: 'p' }); assert.deepEqual(options.body, request); assert.equal(options.signal, abort.signal); return answer as T; };
  assert.deepEqual(await controller.suggestAnchorScope(request, abort.signal), answer); assert.equal(controller.state, before);
  api.request = async () => { throw Error('offline'); };
  assert.equal((await suggestConstraintScope(controller, whole(), request.text, 'a')).scope, 'turn');
  const html = renderToStaticMarkup(h(IntentScopeFields, { thinking: false, suggestion: { ...answer, scope: 'turn', fallback: true }, scope: 'persistent', onChange() {} }));
  assert.doesNotMatch(html, /仅本轮（默认）/); assert.match(html, /保存为锚点，供后续迭代使用/); assert.match(/<input[^>]*value="persistent"[^>]*>/.exec(html)![0], /checked/);
  assert.match(renderToStaticMarkup(h(IntentScopeFields, { thinking: false, suggestion: answer, scope: 'persistent', onChange() {} })), /<summary>AI 建议：持久<\/summary><p>贯穿方案<\/p>/);
  controller.dispose(); await assert.rejects(controller.suggestAnchorScope(request));
});

test('annotation actions offer the intent entry beside interject, without requiring an existing note', () => {
  const saved = mark(); saved.text = '';
  const render = (element: React.ReactElement) => renderToStaticMarkup(h(TooltipProvider, { children: element }));
  assert.match(render(h(MarkActions, { mark: saved, number: 1, interject: async () => {}, close() {} })), />设为约束</);
  assert.match(render(h(MarkList, { marks: [saved], interject: async () => {} })), />设为约束</);
});

/** Small hook driver: effects run on dependency changes and dispose on close; no DOM dependency. */
function formHooks(render: () => React.ReactElement) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const slots: any[] = []; let cursor = 0; let effects: Array<() => void> = [];
  const dispatcher = {
    useState(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
    useRef(initial: any) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useEffect(effect: () => (() => void) | void, deps: any[]) { const i = cursor++, prior = slots[i]; if (!prior || deps.some((dep, j) => !Object.is(dep, prior.deps[j]))) effects.push(() => { prior?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; }); },
  };
  return {
    render() { cursor = 0; effects = []; const previous = internals.H; let tree: React.ReactElement; try { internals.H = dispatcher; tree = render(); } finally { internals.H = previous; } effects.forEach(effect => effect()); return tree; },
    close() { for (const slot of slots) slot?.cleanup?.(); },
  };
}
const find = (tree: React.ReactNode, predicate: (node: React.ReactElement<any>) => boolean): React.ReactElement<any>[] => Children.toArray(tree).flatMap(child => !isValidElement(child) ? [] : [...(predicate(child as React.ReactElement<any>) ? [child as React.ReactElement<any>] : []), ...find((child.props as any).children, predicate)]);
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

test('late suggestions cannot override a manual scope choice; the form sends a turn requirement without publishing', async () => {
  const previous = globalThis.requestAnimationFrame; globalThis.requestAnimationFrame = () => 0;
  const { controller, placement, published } = fakeController();
  let answer!: (value: AnchorScopeSuggestion) => void;
  controller.suggestAnchorScope = async () => new Promise(resolve => { answer = resolve; });
  let closed = false;
  const view = formHooks(() => ConstraintFormView({ controller, areaId: 'a', placement, candidate: markConstraintCandidate(mark()), onClose() { closed = true; } }));
  try {
    view.render(); await delay(220);
    let tree = view.render(); const fields = find(tree, node => node.type === IntentScopeFields)[0]!;
    assert.equal(fields.props.thinking, true); fields.props.onChange('turn');
    answer({ scope: 'persistent', reason: '贯穿方案', fallback: false, suggestedAt: '2026-10-15T12:00:00Z' }); await delay(0);
    tree = view.render(); assert.equal(find(tree, node => node.type === IntentScopeFields)[0]!.props.scope, 'turn');
    tree.props.onSubmit({ preventDefault() {} }); await delay(10);
    assert.equal(closed, true); assert.equal(published.length, 0);
    assert.equal(controller.state.areas[0]!.draft.intent, '保持竖向节奏');
  } finally { view.close(); globalThis.requestAnimationFrame = previous; }
});

test('obsolete replies are discarded and fallback leaves the form able to publish a persistent constraint', async () => {
  const { controller, placement, published } = fakeController();
  const replies: Array<(value: AnchorScopeSuggestion) => void> = [];
  controller.suggestAnchorScope = async () => new Promise(resolve => { replies.push(resolve); });
  const view = formHooks(() => ConstraintFormView({ controller, areaId: 'a', placement, candidate: markConstraintCandidate(mark()), onClose() {} }));
  try {
    view.render(); await delay(220);
    let tree = view.render();
    find(tree, node => node.type === 'textarea')[0]!.props.onChange({ target: { value: '保持入口比例' } });
    view.render(); await delay(220);
    replies[0]!({ scope: 'persistent', reason: '旧要求', fallback: false, suggestedAt: '2026-10-15T12:00:00Z' }); await delay(0);
    tree = view.render(); assert.equal(find(tree, node => node.type === IntentScopeFields)[0]!.props.suggestion, undefined);
    replies[1]!({ scope: 'turn', reason: '', fallback: true, suggestedAt: '2026-10-15T12:00:01Z' }); await delay(0);
    tree = view.render(); const fields = find(tree, node => node.type === IntentScopeFields)[0]!;
    assert.equal(fields.props.scope, 'turn'); assert.equal(fields.props.thinking, false);
    fields.props.onChange('persistent'); tree = view.render(); tree.props.onSubmit({ preventDefault() {} }); await delay(10);
    assert.equal(published.length, 1); assert.equal(published[0].constraint.text, '保持入口比例');
  } finally { view.close(); }
});
