// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import React, { Children, cloneElement, createElement as h, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AuthSession, CanvasTaskArea, CanvasVisualAction, Run, TargetAddress, TargetCandidate, TargetRecovery } from '@aimo/contracts/web';
import { ApiClient, ApiFailure } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { DialogueDock } from '../src/design-canvas/dialogue-dock.js';
import { DOCK_TARGET_ERROR_ID, DockTargetError } from '../src/design-canvas/dock-target-error.js';
import { TargetRecoveryPanel } from '../src/design-canvas/target-recovery-panel.js';
import { candidateLabel, documentLabel, recoveryText } from '../src/design-canvas/target-recovery-text.js';
import { TaskCardBody, TaskCardLog } from '../src/design-canvas/task-card.js';
import { WorkflowRunCardLine } from '../src/design-canvas/workflow-run-panel.js';

const now = '2026-10-05T00:00:00Z';
const target = (id = 'original-document'): TargetAddress => ({ kind: 'host_selector', deviceId: 'device', hostInstanceId: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id });
const candidate = (id: number): TargetCandidate => ({ target: target(`document-${id}`), hostKind: 'Rhino', documentName: `Document ${id}` });
const recovery = (extra: Partial<TargetRecovery> = {}): TargetRecovery => ({ status: 'awaiting_confirmation', revision: 2, reason: 'target_not_ready', previousTarget: target(), previous: { hostKind: 'Rhino', labelSource: 'address' }, candidates: [], candidatesTruncated: false, discoveryComplete: true, detectedAt: now, ...extra });
const run = (extra: Partial<Run> = {}): Run => ({ runId: 'r', conversationId: 'c', phase: 'running', outcome: null, acceptedAt: now, revision: 1, eventCursor: 1, frozenInput: { intent: '建模' }, executionSummaries: [], artifactRefs: [], frozenInputRefs: [], cancelSummary: { requested: false, modelStopped: false, executions: [] }, targetRecovery: recovery(), ...extra } as Run);
const failure = (code = 'target_not_observed', candidates: TargetCandidate[] = []) => new ApiFailure(409, { code, category: 'conflict', message: `failure: ${code}`, retryPolicy: 'never', traceId: 'test', details: { currentTargets: candidates, discoveryComplete: true } });
function random(seed: number) { return (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 0x100000000 * n); }; }
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
function globals(t: TestContext) {
  const storage = new Map<string, string>();
  for (const [key, value] of Object.entries({ localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) }, window: { innerWidth: 1200 }, requestAnimationFrame: () => 0 })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
  return storage;
}
function fixture(t: TestContext) {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' }, csrfToken: 'token', expiresAt: '2099-01-01T00:00:00Z' } as AuthSession;
  const c = new DesignCanvasController(api, 'p', 'b'); t.after(() => c.dispose());
  let area: CanvasTaskArea = { areaId: 'a', projectId: 'p', boardId: 'b', revision: 1, boardRevision: 0, title: 'A', workflowRefs: [], discussionRefs: ['c'], runRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: 'original intent', references: [] }, collapsed: false, createdAt: now, updatedAt: now };
  c.state.areas = [area]; c.state.activeAreaId = 'a';
  const requests: CanvasVisualAction[] = [], events: string[] = [];
  let scopeRevision = 1, submitError: unknown, currentRun = run();
  let resolveRecovery: (body: any) => Promise<Run> = async () => currentRun;
  api.request = async <T>(operation: string, options?: any): Promise<T> => {
    events.push(operation);
    if (operation === 'getBoard') return { boardId: 'b', projectId: 'p', revision: 0, cards: [], annotations: [], relations: [] } as T;
    if (operation === 'getWorkingSet') return { conversationId: options.params.id, revision: scopeRevision, entries: [], routingMode: 'auto', updatedAt: now } as T;
    if (operation === 'createConversation') return { conversationId: 'parallel', projectId: 'p' } as T;
    if (operation === 'updateCanvasTaskArea') { area = { ...area, ...options.body, revision: area.revision + 1 }; return structuredClone(area) as T; }
    if (operation === 'submitCanvasVisualAction') {
      requests.push(structuredClone(options.body));
      if (submitError) throw submitError;
      return { area, receipt: { runId: 'accepted', conversationId: options.body.conversationId, phase: 'accepted', outcome: null } } as T;
    }
    if (operation === 'resolveTargetRecovery') return await resolveRecovery(options.body) as T;
    if (operation === 'getRun') return structuredClone(currentRun) as T;
    if (operation === 'listCanvasTaskAreas') return { areas: [area] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    throw Error(`Unexpected API operation: ${operation}`);
  };
  return { c, requests, events, setError(value: unknown) { submitError = value; }, setRun(value: Run) { currentRun = value; area.runRefs = [value.runId]; c.state.runs = [value]; }, onRecovery(value: typeof resolveRecovery) { resolveRecovery = value; }, advance(areaDelta: number, scopeDelta: number) { area = { ...c.active!, revision: c.active!.revision + areaDelta }; c.state.areas = [area]; scopeRevision += scopeDelta; return { area: area.revision, scope: scopeRevision }; } };
}

