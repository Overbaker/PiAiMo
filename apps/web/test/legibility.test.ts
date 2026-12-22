// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { CanvasPlacement, CanvasTaskArea, Run } from '@aimo/contracts/web';
import { BODY_CLAMP, BODY_MIN, BUCKET_EDGES, LABEL_MIN, LEGIBILITY_CLASSES, LEGIBILITY_HIDDEN_SELECTOR, LEGIBILITY_HYSTERESIS, MERGE_W, bodyZoom, cardBodySize, cardLegibility, mergeZoom, sizeBucket, surfaceClasses } from '../src/design-canvas/legibility.js';
import { zoomLevel, type ZoomLevel } from '../src/design-canvas/run-status.js';
import { projectRows } from '../src/design-canvas/layout.js';

const css = readFileSync(new URL('../public/design-canvas.css', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../src/design-canvas/layout.ts', import.meta.url), 'utf8');

test('three constants, three width buckets, thresholds derived from the card body clamp', () => {
  assert.deepEqual([BODY_MIN, LABEL_MIN, MERGE_W, LEGIBILITY_HYSTERESIS], [9, 12, 96, 0.01]);
  assert.deepEqual([sizeBucket(340), sizeBucket(449), sizeBucket(450), sizeBucket(666), sizeBucket(667), sizeBucket(750), sizeBucket(undefined)], ['s', 's', 'm', 'm', 'l', 'l', 's']);
  assert.equal(cardBodySize(300), 12); assert.equal(cardBodySize(750), 14);
  assert.ok(Math.abs(bodyZoom.s - .75) < 1e-9 && Math.abs(bodyZoom.l - 9 / 14) < 1e-9 && bodyZoom.m < bodyZoom.s && bodyZoom.l < bodyZoom.m);
  assert.ok(mergeZoom.l < mergeZoom.m && mergeZoom.m < mergeZoom.s && mergeZoom.s < bodyZoom.l, 'every bucket hides its body before it merges');
  assert.deepEqual(LEGIBILITY_CLASSES, ['body-s', 'merge-s', 'body-m', 'merge-m', 'body-l', 'merge-l']);
});

test('CSS contract: bucket edges and thresholds follow the card body clamp in design-canvas.css', () => {
  const clamp = css.match(/--card-body-size:clamp\((\d+)px, (\d+)px \+ (\.\d+)cqi, (\d+)px\)/);
  assert.ok(clamp, 'the body clamp is the one source of card text size');
  assert.deepEqual(clamp.slice(1).map(Number), [BODY_CLAMP.min, BODY_CLAMP.base, BODY_CLAMP.perWidth * 100, BODY_CLAMP.max]);
  // The l edge is where the clamp reaches its cap: (14 - 10) / .6 cqi ≈ 666.7 px.
  assert.equal(Math.ceil((BODY_CLAMP.max - BODY_CLAMP.base) / BODY_CLAMP.perWidth), BUCKET_EDGES.l);
  assert.equal(cardBodySize(BUCKET_EDGES.l), BODY_CLAMP.max);
});

test('a large card degrades later than a small one; settled rows merge last, unsettled rows never merge', () => {
  assert.equal(cardLegibility(750, .7), 'full'); assert.equal(cardLegibility(360, .7), 'title');
  assert.equal(cardLegibility(750, .2), 'title'); assert.equal(cardLegibility(360, .2), 'merge');
  assert.equal(cardLegibility(360, .2, false), 'title');
  assert.equal(cardLegibility(750, .1), 'merge');
  // Every state keeps 12 screen px of title possible: at the merge threshold the card is MERGE_W wide on screen.
  assert.ok(Math.abs(340 * mergeZoom.s - MERGE_W) < 1e-9 && Math.abs(BUCKET_EDGES.l * mergeZoom.l - MERGE_W) < 1e-9);
});

test('surface classes cross with hysteresis and do not flicker on a threshold', () => {
  assert.deepEqual([...surfaceClasses(1)].sort(), ['body-l', 'body-m', 'body-s']);
  assert.deepEqual([...surfaceClasses(.05)].sort(), ['merge-l', 'merge-m', 'merge-s']);
  let classes = surfaceClasses(1);
  classes = surfaceClasses(bodyZoom.s - .005, classes); assert.ok(classes.has('body-s'), 'still inside the hysteresis');
  classes = surfaceClasses(bodyZoom.s - .02, classes); assert.ok(!classes.has('body-s'));
  classes = surfaceClasses(bodyZoom.s + .005, classes); assert.ok(!classes.has('body-s'), 'returning needs the full hysteresis');
  classes = surfaceClasses(bodyZoom.s + .02, classes); assert.ok(classes.has('body-s'));
  classes = surfaceClasses(mergeZoom.s - .005, classes); assert.ok(!classes.has('merge-s'));
  classes = surfaceClasses(mergeZoom.s - .02, classes); assert.ok(classes.has('merge-s'));
  classes = surfaceClasses(mergeZoom.s + .005, classes); assert.ok(classes.has('merge-s'), 'stays merged inside the hysteresis');
  classes = surfaceClasses(mergeZoom.s + .02, classes); assert.ok(!classes.has('merge-s'));
});

test('CSS contract: legibility is paint only, labels counter-scale within their bands, collapsed cards excluded', () => {
  const rules = css.split('\n').filter(line => /\.body-[sml]\b|\.merge-[sml]\b/.test(line));
  assert.ok(rules.length >= 3);
  for (const rule of rules.filter(line => !/is-stage-member|stage-strip-node\.row-/.test(line))) {
    assert.doesNotMatch(rule, /display:\s*none|max-height|height:/, rule);
  }
  // Stage members and strips switch at node level (positions come from projectRows, not from the card's content).
  assert.match(css, /\.design-flow-surface\.merge-s \.react-flow__node\.is-stage-member\.row-s/);
  assert.match(css, /\.design-flow-surface\.merge-l \.react-flow__node\.stage-strip-node\.row-l/);
  assert.match(css, /\.design-flow-surface:not\(\.body-s\) \.size-s :is\(\.design-card-body:not\(:has\(\.visual-preview, \.card-model-preview, \.design-anchor-card\)\), \.design-resource-placeholder small, \.card-detail, \.design-task-action, \.task-card-progress, \.design-card-actions\)(, .*)? \{ visibility:hidden; \}$/m);
  assert.match(css, /\.size-l \.design-resource-card:not\(\.is-collapsed\) \.card-title \{ font-size:clamp\(var\(--card-title-size\), 12px \/ var\(--zoom, 1\), 12cqi\); \}/);
  assert.match(css, /\.stage-strip-node \.stage-strip-goal \{ max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:clamp\(18px, 12px \/ var\(--zoom, 1\), 60cqh\); \}/);
  assert.match(css, /\.row-fold-strip \.stage-strip-goal \{ font-size: clamp\(18px, 12px \/ var\(--zoom, 1\), 45px\); \}/);
  assert.match(css, /\.design-group-title strong \{ font-size:clamp\(13px, 12px \/ var\(--zoom, 1\), 28px\); line-height:1; \}/);
  // The old tiers no longer hide card content.
  assert.doesNotMatch(css, /\.zoom-(overview|preview) (\.design-card-body|\.card-detail|\.design-task-action|\.react-flow__node\.(stage-strip-node|is-stage-member))/);
  assert.equal(LEGIBILITY_HIDDEN_SELECTOR, '.design-flow-surface:not(.body-s) .size-s, .design-flow-surface:not(.body-m) .size-m, .design-flow-surface:not(.body-l) .size-l');
});

const now = '2026-10-15T08:00:00Z';
const run = (runId: string, deliverables: string[]): Run => ({ runId, conversationId: 'one', phase: 'terminal', outcome: 'succeeded', acceptedAt: now, revision: 0, eventCursor: 0,
  frozenInput: { clientRequestId: runId, intent: 'Make a facade', boardId: 'b', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] },
  frozenInputRefs: [], artifactRefs: deliverables.map(artifactId => ({ artifactId, version: 1 })), deliverableRefs: deliverables.map(artifactId => ({ artifactId, version: 1 })), executionSummaries: [], cancelSummary: { requested: false, modelStopped: false, executions: [] } } as Run);
const card = (id: string, resourceId: string, kind: CanvasPlacement['resourceRef']['kind'], width = 340, height = 250, parentPlacementId?: string): CanvasPlacement =>
  ({ placementId: id, resourceRef: { kind, resourceId, ...(kind === 'artifact' ? { version: 1 } : {}) }, position: { x: 0, y: 0 }, width, height, collapsed: false, locked: false, ...(parentPlacementId ? { parentPlacementId } : {}) });

test('placements and heights are identical at zoom 0.1, 0.5 and 1 (legibility never reaches layout)', () => {
  const placements = [card('t1', 'r1', 'task'), card('a1', 'a1', 'artifact', 750, 420), card('a2', 'a2', 'artifact'), card('t2', 'r2', 'task'), card('a3', 'a3', 'artifact', 500, 300),
    card('g', 'g', 'group', 900, 600), card('n', 'n', 'note', 340, 200, 'g')];
  const area: CanvasTaskArea = { areaId: 'a', projectId: 'p', boardId: 'b', title: 'A', revision: 0, boardRevision: 0, runRefs: ['r1', 'r2'], workflowRefs: [], discussionRefs: ['one'], adoptedRefs: [], placements, viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: now, updatedAt: now } as CanvasTaskArea;
  const runs = [run('r1', ['a1', 'a2']), run('r2', ['a3'])];
  // Natural content heights do not depend on zoom: legibility changes visibility and title size only, and fitting
  // pauses while a card's title is enlarged (FIT_PAUSED_SELECTOR) or an anchor tier changes the content.
  const natural = new Map([['t1', 180], ['a1', 380], ['a2', 260], ['t2', 200], ['a3', 290], ['n', 150]]);
  let classes = surfaceClasses(1); let tier: ZoomLevel = 'detail';
  const fit: Record<string, number> = {};
  const pipeline = (zoom: number) => {
    classes = surfaceClasses(zoom, classes); tier = zoomLevel(zoom, tier);
    for (const value of placements) {
      const paused = tier !== 'detail' || !classes.has(`body-${sizeBucket(value.width)}`);
      if (!paused && natural.has(value.placementId)) fit[value.placementId] = natural.get(value.placementId)!;
    }
    const heights = new Map(Object.entries(fit));
    const projection = projectRows(area, runs, [], new Set(), { heights });
    return JSON.stringify({ placements: projection.placements.map(value => [value.placementId, value.position, value.width, value.height]), slots: projection.slots.map(slot => [slot.id, slot.position, slot.width, slot.height]), heights: [...heights].sort() });
  };
  const baseline = pipeline(1);
  for (const zoom of [.5, .1, 1, .1, .5, 1, .5, .1]) assert.equal(pipeline(zoom), baseline, `zoom ${zoom}`);
  // The row projection takes no zoom input at all.
  const options = layout.slice(layout.indexOf('export interface RowProjectionOptions'), layout.indexOf('export function projectRows'));
  assert.doesNotMatch(options, /zoom/i);
  assert.doesNotMatch(layout.slice(layout.indexOf('export function projectRows')).split('\n')[0]!, /zoom/i);
});
