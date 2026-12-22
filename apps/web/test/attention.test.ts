// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Artifact, ArtifactRef, CanvasTaskArea, DesignResource, Run } from '@aimo/contracts/web';
import { anchorDependencies, archiveGroups, areaAnchorCounts, attentionLevels, intentLead, staleAnchors, staleReasonText, type AttentionInput, type AttentionRow, type StaleInput } from '../src/design-canvas/attention.js';
import type { AnchorV1, AnchorSourceRef } from '../src/design-canvas/anchor-model.js';

// Fixtures follow production facts: every artifact is version 1 and lineage lives only in parentRefs.
const ref = (artifactId: string): ArtifactRef => ({ artifactId, version: 1 });
const art = (id: string, patch: Partial<Artifact> = {}): Artifact => ({ artifactId: id, version: 1, projectId: 'p', name: `${id}.png`, mediaType: 'image/png', kind: 'image', size: 1, contentHash: 'h', availability: 'available', origin: 'generated', previewRefs: [], parentRefs: [], createdAt: '2026-10-14T00:00:00Z', ...patch } as Artifact);
const run = (runId: string, outputs: string[] = [], patch: Partial<Run> = {}): Run => ({ runId, conversationId: 'c', phase: 'terminal', outcome: 'succeeded', acceptedAt: '2026-10-14T00:00:00Z', revision: 0, eventCursor: 0, frozenInput: { clientRequestId: runId, intent: `Intent ${runId}. More detail`, boardId: 'b', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, frozenInputRefs: [], artifactRefs: outputs.map(ref), executionSummaries: [], cancelSummary: { requested: false, modelStopped: false, executions: [] }, ...patch } as Run);
const artifactSource = (id: string): AnchorSourceRef => ({ kind: 'artifact', artifactRef: ref(id) });
const resourceSource = (resourceId: string, contentVersion: string): AnchorSourceRef => ({ kind: 'resource', resourceRef: { resourceId, contentVersion } });
/** No timestamps at all: observedAt is null-free only because the schema requires it, never because it is compared. */
function anchor(anchorId: string, evidence: AnchorSourceRef[], patch: Partial<AnchorV1> = {}, value = 2.6): AnchorV1 {
  return { schemaVersion: 'aimo/anchor-entity/v1', anchorId, title: anchorId, kind: 'metric', target: { type: 'rhino.objectCount', query: { names: ['door'] } },
    constraint: { operator: 'gte', value: 2.4, unit: 'm', sourceRefs: evidence.slice(0, 1).length ? evidence.slice(0, 1) : [resourceSource('brief', 'v')] },
    state: { status: 'observed', value, unit: 'm', observedAt: 'x', sourceRunId: 'r-observe', sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: evidence, error: null },
    projection: null, assetRefs: [], shared: [], parentAnchorRef: null, authors: [{ kind: 'human', principalId: 'u', at: 'x' }], ...patch } as AnchorV1;
}
const input = (anchors: Record<string, AnchorV1>, runs: Run[], artifacts: Artifact[], resources: Pick<DesignResource, 'resourceId' | 'contentVersion'>[] = [], runRefs = runs.map(value => value.runId)): StaleInput => ({ anchors: new Map(Object.entries(anchors)), runRefs, runs, artifacts, resources });

test('an old confirmed anchor is replaced by a descendant result of a much later turn', () => {
  const runs = Array.from({ length: 80 }, (_, index) => run(`r${index + 1}`, index === 79 ? ['model-b'] : [`other-${index}`]));
  const artifacts = [art('model'), art('model-b', { parentRefs: [ref('model')], sourceRunId: 'r80' }), ...runs.slice(0, 79).map((_, index) => art(`other-${index}`))];
  const stale = staleAnchors(input({ width: anchor('width', [artifactSource('model')]) }, runs, artifacts));
  assert.deepEqual(stale.get('width'), { reason: 'artifact', byRunId: 'r80', ref: ref('model'), descendant: ref('model-b') });
  assert.equal(staleReasonText(stale.get('width')!, runs.map(value => value.runId), runs), '依据已变 · 第 80 轮〈Intent r80〉');
});

test('a host document whose content version moved on makes the anchor need review', () => {
  const stale = staleAnchors(input({ a: anchor('a', [resourceSource('doc', 'generation:4')]) }, [], [], [{ resourceId: 'doc', contentVersion: 'generation:5' }]));
  assert.deepEqual(stale.get('a'), { reason: 'resource', resourceId: 'doc' });
  assert.equal(staleReasonText(stale.get('a')!, [], []), '依据已变 · 宿主文档已更新');
  // Same version, or an unknown current version, stays quiet.
  assert.equal(staleAnchors(input({ a: anchor('a', [resourceSource('doc', 'generation:5')]) }, [], [], [{ resourceId: 'doc', contentVersion: 'generation:5' }])).size, 0);
  assert.equal(staleAnchors(input({ a: anchor('a', [resourceSource('doc', 'generation:4')]) }, [], [], [{ resourceId: 'doc', contentVersion: undefined as unknown as string }])).size, 0);
});

test('a new observed version that rests on the new result clears the derived state', () => {
  const runs = [run('r80', ['model-b'])], artifacts = [art('model'), art('model-b', { parentRefs: [ref('model')], sourceRunId: 'r80' })];
  assert.equal(staleAnchors(input({ a: anchor('a', [artifactSource('model')]) }, runs, artifacts)).size, 1);
  const reobserved = anchor('a', [artifactSource('model-b')], { state: { ...anchor('a', [artifactSource('model-b')]).state, sourceRunId: 'r81' } });
  assert.equal(staleAnchors(input({ a: reobserved }, [...runs, run('r81')], artifacts)).size, 0);
  // Unverified and failed anchors never need review.
  assert.equal(staleAnchors(input({ a: { ...anchor('a', [artifactSource('model')]), state: { ...anchor('a', []).state, status: 'unverified' } } }, runs, artifacts)).size, 0);
});

test('unrelated results, the observing turn itself and anchor revisions do not replace the basis', () => {
  const artifacts = [art('model'), art('elsewhere'), art('unrelated', { parentRefs: [ref('elsewhere')] }), art('report', { parentRefs: [ref('model')], sourceRunId: 'r-observe' }),
    art('next.anchor.json', { mediaType: 'application/vnd.aimo.anchor+json', name: 'next.anchor.json', parentRefs: [ref('model')] })];
  const runs = [run('r-observe', ['report']), run('r80', ['unrelated', 'next.anchor.json'])];
  assert.equal(staleAnchors(input({ a: anchor('a', [artifactSource('model')]) }, runs, artifacts)).size, 0);
  // Evidence the observation produced from its target is its own basis even when another turn reports it.
  assert.equal(staleAnchors(input({ a: anchor('a', [artifactSource('model'), artifactSource('report')], { state: { ...anchor('a', []).state, sourceRunId: 'r0', evidenceRefs: [artifactSource('model'), artifactSource('report')] } }) }, [run('r0'), run('r1', ['report'])], artifacts)).size, 0);
  // Unavailable descendants do not count.
  assert.equal(staleAnchors(input({ a: anchor('a', [artifactSource('model')]) }, [run('r9', ['gone'])], [art('model'), art('gone', { parentRefs: [ref('model')], availability: 'unavailable' })])).size, 0);
});

test('a changed projection or an output / context ref does not stale the anchor', () => {
  const base = anchor('a', [resourceSource('brief', 'v')], { projection: ref('plan'), assetRefs: [{ ref: artifactSource('out'), purpose: 'output' }, { ref: artifactSource('ctx'), purpose: 'context' }, { ref: artifactSource('in'), purpose: 'input' }] });
  assert.deepEqual(anchorDependencies(base).map(value => value.kind === 'artifact' ? value.artifactRef.artifactId : value.resourceRef.resourceId), ['brief', 'in']);
  const artifacts = ['plan', 'out', 'ctx', 'in'].map(id => art(id)).concat(['plan', 'out', 'ctx'].map(id => art(`${id}-b`, { parentRefs: [ref(id)] })));
  assert.equal(staleAnchors(input({ a: base }, [run('r81', ['plan-b', 'out-b', 'ctx-b'])], artifacts)).size, 0);
  assert.equal(staleAnchors(input({ a: base }, [run('r81', ['plan-b']), run('r82', [], { deliverableRefs: [ref('in-b')] } as Partial<Run>)], [...artifacts, art('in-b', { parentRefs: [ref('in')] })])).get('a')?.reason, 'artifact');
});

test('descendants from another task area are alternatives, not replacements', () => {
  const runs = [run('here', ['x']), run('there', ['model-b'])], artifacts = [art('model'), art('x'), art('model-b', { parentRefs: [ref('model')] })];
  assert.equal(staleAnchors(input({ a: anchor('a', [artifactSource('model')]) }, runs, artifacts, [], ['here'])).size, 0);
  assert.equal(staleAnchors(input({ a: anchor('a', [artifactSource('model')]) }, runs, artifacts, [], ['here', 'there'])).size, 1);
});

test('several causes resolve to the earliest turn in area order, without reading any timestamp', () => {
  const late = art('m2', { parentRefs: [ref('model')], createdAt: '2000-01-01T00:00:00Z' }), early = art('m1', { parentRefs: [ref('model')], createdAt: '2099-01-01T00:00:00Z' });
  const stale = staleAnchors(input({ a: anchor('a', [artifactSource('model')], { state: { ...anchor('a', []).state, observedAt: '2100-01-01T00:00:00Z', evidenceRefs: [artifactSource('model')] } }) }, [run('first', ['m1']), run('second', ['m2'])], [art('model'), late, early]));
  assert.equal((stale.get('a') as { byRunId: string }).byRunId, 'first');
});

const row = (runId: string, extra: Partial<AttentionRow> = {}): AttentionRow => ({ runId, members: [`task-${runId}`, `out-${runId}`], terminal: true, waiting: false, ...extra });
const levelsOf = (patch: Partial<AttentionInput>): Map<string, ReturnType<typeof attentionLevels> extends Map<string, infer L> ? L : never> => attentionLevels({ lens: 'working', focus: [], rows: [], anchors: [], stale: new Map(), neighbors: () => [], pinned: new Set(), ...patch });

test('working lens: focus turn, its impact circle, the far ring and the archive', () => {
  const rows = Array.from({ length: 100 }, (_, index) => row(`r${index + 1}`));
  const anchors = Array.from({ length: 20 }, (_, index) => ({ id: `anchor-${index}`, anchorId: `A${index}`, tension: 'satisfied' as const }));
  const stale = new Map([['A0', { reason: 'artifact' as const, byRunId: 'r100', ref: ref('m'), descendant: ref('m2') }], ['A1', { reason: 'artifact' as const, byRunId: 'r100', ref: ref('n'), descendant: ref('n2') }]]);
  const levels = levelsOf({ focus: ['task-r100'], rows, anchors, stale, neighbors: id => id === 'task-r100' ? ['out-r42'] : [] });
  assert.equal(levels.get('task-r100'), 'focus'); assert.equal(levels.get('out-r100'), 'focus');
  assert.equal(levels.get('anchor-0'), 'near'); assert.equal(levels.get('anchor-1'), 'near');
  assert.equal([...levels].filter(([id, level]) => id.startsWith('anchor-') && level === 'archive').length, 18);
  assert.equal(levels.get('task-r42'), 'near', 'a referenced turn joins the circle as a whole row');
  assert.equal([...levels].filter(([id, level]) => id.startsWith('task-') && level === 'archive').length, 98);
  // Order does not matter: the first turn is as close as the 99th when it is referenced.
  assert.equal(levelsOf({ focus: ['task-r100'], rows, neighbors: id => id === 'out-r100' ? ['task-r1'] : [] }).get('out-r1'), 'near');
});

test('working lens: continued turns, waiting turns and unresolved anchors stay in view; no centre assigns nothing', () => {
  const levels = levelsOf({ focus: ['task-b'], rows: [row('a'), row('b', { sourceRunId: 'a' }), row('w', { terminal: false, waiting: true }), row('run', { terminal: false })],
    anchors: [{ id: 't', anchorId: 'T', tension: 'has_tension' }, { id: 'u', anchorId: 'U', tension: 'unverified' }, { id: 'f', anchorId: 'F', tension: 'resolution_failed' }, { id: 's', anchorId: 'S', tension: 'satisfied' }],
    stale: new Map([['S', { reason: 'resource', resourceId: 'doc' }]]) });
  assert.equal(levels.get('out-a'), 'near'); assert.equal(levels.get('task-w'), 'near'); assert.equal(levels.get('task-run'), 'far');
  assert.deepEqual(['t', 'u', 'f', 's'].map(id => levels.get(id)), ['far', 'far', 'far', 'far']);
  assert.equal(levelsOf({ rows: [row('a')], anchors: [{ id: 's', anchorId: 'S', tension: 'satisfied' }] }).size, 0);
});

test('present lens: every finished turn is archived and every anchor stays visible, the marked ones near', () => {
  const rows = Array.from({ length: 100 }, (_, index) => row(`r${index + 1}`));
  const anchors = Array.from({ length: 20 }, (_, index) => ({ id: `anchor-${index}`, anchorId: `A${index}`, tension: index === 5 ? 'has_tension' as const : 'satisfied' as const }));
  const levels = levelsOf({ lens: 'present', focus: ['task-r100'], rows, anchors, stale: new Map([['A0', { reason: 'resource', resourceId: 'd' }]]) });
  assert.equal([...levels].filter(([id, level]) => id.startsWith('task-') && level === 'archive').length, 100);
  assert.equal([...levels].filter(([id]) => id.startsWith('anchor-')).every(([, level]) => level !== 'archive'), true);
  assert.deepEqual(['anchor-0', 'anchor-5', 'anchor-1'].map(id => levels.get(id)), ['near', 'near', 'far']);
});

test('human state wins: placed, opened, locked or addressed cards are never archived', () => {
  const rows = [row('a'), row('b'), row('c')];
  const anchors = [{ id: 's', anchorId: 'S', tension: 'satisfied' as const }];
  const working = levelsOf({ focus: ['task-c'], rows, anchors, pinned: new Set(['out-a', 's']) });
  assert.equal(working.get('task-a'), 'far'); assert.equal(working.get('task-b'), 'archive'); assert.equal(working.get('s'), 'far');
  const present = levelsOf({ lens: 'present', rows, pinned: new Set(['task-c']) });
  assert.deepEqual(['task-a', 'task-b', 'task-c', 'out-c'].map(id => present.get(id)), ['archive', 'archive', 'far', 'far']);
});

test('consecutive archived turns of one column merge into one strip', () => {
  const column = new Map([['a', 0], ['b', 0], ['c', 0], ['d', 400], ['e', 0], ['f', 0]]);
  assert.deepEqual(archiveGroups(['a', 'b', 'missing', 'c', 'd', 'e', 'f'], new Set(['a', 'b', 'c', 'd', 'f', 'missing']), column), [['a', 'b', 'c'], ['d'], ['f']]);
  assert.equal(intentLead('第一步：确定体量。然后再看'), '第一步：确定体量');
});

test('100 turns × 50 anchors stay within the 20 ms budget', () => {
  const runs = Array.from({ length: 100 }, (_, index) => run(`r${index}`, [`o${index}`, `p${index}`]));
  const artifacts = [...runs.flatMap((_, index) => [art(`o${index}`, { parentRefs: [ref(`m${index % 50}`)] }), art(`p${index}`)]), ...Array.from({ length: 50 }, (_, index) => art(`m${index}`))];
  const anchors = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`A${index}`, anchor(`A${index}`, [artifactSource(`m${index}`), resourceSource(`doc${index}`, 'v1')])]));
  const resources = Array.from({ length: 50 }, (_, index) => ({ resourceId: `doc${index}`, contentVersion: index % 2 ? 'v1' : 'v2' }));
  const rows = runs.map(value => row(value.runId)), anchorCards = Object.keys(anchors).map(id => ({ id: `card-${id}`, anchorId: id, tension: 'satisfied' as const }));
  const adjacency = new Map(rows.map(value => [value.members[0]!, [`card-A${Number(value.runId.slice(1)) % 50}`]]));
  staleAnchors(input(anchors, runs, artifacts, resources));
  const started = performance.now();
  for (let i = 0; i < 5; i++) {
    const stale = staleAnchors(input(anchors, runs, artifacts, resources));
    attentionLevels({ lens: 'working', focus: ['task-r99'], rows, anchors: anchorCards, stale, neighbors: id => adjacency.get(id) ?? [], pinned: new Set() });
  }
  const each = (performance.now() - started) / 5;
  assert.ok(each < 20, `took ${each.toFixed(2)} ms`);
  assert.equal(staleAnchors(input(anchors, runs, artifacts, resources)).size, 50);
});

