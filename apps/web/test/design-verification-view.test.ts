// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DesignVerificationProjection } from '@aimo/contracts/web';
import type { ApiClient } from '../src/api.js';
import { DesignVerificationStore } from '../src/design-canvas/design-verification-store.js';
import { DesignBasisPanel, verificationSummary } from '../src/design-canvas/design-basis-panel.js';
const projection = (): DesignVerificationProjection => ({ scope: { projectId: 'p', sourceDigest: 'd' }, generatedAt: new Date().toISOString(), coverage: 'complete', readiness: 'unresolved', issues: [], criteria: [{ criterionId: 'far', requirementId: 'density', importance: 'required', definitionDigest: 'd', source: { path: 'openspec/specs/site/spec.md', line: 1 }, targets: [{ projectId: 'p', resourceId: 'model', version: '1' }], method: { kind: 'numeric', metric: 'far', unit: 'ratio', comparator: '<=', threshold: 3.5, tolerance: 0, aggregation: 'ratio' } }], evaluations: [{ criterionId: 'far', definitionDigest: 'd', dependencyFingerprint: 'f', verdict: 'violated', reasonCode: 'threshold_exceeded', evidenceRefs: ['run:r1'], evaluatedAt: new Date().toISOString(), observed: 3.6, expected: 3.5, unit: 'ratio', nextAction: '降低建筑面积并重测' }], counts: { required: { satisfied: 0, violated: 1, unknown: 0, stale: 0 }, advisory: { satisfied: 0, violated: 0, unknown: 0, stale: 0 } } });
test('basis explains actual failing evidence and deduplicates repeated target placements', () => {
  const p = projection();
  assert.equal(verificationSummary(p, ['model', 'model']), '满足 0 · 不满足 1 · 未知 0 · 已过期 0');
  const html = renderToStaticMarkup(React.createElement(DesignBasisPanel, { view: { projection: p, refreshing: false, reconciled: true }, onRefresh() {} }));
  for (const text of ['不满足', '3.6', '3.5', 'run:r1', '降低建筑面积并重测']) assert.ok(html.includes(text));
});
test('read failure preserves historical results and removes current readiness', async () => {
  let fail = false;
  const store = new DesignVerificationStore({ request: async () => { if (fail) throw new Error('offline'); return projection(); } } as unknown as ApiClient, 'p');
  await store.refresh(); assert.equal(store.state.reconciled, true);
  fail = true; await store.refresh();
  assert.equal(store.state.reconciled, false); assert.equal(store.state.projection?.evaluations[0]?.verdict, 'violated'); assert.equal(store.state.error, 'offline'); store.dispose();
});
test('overlapping reads coalesce and scope mismatches cannot replace history', async () => {
  let resolve!: (value: DesignVerificationProjection) => void, calls = 0;
  const store = new DesignVerificationStore({ request: () => { calls++; return new Promise<DesignVerificationProjection>(r => { resolve = r; }); } } as unknown as ApiClient, 'p');
  const first = store.refresh(); void store.refresh(); void store.refresh(); assert.equal(calls, 1);
  resolve(projection()); await first; assert.equal(calls, 2); assert.equal(store.state.reconciled, false);
  resolve({ ...projection(), scope: { projectId: 'other', sourceDigest: 'x' } }); await new Promise(r => setImmediate(r));
  assert.equal(store.state.projection?.scope.projectId, 'p'); assert.equal(store.state.reconciled, false); store.dispose();
});
test('live observation expiry invalidates history without background host or source polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  let calls = 0;
  const p = projection(); p.evaluations[0]!.freshUntil = new Date(130000).toISOString();
  const store = new DesignVerificationStore({ request: async () => { calls++; return p; } } as unknown as ApiClient, 'p');
  await store.refresh(); store.setActive(false);
  t.mock.timers.tick(30001);
  assert.equal(store.state.reconciled, false); assert.equal(calls, 1); assert.equal(store.state.projection?.evaluations[0]!.verdict, 'stale');
  store.dispose();
});
test('unknown and review conditions do not inherit success from a task or link', () => {
  const p = projection();
  p.criteria[0]!.method = { kind: 'review', acceptanceMethod: 'courtyard retained', obligationId: 'courtyard' };
  p.evaluations = []; p.coverage = 'undefined';
  const html = renderToStaticMarkup(React.createElement(DesignBasisPanel, { view: { projection: p, refreshing: false, reconciled: true }, onRefresh() {} }));
  assert.ok(html.includes('未知')); assert.ok(html.includes('审查（非测量）')); assert.ok(html.includes('部分要求尚无检查定义')); assert.ok(html.includes('补充定义、绑定与证据'));
});
test('storyboard ordering changes only local narrative edits', async () => {
  const { reorderStory } = await import('../src/design-canvas/design-storyboard-panel.js');
  const draft = [{ chapterId: 'a', caption: 'Why', status: 'draft' as const }, { chapterId: 'b', caption: 'Result', status: 'confirmed' as const }];
  const next = reorderStory(draft, 1, -1);
  assert.deepEqual(draft.map(value => value.chapterId), ['a', 'b']); assert.deepEqual(next.map(value => value.chapterId), ['b', 'a']); assert.equal(next[0], draft[1]);
});
test('visible reconciliation runs every 30 seconds and event bursts refresh within two seconds; blur stops polling', async t => {
  const { attachVerificationRefresh } = await import('../src/design-canvas/use-design-verification.js');
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 100000 });
  let calls = 0, notify = () => {};
  const controller = { state: { runs: [], resources: [], graphRelations: [], artifacts: [] }, subscribe: (listener: () => void) => { notify = listener; return () => {}; } };
  const doc = Object.assign(new EventTarget(), { hasFocus: () => true, visibilityState: 'visible' }), win = new EventTarget();
  const store = new DesignVerificationStore({ request: async () => { calls++; return projection(); } } as unknown as ApiClient, 'p');
  const stop = attachVerificationRefresh(controller as unknown as Parameters<typeof attachVerificationRefresh>[0], store, doc as unknown as Document, win as unknown as Window);
  const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  await settle(); assert.equal(calls, 1);
  controller.state = { ...controller.state, runs: [] }; notify(); notify(); t.mock.timers.tick(251); await settle(); assert.equal(calls, 2);
  t.mock.timers.tick(30000); await settle(); assert.equal(calls, 3);
  win.dispatchEvent(new Event('blur')); t.mock.timers.tick(60000); await settle(); assert.equal(calls, 3);
  win.dispatchEvent(new Event('focus')); await settle(); assert.equal(calls, 4); stop();
});
test('readiness needs reconciled coverage and current observations, never empty inference', async () => {
  const { currentVerificationReady } = await import('../src/design-canvas/design-verification-store.js');
  const p = projection(); p.readiness = 'ready'; p.evaluations = [];
  const view = { projection: p, refreshing: false, reconciled: true };
  assert.equal(currentVerificationReady({ refreshing: false, reconciled: true }), false);
  assert.equal(currentVerificationReady(view), true);
  assert.equal(currentVerificationReady({ ...view, reconciled: false }), false);
  p.coverage = 'undefined'; assert.equal(currentVerificationReady(view), false);
  p.coverage = 'complete'; p.evaluations = projection().evaluations; p.evaluations[0]!.freshUntil = new Date(0).toISOString();
  assert.equal(currentVerificationReady(view), false);
});
test('unstructured qualitative requirements remain readable without becoming passing criteria', () => {
  const p = projection(); p.criteria = []; p.evaluations = []; p.coverage = 'undefined';
  p.requirements = [{ requirementId: 'courtyard', title: '保留庭院', text: '庭院应保持宁静，审查方法待明确。', source: { path: 'openspec/specs/site/spec.md', line: 7 }, coverage: 'undefined', criterionIds: [] }];
  const html = renderToStaticMarkup(React.createElement(DesignBasisPanel, { view: { projection: p, refreshing: false, reconciled: true }, onRefresh() {} }));
  assert.ok(html.includes('保留庭院')); assert.ok(html.includes('庭院应保持宁静')); assert.ok(html.includes('未定义检查条件 / 定性要求'));
});
test('container target aggregation handles duplicate placements and cycles without counting facts twice', async () => {
  const { verificationTargets } = await import('../src/design-canvas/design-verification-targets.js');
  const placements = [
    { placementId: 'group', resourceRef: { kind: 'group', resourceId: 'g' }, parentPlacementId: 'child' },
    { placementId: 'child', resourceRef: { kind: 'resource', resourceId: 'model' }, parentPlacementId: 'group' },
    { placementId: 'copy', resourceRef: { kind: 'resource', resourceId: 'model' }, parentPlacementId: 'group' },
  ] as unknown as Parameters<typeof verificationTargets>[1];
  assert.deepEqual(verificationTargets(['group', 'copy'], placements, [], []), ['model']);
});
test('manual presentation retains failed evidence and partial coverage while changing reading emphasis', () => {
  const p = projection(); p.coverage = 'undefined';
  const html = renderToStaticMarkup(React.createElement(DesignBasisPanel, { mode: 'present', view: { projection: p, refreshing: false, reconciled: true }, onRefresh() {} }));
  for (const text of ['成果视图', '不满足', '3.6', '部分要求尚无检查定义', '降低建筑面积并重测']) assert.ok(html.includes(text));
});