// The repository uses SSR, with no DOM/test-renderer dependency. This narrow hook driver
// retains component state so actual event handlers can be exercised between SSR snapshots.
// It does not claim to emulate browser focus, layout, or native radio keyboard behavior.
function hooks(render: () => React.ReactNode) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  assert.ok(internals && 'H' in internals, 'Update the hook driver when upgrading React');
  const slots: any[] = []; let cursor = 0; let effects: Array<() => void> = [];
  const dispatcher = {
    useState(initial: any) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], (next: any) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
    useRef(initial: any) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useEffect(effect: () => void, deps?: unknown[]) { const i = cursor++; if (!slots[i] || !deps || deps.some((value, j) => !Object.is(value, slots[i][j]))) { slots[i] = deps; effects.push(effect); } },
    useSyncExternalStore(_subscribe: unknown, snapshot: () => unknown) { return snapshot(); },
  };
  return { render() { cursor = 0; effects = []; const previous = internals.H; try { internals.H = dispatcher; const tree = render(); for (const effect of effects) effect(); return tree; } finally { internals.H = previous; } } };
}
type Element = React.ReactElement<any>;
function nodes(tree: React.ReactNode, predicate: (node: Element) => boolean): Element[] {
  return Children.toArray(tree).flatMap(child => !isValidElement(child) ? [] : [...(predicate(child as Element) ? [child as Element] : []), ...nodes((child.props as any).children, predicate)]);
}
const text = (tree: React.ReactNode): string => Children.toArray(tree).map(child => isValidElement(child) ? text((child.props as any).children) : String(child)).join('');
function button(tree: React.ReactNode, label: string) { const found = nodes(tree, node => node.type === 'button' && (text(node.props.children) === label || node.props['aria-label'] === label)); assert.equal(found.length, 1, label); return found[0]!; }
function hint(c: DesignCanvasController, candidates = [candidate(0)]) { c.state.targetError = { a: { details: { currentTargets: candidates }, intent: 'original intent', mode: 'submit', target: target() } }; }
function cardHtml(c: DesignCanvasController, value: Run) {
  const element = TaskCardBody({ controller: c, run: value, devices: [], decisions: [] });
  // Same isolation as task-completion-ux.test.ts: workflow data is unrelated to this card state.
  return renderToStaticMarkup(cloneElement(element, {}, ...Children.toArray(element.props.children).filter(child => !isValidElement(child) || child.type !== WorkflowRunCardLine)));
}

