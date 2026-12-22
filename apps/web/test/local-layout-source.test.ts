// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasTaskArea } from '@aimo/contracts/web';
import { placeLayout, planLocalLayout, type LayoutCandidate } from '../src/design-canvas/auto-layout.js';
import { applyCanvasEdit } from '../src/design-canvas/canvas-history.js';
import { canSaveSource, decodeSource, nativeEditorHandoff, replaceArtifactVersion, showsArtifactVersion } from '../src/design-canvas/code-source-model.js';

const node = (id: string, placed: boolean, x = 0, y = 0): LayoutCandidate => ({ id, placed, position: { x, y }, width: 320, height: 210 });
const edge = (source: string, target: string) => ({ id: `${source}-${target}`, source, target });
// a(placed) → b → c,  d(placed) → e,  f alone
const nodes = [node('a', true, 100, 50), node('b', false), node('c', false), node('d', true, 800, 400), node('e', false), node('f', false)];
const edges = [edge('a', 'b'), edge('b', 'c'), edge('d', 'e'), edge('a', 'd')];

test('whole-view layout moves only unplaced nodes and starts below the placed ones', () => {
  const plan = planLocalLayout(nodes, edges)!;
  assert.deepEqual(plan.nodes.map(value => value.id), ['b', 'c', 'e', 'f']);
  assert.deepEqual(plan.edges.map(value => value.id), ['b-c']);
  assert.deepEqual(plan.origin, { x: 0, y: 400 + 210 + 60 });
  assert.equal(plan.scope, 'unplaced');
});

test('a selection lays out only its unplaced neighbourhood, below the selected card', () => {
  const plan = planLocalLayout(nodes, edges, 'a')!;
  // d is placed, so the walk stops there and e (reachable only through d) is not touched; f is unconnected.
  assert.deepEqual(plan.nodes.map(value => value.id), ['b', 'c']);
  assert.deepEqual(plan.origin, { x: 100, y: 50 + 210 + 60 });
  assert.equal(plan.scope, 'selection');
  assert.deepEqual(planLocalLayout(nodes, edges, 'f')!.nodes.map(value => value.id), ['f']);
  assert.equal(planLocalLayout([node('a', true), node('b', true)], [edge('a', 'b')], 'a'), undefined);
  assert.equal(planLocalLayout([node('a', true)], []), undefined);
});

test('worker positions are offset to the origin and never move a node outside the plan', () => {
  const plan = planLocalLayout(nodes, edges, 'a')!;
  const placed = placeLayout(plan, [{ id: 'b', x: 12, y: 12 }, { id: 'c', x: 392, y: 12 }, { id: 'a', x: 0, y: 0 }, { id: 'd', x: 0, y: 0 }]);
  assert.deepEqual(placed, [{ instanceId: 'b', position: { x: 112, y: 332 } }, { instanceId: 'c', position: { x: 492, y: 332 } }]);
});

const area = (revision: number, workflowLayouts?: CanvasTaskArea['workflowLayouts']): CanvasTaskArea => ({ areaId: 'area-1', revision, runRefs: ['run-1'], placements: [], ...(workflowLayouts ? { workflowLayouts } : {}) } as unknown as CanvasTaskArea);
test('layout undo returns only the arranged nodes to unplaced and keeps everything else', () => {
  const address = { workflowId: 'w', instancePath: ['p'] as [string] };
  const previous = [{ ...address, nodes: [{ instanceId: 'a', position: { x: 1, y: 2 } }] }] as unknown as NonNullable<CanvasTaskArea['workflowLayouts']>;
  const edit = { kind: 'layout' as const, address, moves: [{ instanceId: 'b', after: { x: 9, y: 9 } }] };
  const arranged = applyCanvasEdit(area(5, previous), edit, 'redo');
  assert.deepEqual(arranged.workflowLayouts![0]!.nodes.map(node => node.instanceId), ['a', 'b']);
  const undone = applyCanvasEdit(arranged, edit, 'undo');
  assert.deepEqual(undone.workflowLayouts, previous);
  assert.deepEqual(undone.runRefs, ['run-1']);
  assert.deepEqual(undone.placements, []);
});

test('source editing saves only an explicit, changed, bounded draft', () => {
  assert.equal(canSaveSource('viewing', 'a', 'b'), false);
  assert.equal(canSaveSource('editing', 'a', 'a'), false);
  assert.equal(canSaveSource('editing', 'a', 'b'), true);
  assert.equal(canSaveSource('saving', 'a', 'b'), false);
  assert.equal(canSaveSource('editing', 'a', 'x'.repeat(262145)), false);
  assert.equal(decodeSource(new TextEncoder().encode('var 宽度 = 4;').buffer as ArrayBuffer), 'var 宽度 = 4;');
  assert.throws(() => decodeSource(new Uint8Array([0xff, 0xfe]).buffer as ArrayBuffer));
  assert.throws(() => decodeSource(new Uint8Array([65, 0, 66]).buffer as ArrayBuffer), /UTF-8/);
});

test('a saved source version replaces only cards showing the exact edited version', () => {
  const placement = (placementId: string, resourceId: string, version: number) => ({ placementId, resourceRef: { kind: 'artifact', resourceId, version, pageId: 'page-1' }, position: { x: 1, y: 2 }, width: 340, height: 250 });
  const value = { areaId: 'area-1', placements: [placement('p1', 'code', 1), placement('p2', 'code', 2), placement('p3', 'other', 1)] } as unknown as CanvasTaskArea;
  const next = replaceArtifactVersion(value, { artifactId: 'code', version: 1 }, { artifactId: 'code-v', version: 1 });
  assert.deepEqual(next.placements.map(value => [value.placementId, value.resourceRef.resourceId, value.resourceRef.version, value.position]), [['p1', 'code-v', 1, { x: 1, y: 2 }], ['p2', 'code', 2, { x: 1, y: 2 }], ['p3', 'other', 1, { x: 1, y: 2 }]]);
  assert.equal(showsArtifactVersion(value, { artifactId: 'code', version: 2 }), true);
  assert.equal(showsArtifactVersion(value, { artifactId: 'code', version: 3 }), false);
});

test('the code view hands over to the native editor instead of acting as an IDE', () => {
  assert.equal(nativeEditorHandoff({ moduleKind: 'gh_definition', filename: 'a.gh' }).kind, 'exact_open');
  const code = nativeEditorHandoff({ filename: 'Main.cs' });
  assert.equal(code.kind, 'local_file');
  assert.match(code.explanation, /没有打开源码文件的受控能力/);
  assert.match(code.explanation, /C# 编辑器/);
  assert.match(nativeEditorHandoff({ moduleKind: 'code_package', filename: 'run.py' }).explanation, /Python.*发布为新的模块版本/);
});
