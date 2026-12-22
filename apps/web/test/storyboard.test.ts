// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { Children, createElement as h, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Artifact, CanvasTaskArea, Run } from '@aimo/contracts/web';
import { Storyboard, storyboardStatusSummary, missingStoryboardRuns, projectStoryboard, storyboardAdopted } from '../src/design-canvas/storyboard.js';
import { StageStripCard } from '../src/design-canvas/stage-strip-card.js';
import { projectTasks } from '../src/design-canvas/task-projection.js';
import { taskPanelState } from '../src/design-canvas/run-status.js';
import type { DesignCanvasController } from '../src/design-canvas/controller.js';

const now = '2026-10-14T12:00:00Z';
const area = (areaId: string, patch: Partial<CanvasTaskArea> = {}): CanvasTaskArea => ({ areaId, projectId: 'p', boardId: 'b', title: areaId, revision: 0, boardRevision: 0, runRefs: [], workflowRefs: [], discussionRefs: [], adoptedRefs: [], placements: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: now, updatedAt: now, ...patch });
const artifact = (artifactId: string, version = 1): Artifact => ({ artifactId, version, name: `${artifactId}-v${version}.png`, mediaType: 'image/png', availability: 'available', size: 1, createdAt: now, projectId: 'p', origin: 'generated' } as Artifact);
const run = (runId: string, patch: Partial<Run> = {}): Run => ({ runId, conversationId: 'c', phase: 'running', outcome: null, acceptedAt: now, revision: 0, eventCursor: 0, frozenInput: { clientRequestId: 'initial', intent: 'Study', boardId: 'b', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, frozenInputRefs: [], artifactRefs: [], executionSummaries: [], cancelSummary: { requested: false, modelStopped: false, executions: [] }, ...patch });
const elements = (tree: React.ReactNode): React.ReactElement<any>[] => Children.toArray(tree).flatMap(node => isValidElement(node) ? [node, ...elements((node.props as any).children)] : []);

/** Keep event handlers inspectable; effects stay browser-owned, as in rows.test.ts. */
function draw(controller: DesignCanvasController, onSelect: (id: string) => void, onClose = () => {}) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE, previous = internals.H;
  internals.H = { useRef: (value: unknown) => ({ current: value }), useCallback: (callback: unknown) => callback, useEffect() {}, useState: (value: unknown) => [value, () => {}] };
  try { return Storyboard({ controller, onSelect, onClose }); } finally { internals.H = previous; }
}

test('storyboard sorts every area by creation, including folded and empty areas, without mutating its sources', () => {
  const areas = [area('B', { collapsed: true, createdAt: '2026-10-14T13:00:00Z' }), area('A')];
  const before = structuredClone(areas), result = projectStoryboard(areas, [], []);
  assert.deepEqual(result.map(item => item.area.areaId), ['A', 'B']);
  assert.deepEqual(result.map(item => item.counts), [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0]], 'areas without runs have definitive zeros');
  assert.deepEqual(areas, before);
});

test('five counts use the same ledger projection and mapping as the task panel, scoped to the area', () => {
  const runs = [run('q', { phase: 'accepted' }), run('r'), run('w', { phase: 'waiting_input' }), run('v', { phase: 'terminal', outcome: 'blocked' }), run('e', { phase: 'terminal', outcome: 'failed' }), run('outside')];
  const first = area('A', { runRefs: ['q', 'r', 'w', 'v', 'e'] });
  const [result] = projectStoryboard([first], runs, []);
  assert.deepEqual(result!.counts, [1, 1, 1, 1, 1]);
  const tasks = projectTasks(runs.slice(0, 5));
  assert.deepEqual(result!.counts, ['queued', 'running', 'waiting', 'verification', 'ended'].map(state => tasks.filter(task => taskPanelState(task) === state).length));
});

test('adopted results keep exact versions and chain order, deduplicate, skip unknowns and stop at four', () => {
  const artifacts = [artifact('same', 2), artifact('same'), ...['b', 'c', 'd', 'e'].map(id => artifact(id))];
  const a = area('A', { adoptedRefs: ['missing', 'same', 'same', 'b', 'c', 'd', 'e'].map(artifactId => ({ artifactId, version: 1 })) });
  const before = structuredClone(a);
  assert.deepEqual(storyboardAdopted(a, artifacts).map(value => value.name), ['same-v1.png', 'b-v1.png', 'c-v1.png', 'd-v1.png']);
  assert.deepEqual(a, before);
  assert.deepEqual(storyboardAdopted(area('B'), artifacts), []);
});

