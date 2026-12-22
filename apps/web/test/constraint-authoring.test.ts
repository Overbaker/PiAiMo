// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Annotation, Artifact, ArtifactRef, CanvasPlacement, DesignResource, Run, TargetAddress } from '@aimo/contracts/web';
import { constraintFormDefaults, regionConstraintCandidate, constraintCardKind, constraintContent, inferConstraintTarget, jsonLeaves, type ConstraintTargetCandidate } from '../src/design-canvas/constraint-authoring.js';
import { constraintLine, constraintsByTarget, dockConstraintItems, stillHoldsContent } from '../src/design-canvas/constraint-badges.js';
import { staleAnchors } from '../src/design-canvas/attention.js';
import { parseAnchor, type AnchorV1 } from '../src/design-canvas/anchor-model.js';

const ref = (artifactId: string): ArtifactRef => ({ artifactId, version: 1 });
const art = (id: string, patch: Partial<Artifact> = {}): Artifact => ({ artifactId: id, version: 1, projectId: 'p', name: `${id}.json`, mediaType: 'application/json', kind: 'json', size: 1, contentHash: 'h', availability: 'available', origin: 'generated', previewRefs: [], parentRefs: [], createdAt: '2026-10-15T00:00:00Z', ...patch } as Artifact);
const run = (runId: string, outputs: string[]): Run => ({ runId, conversationId: 'c', phase: 'terminal', outcome: 'succeeded', acceptedAt: '2026-10-15T00:00:00Z', revision: 0, eventCursor: 0, frozenInput: { clientRequestId: runId, intent: `加宽 ${runId}`, boardId: 'b', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, frozenInputRefs: [], artifactRefs: outputs.map(ref), executionSummaries: [], cancelSummary: { requested: false, modelStopped: false, executions: [] } } as Run);
const placement = (placementId: string, resourceRef: CanvasPlacement['resourceRef']): CanvasPlacement => ({ placementId, resourceRef, position: { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false });
const rhino: TargetAddress = { kind: 'host_selector', deviceId: 'd', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '00000000-0000-4000-8000-000000000002' } as unknown as TargetAddress;

test('JSON results offer metrics, host documents offer selection/count/view, and image cards offer intent', () => {
  const far = art('far');
  const candidates = inferConstraintTarget({ artifact: far, json: { far: 3.2, site: { green: true, name: 'A' }, 'a/b': 1 } }) as ConstraintTargetCandidate[];
  assert.deepEqual(candidates.map(value => value.target.jsonPointer), ['/far', '/site/green', '/a~1b']);
  assert.deepEqual(candidates.map(value => value.valueType), ['number', 'boolean', 'number']);
  assert.deepEqual(candidates[0]!.source, { kind: 'artifact', artifactRef: ref('far'), locator: '/far' });
  assert.equal(inferConstraintTarget({ artifact: far, json: { name: 'text only' } }), 'none');
  const host = inferConstraintTarget({ document: { target: rhino, resource: { resourceId: 'live', contentVersion: 'generation:3' } } }) as ConstraintTargetCandidate[];
  assert.deepEqual(host.map(value => [value.kind, value.target.type]), [['metric', 'rhino.objectCount'], ['selection', 'rhino.objects'], ['view', 'rhino.openViewport']]);
  assert.equal((inferConstraintTarget({ artifact: art('photo', { name: 'photo.png', mediaType: 'image/png', kind: 'image' }) }) as ConstraintTargetCandidate[])[0]!.target.type, 'artifact.whole');
  assert.equal(constraintCardKind(placement('x', { kind: 'artifact', resourceId: 'photo', version: 1 }), art('photo', { name: 'photo.png', mediaType: 'image/png' })), 'intent');
  assert.equal(constraintCardKind(placement('x', { kind: 'artifact', resourceId: 'far', version: 1 }), far), 'json');
  assert.equal(constraintCardKind(placement('x', { kind: 'document', resourceId: 'doc', target: rhino } as CanvasPlacement['resourceRef']), undefined), 'document');
  assert.equal(jsonLeaves(Array.from({ length: 500 }, (_, i) => i)).length, 200);
});

test('the form builds a parent-less unverified first version that the front parser accepts', () => {
  const candidate = (inferConstraintTarget({ artifact: art('far'), json: { far: 3.2 } }) as ConstraintTargetCandidate[])[0]!;
  const content = constraintContent({ candidate, title: '容积率', operator: 'lte', value: '3.5', unit: '' }, 'owner', '2026-10-15T00:00:00Z', 'constraint:far') as AnchorV1;
  assert.ok(!('error' in content));
  assert.equal(content.parentAnchorRef, null); assert.equal(content.state.status, 'unverified');
  assert.deepEqual(content.constraint, { operator: 'lte', value: 3.5, unit: null, sourceRefs: [{ kind: 'artifact', artifactRef: ref('far'), locator: '/far' }] });
  assert.ok('anchor' in parseAnchor(JSON.stringify(content)));
  assert.equal(constraintLine(content, false), '容积率 ≤ 3.5 · 未验证');
  assert.ok('error' in constraintContent({ candidate, title: ' ', operator: 'lte', value: '3.5', unit: '' }, 'owner'));
  assert.ok('error' in constraintContent({ candidate, title: 'x', operator: 'lte', value: 'abc', unit: '' }, 'owner'));
  const watch = constraintContent({ candidate, title: '只关注', operator: '', value: '', unit: '' }, 'owner') as AnchorV1;
  assert.equal(watch.constraint, null);
});

const observed = (target: ArtifactRef, evidence: ArtifactRef[] = [target]): AnchorV1 => ({ schemaVersion: 'aimo/anchor-entity/v1', anchorId: 'constraint:far', title: '容积率', kind: 'metric',
  target: { type: 'artifact.scalar', artifactRef: target, jsonPointer: '/far', valueType: 'number', unit: null },
  constraint: { operator: 'lte', value: 3.5, unit: null, sourceRefs: [{ kind: 'artifact', artifactRef: target, locator: '/far' }] },
  state: { status: 'observed', value: 3.2, unit: null, observedAt: '2026-10-15T00:00:00Z', sourceRunId: 'r-observe', sourceExecutionId: null, documentVersion: null, resolvedCount: null, truncated: false, confidence: null, evidenceRefs: evidence.map(artifactRef => ({ kind: 'artifact' as const, artifactRef })), error: null },
  projection: null, assetRefs: [], shared: [], parentAnchorRef: null, authors: [{ kind: 'human', principalId: 'owner', at: '2026-10-15T00:00:00Z' }] });

test('badges sit on the exact JSON card and on the live document card the constraint cites', () => {
  const resources = [{ resourceId: 'live', kind: 'live_document', contentVersion: 'generation:3', liveDocument: { deviceId: 'd', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', documentId: '00000000-0000-4000-8000-000000000002' } }] as unknown as DesignResource[];
  const host = { ...observed(ref('far')), anchorId: 'constraint:count', target: { type: 'rhino.objectCount', query: { selected: true } }, constraint: null, state: { ...observed(ref('far')).state, evidenceRefs: [{ kind: 'resource' as const, resourceRef: { resourceId: 'live', contentVersion: 'generation:3' } }] } } as AnchorV1;
  const heads = [{ ref: ref('anchor-far'), anchor: observed(ref('far')) }, { ref: ref('anchor-count'), anchor: host }];
  const placements = [placement('json', { kind: 'artifact', resourceId: 'far', version: 1 }), placement('doc', { kind: 'document', resourceId: 'doc', target: rhino } as CanvasPlacement['resourceRef']), placement('other', { kind: 'artifact', resourceId: 'other', version: 1 })];
  const map = constraintsByTarget(heads, placements, [art('far'), art('other')], resources);
  assert.deepEqual([...map.keys()], ['json', 'doc']);
  assert.equal(map.get('json')![0]!.anchor.anchorId, 'constraint:far'); assert.equal(map.get('doc')![0]!.anchor.anchorId, 'constraint:count');
});

test('"still holds" rests the observation on the descendant results, so it no longer needs review (D8)', () => {
  const runs = [run('r80', ['far-2', 'far-3'])], artifacts = [art('far'), art('far-2', { parentRefs: [ref('far')], sourceRunId: 'r80' }), art('far-3', { parentRefs: [ref('far')], sourceRunId: 'r80' })];
  const anchor = observed(ref('far')), input = { runRefs: ['r80'], runs, artifacts, resources: [] };
  assert.equal(staleAnchors({ ...input, anchors: new Map([['x', anchor]]) }).size, 1);
  const next = stillHoldsContent(anchor, input);
  assert.equal(staleAnchors({ ...input, anchors: new Map([['x', next]]) }).size, 0);
  assert.deepEqual(next.state.evidenceRefs.map(value => value.kind === 'artifact' && value.artifactRef.artifactId), ['far', 'far-2', 'far-3']);
  assert.deepEqual(next.target, anchor.target); assert.deepEqual(next.constraint, anchor.constraint);
  assert.equal(anchor.state.evidenceRefs.length, 1, 'the head is not mutated');
  // A host document reason moves the cited version to the current one.
  const host = { ...anchor, state: { ...anchor.state, evidenceRefs: [{ kind: 'resource' as const, resourceRef: { resourceId: 'live', contentVersion: 'generation:3' } }] } };
  const moved = stillHoldsContent(host, { runRefs: [], runs: [], artifacts: [], resources: [{ resourceId: 'live', contentVersion: 'generation:4' }] });
  assert.deepEqual(moved.state.evidenceRefs, [{ kind: 'resource', resourceRef: { resourceId: 'live', contentVersion: 'generation:4' } }]);
  // A requirement citing the moved document: only the cited contentVersion changes (the server treats that as
  // evidence, not a new requirement, so the observation survives); target, condition, resource and locator stay.
  const cited = { ...host, constraint: { ...host.constraint!, sourceRefs: [{ kind: 'resource' as const, resourceRef: { resourceId: 'live', contentVersion: 'generation:3' }, locator: '/req' }] } };
  const kept = stillHoldsContent(cited, { runRefs: [], runs: [], artifacts: [], resources: [{ resourceId: 'live', contentVersion: 'generation:4' }] });
  const { sourceRefs: before, ...condition } = cited.constraint, { sourceRefs: after, ...keptCondition } = kept.constraint!;
  assert.deepEqual(keptCondition, condition); assert.deepEqual(kept.target, cited.target); assert.deepEqual(kept.state.status, 'observed');
  assert.deepEqual(after, [{ ...before[0]!, resourceRef: { resourceId: 'live', contentVersion: 'generation:4' } }]);
  assert.equal(staleAnchors({ runRefs: [], runs: [], artifacts: [], resources: [{ resourceId: 'live', contentVersion: 'generation:4' }], anchors: new Map([['x', kept]]) }).size, 0);
});

test('the dock lists constraints in the impact circle, needing review first, at most five', () => {
  const shown = new Map(Array.from({ length: 7 }, (_, i) => [`card-${i}`, { ...observed(ref('far')), anchorId: `c${i}`, title: `约束${i}` } as AnchorV1]));
  const attention = new Map([...shown.keys()].map((id, i) => [id, i < 6 ? 'near' as const : 'far' as const]));
  const stale = new Map([['c4', { reason: 'resource' as const, resourceId: 'live' }]]);
  const items = dockConstraintItems(attention, shown, stale, () => '依据已变');
  assert.equal(items.length, 5); assert.equal(items[0]!.anchorId, 'c4'); assert.equal(items[0]!.stale, '依据已变');
  assert.ok(!items.some(item => item.anchorId === 'c6'));
  assert.equal(dockConstraintItems(new Map(), shown, new Map(), () => '').length, 5, 'without a focus the area constraints are listed');
});


test('box selection prefills the existing form with a world.aabb region, world units and exact source version', () => {
  const region = { min: [100, 200, 300] as [number, number, number], max: [1100, 2200, 3300] as [number, number, number], unit: 'mm' };
  const candidate = regionConstraintCandidate(region, { artifactId: 'model', version: 7 });
  const defaults = constraintFormDefaults(candidate);
  assert.equal(defaults.operator, ''); assert.equal(defaults.unit, 'mm'); assert.ok(defaults.title.includes('100, 200, 300'));
  assert.deepEqual(candidate.target, { type: 'world.aabb', min: region.min, max: region.max, unit: 'mm', match: 'intersects' });
  assert.deepEqual(candidate.source, { kind: 'artifact', artifactRef: { artifactId: 'model', version: 7 } });
  const content = constraintContent({ ...defaults, candidate, value: '' }, 'owner') as AnchorV1;
  assert.deepEqual(content.assetRefs, [{ ref: candidate.source, purpose: 'context' }]);
  assert.equal(content.kind, 'region'); assert.equal(content.constraint, null); assert.equal(content.state.status, 'unverified');
  assert.ok('anchor' in parseAnchor(JSON.stringify(content)));
  const conditional = constraintContent({ ...defaults, candidate, title: '区域内对象上限', operator: 'lte', value: '5', unit: '' }, 'owner') as AnchorV1;
  assert.equal(conditional.constraint?.value, 5);
  assert.deepEqual(conditional.constraint?.sourceRefs, [candidate.source]);
  region.min[0] = -999;
  assert.equal((candidate.target.min as number[])[0], 100, 'the form owns a snapshot of the selection');
});

test('object snapshots and observed IFC classes add existing Rhino query targets', async () => {
  const { markConstraintCandidate, ifcConstraintCandidates } = await import('../src/design-canvas/constraint-authoring.js');
  const mark = { kind: 'text', objectRefs: [{ id: 'object-a' }, { id: 'object-b' }], artifactRef: { artifactId: 'capture', version: 1 } } as Annotation;
  assert.deepEqual(markConstraintCandidate(mark, true)?.target, { type: 'rhino.objects', query: { ids: ['object-a', 'object-b'] } });
  const candidates = ifcConstraintCandidates(['IfcColumn', 'IfcColumn', 'Unknown', 'IfcWall']);
  assert.equal(candidates.length, 4);
  assert.deepEqual(candidates[1]!.target, { type: 'rhino.objectCount', query: { userStrings: { 'IFC.Class': 'IfcColumn' } } });
  assert.ok(ifcConstraintCandidates(['IfcColumn', 'IfcWall', 'IfcBeam', 'IfcDoor', 'IfcSlab', 'IfcWindow']).length <= 10);
});