test('expired live pass becomes stale across shared summaries even when refresh fails; static evidence remains satisfied', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const p = projection(); p.readiness = 'ready';
  p.evaluations[0]!.verdict = 'satisfied'; p.evaluations[0]!.freshUntil = new Date(130000).toISOString();
  p.criteria.push({ ...p.criteria[0]!, criterionId: 'static' });
  p.evaluations.push({ ...p.evaluations[0]!, criterionId: 'static', freshUntil: undefined });
  p.counts.required = { satisfied: 2, violated: 0, unknown: 0, stale: 0 };
  let calls = 0;
  const store = new DesignVerificationStore({ request: async () => { if (++calls > 1) throw new Error('offline'); return p; } } as unknown as ApiClient, 'p');
  await store.refresh(); t.mock.timers.tick(30001);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  const current = store.state.projection!;
  assert.equal(store.state.error, 'offline'); assert.equal(current.evaluations[0]!.verdict, 'stale'); assert.equal(current.evaluations[0]!.reasonCode, 'observation_expired');
  assert.equal(current.evaluations[1]!.verdict, 'satisfied'); assert.equal(current.readiness, 'unresolved');
  assert.deepEqual(current.counts.required, { satisfied: 1, violated: 0, unknown: 0, stale: 1 });
  assert.equal(verificationSummary(current), '满足 1 · 不满足 0 · 未知 0 · 已过期 1');
  const html = renderToStaticMarkup(React.createElement(DesignBasisPanel, { view: store.state, onRefresh() {} }));
  assert.ok(html.includes('is-stale')); assert.ok(html.includes('宿主观测已过期'));
  assert.equal(p.evaluations[0]!.verdict, 'satisfied', 'immutable server observation is not mutated');
  store.dispose();
});