test('the reused stage strip limits thumbnails and keeps decisions as labels with one navigation button', () => {
  const markup = renderToStaticMarkup(h(StageStripCard, { data: { title: 'A', kindText: '3 turns', adopted: ['a', 'b', 'c', 'd', 'e'].map(id => artifact(id)), decisions: ['Decision: A'], openLabel: 'Open A' } }));
  assert.equal((markup.match(/class="stage-strip-thumbnail"/g) ?? []).length, 4);
  assert.equal((markup.match(/<button/g) ?? []).length, 1);
  assert.match(markup, /stage-strip-decision/); assert.doesNotMatch(markup, /e-v1.png|Confirm|Override/);
  const empty = renderToStaticMarkup(h(StageStripCard, { data: { title: 'B' } }));
  assert.doesNotMatch(empty, /stage-strip-thumbnail|stage-strip-adopted|stage-strip-decision/);
});

test('storyboard uses real titles and turn counts, delegates selection, and rendering performs no writes', () => {
  const state = { areas: [area('A', { runRefs: ['r', 'r2', 'r3'], adoptedRefs: [{ artifactId: 'a', version: 1 }] }), area('B', { runRefs: ['r4'] })], runs: [], artifacts: [artifact('a')] };
  const before = structuredClone(state), selected: string[] = [];
  const controller = { state, previewUrl: async () => { throw Error('No download until mounted'); } } as unknown as DesignCanvasController;
  const tree = draw(controller, id => selected.push(id));
  const cards = elements(tree).filter(node => node.type === StageStripCard);
  assert.equal(cards.length, 2); assert.equal(cards[0]!.props.data.kindText, '3 轮'); assert.equal(cards[1]!.props.data.kindText, '1 轮');
  assert.equal(cards[0]!.props.data.adopted.length, 1); assert.equal(cards[1]!.props.data.adopted.length, 0);
  assert.equal(cards[1]!.props.data.decisions.length, 0);
  cards[1]!.props.data.open(); assert.deepEqual(selected, ['B']); assert.deepEqual(state, before);
});

test('Escape is owned by the overlay and does not propagate to canvas deselection', () => {
  let closed = 0, prevented = 0, stopped = 0;
  const tree = draw({ state: { areas: [], runs: [], artifacts: [] } } as unknown as DesignCanvasController, () => {}, () => closed++);
  tree.props.onKeyDown({ key: 'Escape', preventDefault: () => prevented++, stopPropagation: () => stopped++ });
  assert.equal(closed, 1); assert.equal(prevented, 1); assert.equal(stopped, 1);
  assert.match(renderToStaticMarkup(tree), /暂无任务区/);
});

test('areas whose runs fell outside the controller\'s latest 100 show a loading state, not zeros, and the lens reads a bounded set', () => {
  const ids = Array.from({ length: 120 }, (_, index) => `r${index}`);
  const old = area('old', { runRefs: ids.slice(0, 20), adoptedRefs: [{ artifactId: 'a', version: 1 }] }), recent = area('recent', { runRefs: ids.slice(20), createdAt: '2026-10-14T13:00:00Z' });
  const loaded = ids.slice(20).map(id => run(id, { phase: 'terminal', outcome: 'succeeded', taskActions: [] }));
  const [first, second] = projectStoryboard([old, recent], loaded, [artifact('a')]);
  assert.equal(first!.counts, undefined); assert.equal(first!.loaded, 0); assert.equal(first!.total, 20);
  assert.equal(second!.counts?.reduce((sum, value) => sum + value, 0), 100);
  assert.deepEqual(first!.decisions, ['决定 · 采用 1 项成果'], 'area-owned decisions stay; run-derived ones only from loaded runs');
  const missing = missingStoryboardRuns([old, recent], loaded);
  assert.deepEqual(new Set(missing), new Set(ids.slice(0, 20)));
  assert.equal(missingStoryboardRuns([old, recent], [], 50).length, 50);
  const controller = { state: { areas: [old, recent], runs: loaded, artifacts: [artifact('a')] }, previewUrl: async () => '' } as unknown as DesignCanvasController;
  const cards = elements(draw(controller, () => {})).filter(node => node.type === StageStripCard);
  assert.deepEqual(cards[0]!.props.data.details, ['状态读取中 · 已载入 0/20 轮']); assert.equal(cards[0]!.props.data.kindText, '20 轮');
  assert.match(cards[1]!.props.data.details[0], /已结束 100/);
  const partial = projectStoryboard([old], [run('r0')], [])[0]!;
  assert.equal(partial.counts, undefined); assert.equal(partial.loaded, 1);
});