test('5.10a F1 seeded errors stay inline only for target_not_observed, in both catch layers', async t => {
  const storage = globals(t), rng = random(0x510a);
  for (let i = 0; i < 36; i++) {
    const f = fixture(t), parallel = i < 6 ? i % 2 === 0 : rng(2) === 0, kind = i < 6 ? i % 3 : rng(3);
    const error = kind === 0 ? failure('target_not_observed', Array.from({ length: rng(2) * 8 }, (_, j) => candidate(j))) : kind === 1 ? failure('target_stale') : Error('network failed');
    f.setError(error); let reports = 0;
    const report = f.c.report.bind(f.c); f.c.report = value => { reports++; report(value); };
    const dock = hooks(() => DialogueDock({ controller: f.c, area: f.c.active!, ...(parallel ? { activeRun: run() } : {}) }));
    const tree = dock.render();
    if (parallel) nodes(tree, node => node.type === 'button' && node.props['aria-label'] === '插话')[0]!.props.onClick();
    else nodes(tree, node => node.type === 'textarea')[0]!.props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} });
    await settle();
    assert.equal(f.requests.length, 1);
    assert.equal(Boolean(f.c.state.targetError?.a), kind === 0);
    assert.equal(!f.c.state.error, kind === 0);
    assert.equal(reports, kind === 0 ? 0 : 2, 'controller and dock catches must both isolate target errors');
    assert.equal(nodes(dock.render(), node => node.type === 'textarea')[0]!.props.value, 'original intent', 'catch restores typed text');
    if (kind === 0) {
      assert.equal(f.c.state.targetError!.a!.mode, 'submit');
      assert.equal(storage.has('aimo.canvas.action.owner.p'), false, 'refused request must not remain queued');
      assert.equal(f.c.state.busy, false);
    }
    storage.clear();
  }
});

test('5.10b F2 seeded draft edits, blur, layout and external sync retain the hint; close/new send clear it', async t => {
  globals(t); const rng = random(0x510b), f = fixture(t); hint(f.c);
  const dock = hooks(() => DialogueDock({ controller: f.c, area: f.c.active! }));
  for (let i = 0; i < 40; i++) {
    const tree = dock.render(), textarea = nodes(tree, node => node.type === 'textarea')[0]!;
    switch (rng(4)) {
      case 0: textarea.props.onChange({ target: { value: `typed-${i}` } }); break;
      case 1: textarea.props.onBlur(); await settle(); break;
      case 2: assert.equal(nodes(tree, node => node.props.className === 'aimo-dock-layout-toggle').length, 0); break;
      case 3: await f.c.edit('a', area => ({ ...area, draft: { ...area.draft, intent: `external-${i}` } })); break;
    }
    assert.ok(f.c.state.targetError?.a, `seed 0x510b step ${i}`);
  }
  const inline = hooks(() => DockTargetError({ controller: f.c, areaId: 'a', compact: true }));
  button(inline.render(), recoveryText.close()).props.onClick(); assert.equal(f.c.state.targetError?.a, undefined);
  hint(f.c); f.setError(failure());
  const pending = f.c.submit('new ordinary send');
  assert.equal(f.c.state.targetError?.a, undefined, 'a new send clears the old hint before awaiting acceptance');
  await assert.rejects(pending); assert.equal(f.c.state.targetError?.a?.intent, 'new ordinary send');
  f.setError(undefined); await f.c.resendAfterTargetError('a'); assert.equal(f.c.state.targetError?.a, undefined);
});


test('5.10b F2 repeated Enter during a pending send does not duplicate it; catch restoration retains the hint', async t => {
  globals(t); const rng = random(0x510b2), f = fixture(t), gate = deferred();
  const request = f.c.api.request.bind(f.c.api);
  f.c.api.request = async (operation, options) => { if (operation === 'submitCanvasVisualAction') await gate.promise; return request(operation, options); };
  f.setError(failure());
  const dock = hooks(() => DialogueDock({ controller: f.c, area: f.c.active! }));
  const enter = () => nodes(dock.render(), node => node.type === 'textarea')[0]!.props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} });
  enter(); await settle();
  for (let i = 0, count = 2 + rng(10); i < count; i++) enter();
  gate.resolve(); await settle();
  assert.equal(f.requests.length, 1); assert.ok(f.c.state.targetError?.a);
  assert.equal(nodes(dock.render(), node => node.type === 'textarea')[0]!.props.value, 'original intent');
  assert.equal(f.c.state.error, undefined);
});