test('storyboard counts read anchors already loaded and include other areas\' descendants', () => {
  const anchorArtifact = (id: string) => art(id, { name: `${id}.anchor.json`, mediaType: 'application/vnd.aimo.anchor+json', kind: 'json' as Artifact['kind'], origin: 'uploaded' });
  const artifacts = [art('model'), art('model-b', { parentRefs: [ref('model')] }), ...['s1', 's2', 'stale', 'tense', 'unread'].map(anchorArtifact)];
  const placement = (id: string) => ({ placementId: `p-${id}`, resourceRef: { kind: 'artifact', resourceId: id, version: 1, pageId: 'page-1' }, position: { x: 0, y: 0 }, width: 300, height: 200, collapsed: false, locked: false }) as CanvasTaskArea['placements'][number];
  const area = { areaId: 'A', runRefs: ['here'], placements: ['s1', 's2', 'stale', 'tense', 'unread'].map(placement) } as unknown as CanvasTaskArea;
  const other = { areaId: 'B', runRefs: ['there'], placements: [] } as unknown as CanvasTaskArea;
  const contents = new Map([['s1', anchor('S1', [resourceSource('d', 'v')])], ['s2', anchor('S2', [resourceSource('d', 'v')])], ['stale', anchor('ST', [artifactSource('model')])], ['tense', anchor('T', [resourceSource('d', 'v')], {}, 1)]].map(([id, value]) => [JSON.stringify([id, 1]), value as AnchorV1]));
  const runs = [run('here'), run('there', ['model-b'])];
  assert.deepEqual(areaAnchorCounts(area, [area, other], runs, artifacts, [], contents), { confirmed: 2, stale: 1, tension: 1 });
  const partial = new Map([...contents].slice(0, 1));
  assert.deepEqual(areaAnchorCounts(area, [area, other], runs, artifacts, [], partial), { confirmed: 1, stale: 0, tension: 0 });
});