test('each area strip counts its anchors as confirmed / needs review / tension, from contents already read', () => {
  const anchorFile = (id: string) => ({ ...artifact(id), name: `${id}.anchor.json`, mediaType: 'application/vnd.aimo.anchor+json', kind: 'json', origin: 'uploaded' } as Artifact);
  const evidence = (id: string) => [{ kind: 'artifact' as const, artifactRef: { artifactId: id, version: 1 } }];
  const anchor = (anchorId: string, basis: string, value: number) => ({ schemaVersion: 'aimo/anchor-entity/v1', anchorId, title: anchorId, kind: 'metric', target: { type: 'rhino.objectCount', query: { names: ['door'] } },
    constraint: { operator: 'gte', value: 2.4, unit: 'm', sourceRefs: evidence(basis) },
    state: { status: 'observed', value, unit: 'm', observedAt: now, sourceRunId: 'observer', sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: evidence(basis), error: null },
    projection: null, assetRefs: [], shared: [], parentAnchorRef: null, authors: [{ kind: 'human', principalId: 'u', at: now }] }) as any;
  const ids = ['s1', 's2', 's3', 's4', 's5', 'stale', 'tense'];
  const placements = ids.map(id => ({ placementId: `p-${id}`, resourceRef: { kind: 'artifact', resourceId: id, version: 1, pageId: 'page-1' }, position: { x: 0, y: 0 }, width: 300, height: 200, collapsed: false, locked: false })) as CanvasTaskArea['placements'];
  const a = area('A', { runRefs: ['r'], placements }), b = area('B', { createdAt: '2026-10-14T13:00:00Z' });
  const artifacts = [...ids.map(anchorFile), artifact('model'), { ...artifact('model-b'), parentRefs: [{ artifactId: 'model', version: 1 }] } as Artifact];
  const runs = [run('r', { phase: 'terminal', outcome: 'succeeded', artifactRefs: [{ artifactId: 'model-b', version: 1 }] })];
  const contents = new Map(ids.map(id => [JSON.stringify([id, 1]), anchor(id, id === 'stale' ? 'model' : 'brief', id === 'tense' ? 1 : 3)]));
  const [first, second] = projectStoryboard([a, b], runs, artifacts, contents);
  assert.deepEqual(first!.anchorCounts, { confirmed: 5, stale: 1, tension: 1 });
  assert.deepEqual(second!.anchorCounts, { confirmed: 0, stale: 0, tension: 0 });
  // Fewer contents read so far give smaller counts, never different categories: counts only grow while reading.
  const partial = projectStoryboard([a], runs, artifacts, new Map([...contents].slice(0, 3)))[0]!.anchorCounts;
  assert.ok(partial.confirmed <= 5 && partial.stale <= 1 && partial.tension <= 1);
  const state = { areas: [a, b], runs, artifacts };
  const tree = draw({ state, previewUrl: async () => { throw Error('unused'); } } as unknown as DesignCanvasController, () => {});
  const strips = elements(tree).filter(node => node.type === StageStripCard);
  assert.deepEqual(strips[0]!.props.data.details, ['已结束 1'], 'without contents no anchor line is guessed');
  const withAnchors = elements(Storyboard_({ controller: { state, previewUrl: async () => '' } as unknown as DesignCanvasController, contents })).filter(node => node.type === StageStripCard);
  assert.equal(withAnchors[0]!.props.data.details[1], '已确认 5 · 待复核 1 · 有张力 1');
  assert.equal(withAnchors[1]!.props.data.details.length, 1);
});

function Storyboard_({ controller, contents }: { controller: DesignCanvasController; contents: ReadonlyMap<string, unknown> }) {
  const internals = (React as any).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE, previous = internals.H;
  internals.H = { useRef: (value: unknown) => ({ current: value }), useCallback: (callback: unknown) => callback, useEffect() {}, useState: (value: unknown) => [value, () => {}] };
  try { return Storyboard({ controller, onSelect() {}, onClose() {}, anchors: contents as any }); } finally { internals.H = previous; }
}


test('storyboard summaries prioritize decisions and omit zero counters', () => {
  assert.equal(storyboardStatusSummary([0, 0, 0, 0, 0]), '尚未开始任务');
  assert.equal(storyboardStatusSummary([0, 0, 0, 0, 7]), '已结束 7');
  assert.equal(storyboardStatusSummary([1, 2, 3, 4, 5]), '等待你 3 · 待核验 4 · 进行中 2 · 排队 1 · 已结束 5');
});