test('5.10c F3 seeded resends reuse the refused inputs with current revisions, mode and a fresh identity', async t => {
  globals(t); const rng = random(0x510c);
  for (let i = 0; i < 24; i++) {
    const f = fixture(t), parallel = i % 2 === 0;
    f.setError(failure());
    await assert.rejects(f.c[parallel ? 'submitParallel' : 'submit']('original intent', { selectedTarget: target() }));
    const before = f.requests[0]!;
    // Edits after the refusal must not leak into the resend: only the target, revisions and identity change.
    const artifactRef = { artifactId: `current-reference-${i}`, version: 1 };
    const modelViews: NonNullable<CanvasTaskArea['draft']['modelViews']> = [{ artifactRef, camera: { position: [3, 2, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 40, near: .01, far: 1000 }, meaning: 'visual_reference' }];
    await f.c.edit('a', area => ({ ...area, draft: { ...area.draft, preference: 'python', intent: 'edited after rejection', references: [{ cardId: 'current', artifactRef, pageId: 'page-1' } as CanvasTaskArea['draft']['references'][number]], modelViews } }));
    const revisions = f.advance(1 + rng(50), 1 + rng(50));
    const selected = i % 3 === 0 ? undefined : i % 3 === 1 ? target('replacement') : target();
    const method = parallel ? 'submitParallel' : 'submit', calls: unknown[] = [], original = f.c[method].bind(f.c);
    f.c[method] = async (intent, options) => { calls.push([intent, options]); await original(intent, options); };
    f.setError(undefined); await f.c.resendAfterTargetError('a', selected);
    const after = f.requests[1]!;
    assert.equal(f.requests.length, 2); assert.deepEqual(calls.map(call => [(call as unknown[])[0], ((call as unknown[])[1] as { selectedTarget?: unknown }).selectedTarget]), [['original intent', selected]]);
    assert.notEqual(after.clientRequestId, before.clientRequestId); assert.equal(after.intent.clientRequestId, after.clientRequestId);
    assert.equal(after.expectedAreaRevision, revisions.area + 1, 'submit persists the current draft before freezing');
    assert.equal(after.expectedWorkingSetRevision, revisions.scope);
    assert.equal(after.intent.intent, before.intent.intent); assert.deepEqual(after.intent.selectedTarget, selected);
    assert.equal(after.intent.preference, before.intent.preference);
    assert.deepEqual(after.intent.inputArtifactRefs, before.intent.inputArtifactRefs); assert.deepEqual(after.intent.modelViews, before.intent.modelViews);
    assert.notDeepEqual(after.intent.modelViews, modelViews);
    assert.equal(after.conversationId, parallel ? 'parallel' : 'c');
    assert.equal(f.c.state.targetError?.a, undefined);
  }
});

test('5.10 three inline actions, compact/radio choice, Escape, and accessible placement', async t => {
  globals(t);
  for (const compact of [true, false]) for (const action of ['refresh', 'select', 'without'] as const) {
    const f = fixture(t); hint(f.c);
    const calls: unknown[] = [], gate = deferred();
    f.c.refreshDocuments = async () => { calls.push('refresh'); await gate.promise; };
    f.c.resendAfterTargetError = async (areaId, selected) => { calls.push([areaId, selected]); };
    const panel = hooks(() => DockTargetError({ controller: f.c, areaId: 'a', compact }));
    if (action === 'refresh') {
      button(panel.render(), recoveryText.refreshAndRetry()).props.onClick(); assert.deepEqual(calls, ['refresh']);
      assert.ok(button(panel.render(), recoveryText.sendWithoutTarget()).props.disabled);
      gate.resolve(); await settle(); assert.deepEqual(calls, ['refresh', ['a', target()]]);
    } else if (action === 'without') {
      button(panel.render(), recoveryText.sendWithoutTarget()).props.onClick(); await settle(); assert.deepEqual(calls, [['a', undefined]]);
    } else {
      button(panel.render(), recoveryText.chooseCurrent()).props.onClick();
      const tree = panel.render();
      if (compact) nodes(tree, node => node.type === 'select')[0]!.props.onChange({ target: { value: '0' } });
      else { assert.equal(nodes(tree, node => node.props.role === 'radiogroup').length, 1); nodes(tree, node => node.type === 'input')[0]!.props.onChange(); }
      let stopped = false;
      (panel.render() as Element).props.onKeyDown({ key: 'Escape', stopPropagation() { stopped = true; } });
      assert.ok(stopped); assert.equal(nodes(panel.render(), node => node.type === 'select' || node.props.role === 'radiogroup').length, 0); assert.ok(f.c.state.targetError?.a);
      button(panel.render(), recoveryText.chooseCurrent()).props.onClick(); button(panel.render(), recoveryText.send()).props.onClick();
      await settle(); assert.deepEqual(calls, [['a', candidate(0).target]]);
    }
    const dock = hooks(() => DialogueDock({ controller: f.c, area: f.c.active!, activeRun: run() }));
    const tree = dock.render(), textarea = nodes(tree, node => node.type === 'textarea')[0]!;
    assert.equal(textarea.props['aria-describedby'], DOCK_TARGET_ERROR_ID);
    const children = Children.toArray((tree as Element).props.children) as Element[];
    assert.ok(children.some(node => node.props.className === 'aimo-dock-input-row' && nodes(node, value => value.type === 'textarea').length === 1));
    assert.ok(children.findIndex(node => node.type === DockTargetError) > children.findIndex(node => node.props.className === 'aimo-dock-input-row'));
    assert.equal(text(tree).includes(recoveryText.dockWaiting()), false, 'recovery progress lives on the intent card');
    const html = renderToStaticMarkup(h(DockTargetError, { controller: f.c, areaId: 'a', compact }));
    assert.match(html, /role="alert"/); assert.match(html, /id="aimo-dock-target-error"/); assert.doesNotMatch(html, /autofocus/i);
  }
});

test('5.10d F4 seeded history-only cards suppress continuation and target recovery suppresses generic messages', t => {
  globals(t); const f = fixture(t), rng = random(0x510d);
  for (let i = 0; i < 24; i++) {
    const value = run({ phase: 'terminal', outcome: 'blocked', targetRecovery: recovery({ status: 'history_only' }), blockers: [{ blockedBy: ['host', 'capability', 'quota', 'auth'][rng(4)], code: 'blocked', message: 'blocked', next: 'retry' }] as Run['blockers'], error: { code: `error-${rng(10)}`, message: 'failure' } as Run['error'] });
    const html = cardHtml(f.c, value); assert.doesNotMatch(html, /<button[^>]*>继续<\/button>/); assert.doesNotMatch(html, /历史原因/); assert.ok(renderToStaticMarkup(h(TaskCardLog, { controller: f.c, run: value, devices: [], decisions: [] })).includes(recoveryText.historyDone()));
    const baseline = cardHtml(f.c, { ...value, targetRecovery: undefined }); assert.match(baseline, /<button[^>]*>继续<\/button>/);
    const waiting = run({ recovery: { state: 'waiting', cause: 'target', attempt: rng(4), transportAttempts: 0, message: 'GENERIC_RECOVERY_SENTINEL' } });
    assert.doesNotMatch(cardHtml(f.c, waiting), /GENERIC_RECOVERY_SENTINEL/);
  }
});

test('5.10e F5 seeded conflicts refetch latest run and retry once; other failures stay in panel', async t => {
  globals(t); const rng = random(0x510e);
  for (let i = 0; i < 18; i++) {
    const f = fixture(t), mode = i % 3, action = (['select', 'refresh', 'history_only'] as const)[rng(3)]!;
    const old = run(), fresh = run({ revision: 2, targetRecovery: recovery({ revision: 10 + rng(100) }) });
    f.setRun(fresh); const bodies: any[] = [], gate = deferred();
    f.onRecovery(async body => { bodies.push(body); if (bodies.length === 1) { await gate.promise; throw failure(mode === 2 ? 'target_choice_invalid' : 'target_recovery_revision_conflict'); } if (mode === 1) throw failure('target_recovery_revision_conflict'); return fresh; });
    // A single candidate lets this test check every action button while the request is unresolved.
    old.targetRecovery!.candidates = [candidate(0)];
    const panel = hooks(() => TargetRecoveryPanel({ controller: f.c, run: old }));
    const label = action === 'select' ? recoveryText.useThis() : action === 'refresh' ? recoveryText.refresh() : recoveryText.viewRecordOnly();
    if (action === 'select') button(panel.render(), recoveryText.changeDocument()).props.onClick();
    button(panel.render(), label).props.onClick();
    assert.ok(nodes(panel.render(), node => node.type === 'button').every(node => node.props.disabled));
    gate.resolve(); await settle(); await settle();
    assert.equal(bodies.length, mode === 2 ? 1 : 2);
    assert.deepEqual(bodies[0], { action, expectedRevision: 2, ...(action === 'select' ? { target: candidate(0).target } : {}) });
    if (mode !== 2) {
      assert.equal(bodies[1].expectedRevision, fresh.targetRecovery!.revision);
      const first = f.events.indexOf('resolveTargetRecovery'), second = f.events.lastIndexOf('resolveTargetRecovery');
      assert.ok(f.events.slice(first + 1, second).includes('getRun'), 'latest run must be fetched before retry');
      assert.deepEqual({ ...bodies[1], expectedRevision: 2 }, bodies[0]);
    } else assert.ok(!f.events.includes('getRun'));
    const tree = panel.render();
    assert.equal(nodes(tree, node => node.props.role === 'alert').length, mode === 0 ? 0 : 1);
    assert.ok(nodes(tree, node => node.type === 'button').every(node => !node.props.disabled));
    assert.equal(f.c.state.error, undefined, 'recovery failures belong in the panel');
  }
});

test('5.10f F6 seeded valid candidate lists render safely, expand, and reflect both completeness flags', t => {
  globals(t); const f = fixture(t), rng = random(0x510f);
  for (let i = 0; i < 42; i++) {
    const count = i < 9 ? i : rng(9), truncated = i % 2 === 0, complete = i % 4 < 2;
    const candidates = Array.from({ length: count }, (_, j) => ({ ...candidate(j), documentName: [undefined, '', ' ', '<img src=x onerror="boom"> & '.repeat(20)][rng(4)], filePath: [undefined, '/models/fallback.3dm', 'D:\\models\\<draft>.3dm'][rng(3)] }));
    const value = run({ targetRecovery: recovery({ candidates, candidatesTruncated: truncated, discoveryComplete: complete }) });
    const panel = hooks(() => TargetRecoveryPanel({ controller: f.c, run: value }));
    let tree = panel.render(); assert.equal(nodes(tree, node => node.type === 'article').length, 0);
    if (count) { button(tree, recoveryText.changeDocument()).props.onClick(); tree = panel.render(); }
    assert.equal(nodes(tree, node => node.type === 'article').length, Math.min(count, 3));
    if (count > 3) { button(tree, recoveryText.showAll(Math.min(count, 8))).props.onClick(); tree = panel.render(); }
    assert.equal(nodes(tree, node => node.type === 'article').length, count);
    const html = renderToStaticMarkup(tree);
    assert.equal(text(tree).includes(recoveryText.truncated()), truncated);
    assert.equal(text(tree).includes(recoveryText.incomplete()), !complete);
    assert.doesNotMatch(html, /undefined|null|「」|<img/);
    for (const item of candidates) { assert.ok(candidateLabel(item).trim()); if (candidateLabel(item).includes('<')) assert.match(html, /&lt;/); }
    if (!count) assert.ok(text(tree).includes(recoveryText.closedOpenAndRefresh()));
  }
  assert.equal(documentLabel({ documentName: '  Named  ', filePath: '/ignored.3dm' }), 'Named');
  assert.equal(documentLabel({ filePath: 'D:\\models\\fallback.3dm' }), 'fallback.3dm');
  assert.match(documentLabel({ target: target('1234567890') }), /12345678/);
  for (const status of ['rebound', 'history_only'] as const) {
    const value = run({ targetRecovery: recovery({ status, candidates: [candidate(0)], resolvedTarget: candidate(0).target }) });
    const html = renderToStaticMarkup(h(TargetRecoveryPanel, { controller: f.c, run: value }));
    assert.match(html, /role="status"/); assert.doesNotMatch(html, /<button/);
    assert.ok(html.includes(status === 'history_only' ? recoveryText.historyDone() : 'Document 0'));
  }
});

test('5.10f F6 expanded lists cap arbitrary 0–20 candidate inputs at eight', t => {
  globals(t); const f = fixture(t), rng = random(0xf608);
  for (let i = 0; i < 40; i++) {
    const count = i === 0 ? 20 : rng(21), value = run({ targetRecovery: recovery({ candidates: Array.from({ length: count }, (_, j) => candidate(j)) }) });
    const panel = hooks(() => TargetRecoveryPanel({ controller: f.c, run: value }));
    let tree = panel.render(); if (count) { button(tree, recoveryText.changeDocument()).props.onClick(); tree = panel.render(); }
    if (count > 3) { button(tree, recoveryText.showAll(Math.min(count, 8))).props.onClick(); tree = panel.render(); }
    assert.equal(nodes(tree, node => node.type === 'article').length, Math.min(count, 8));
  }
});

test('5.10e F5 every panel button, including Show all, is disabled while busy', async t => {
  globals(t); const f = fixture(t), gate = deferred();
  f.c.resolveTargetRecovery = async () => gate.promise;
  const panel = hooks(() => TargetRecoveryPanel({ controller: f.c, run: run({ targetRecovery: recovery({ candidates: Array.from({ length: 4 }, (_, j) => candidate(j)) }) }) }));
  button(panel.render(), recoveryText.refresh()).props.onClick();
  try { assert.ok(nodes(panel.render(), node => node.type === 'button').every(node => node.props.disabled)); }
  finally { gate.resolve(); await settle(); }
});

test('document-lineage 6.6 the reopened original path is one click away, with facts for the user to judge', async t => {
  globals(t); const f = fixture(t);
  const original = { ...candidate(1), filePath: 'D:\\proj\\Wallacei.gh', match: 'same_path' as const, fileInfo: { size: 12, mtime: '2026-10-05T03:12:00.000Z' }, lastRecorded: { mtime: '2026-09-30T11:20:00.000Z', size: 10, source: 'aimo' as const }, lastSessionModified: true };
  const other = { ...candidate(2), match: 'other' as const };
  const chosen: unknown[] = [];
  f.c.resolveTargetRecovery = async (_run, action, target) => { chosen.push([action, target]); return run(); };
  const panel = hooks(() => TargetRecoveryPanel({ controller: f.c, run: run({ targetRecovery: recovery({ candidates: [original, other] }) }) }));
  let tree = panel.render(), shown = text(tree);
  assert.ok(shown.includes(recoveryText.samePathReopened())); assert.ok(shown.includes(recoveryText.unsavedLost()));
  assert.ok(shown.includes(recoveryText.source('aimo')));
  assert.doesNotMatch(shown, /已改动|changed since|不可用/, 'the panel states facts, never a judgement that the file changed');
  assert.equal(nodes(tree, node => node.type === 'article').length, 0, 'the list stays folded behind 换文档');
  button(tree, recoveryText.continue()).props.onClick(); await settle();
  assert.deepEqual(chosen, [['select', original.target]]);
  button(panel.render(), recoveryText.changeDocument()).props.onClick(); tree = panel.render();
  assert.equal(nodes(tree, node => node.type === 'article').length, 2);
  for (const label of [recoveryText.continue(), recoveryText.changeDocument(), recoveryText.refresh(), recoveryText.viewRecordOnly(), recoveryText.useThis()]) assert.ok([...label].length <= 4 || /[a-z]/i.test(label), label);
  const plain = renderToStaticMarkup(h(TargetRecoveryPanel, { controller: f.c, run: run({ targetRecovery: recovery({ candidates: [other] }) }) }));
  assert.ok(plain.includes(recoveryText.closedChooseOther())); assert.doesNotMatch(plain, new RegExp(`>${recoveryText.continue()}</button>`));
  assert.ok(plain.includes(`>${recoveryText.changeDocument()}</button>`), 'without the original path, 换文档 is the primary action');
  assert.ok(renderToStaticMarkup(h(TargetRecoveryPanel, { controller: f.c, run: run({ targetRecovery: recovery({ candidates: [] }) }) })).includes(recoveryText.closedOpenAndRefresh()));
});

test('document-lineage 6.6 a missing Rhino output is not described as a closed document', t => {
  globals(t); const f = fixture(t);
  const html = renderToStaticMarkup(h(TargetRecoveryPanel, { controller: f.c, run: run({ targetRecovery: recovery({ reason: 'rhino_output_not_ready', candidates: [{ ...candidate(1), match: 'other' }] }) }) }));
  assert.ok(html.includes(recoveryText.rhinoOutputUnavailable()));
  assert.doesNotMatch(html, new RegExp(recoveryText.closedChooseOther()));
});
