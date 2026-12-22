// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Position, getBezierPath, type EdgeProps } from '@xyflow/react';
import { RelationEdge } from '../src/design-canvas/relation-edge.js';

const props = { id: 'reference', source: 'a', target: 'b', sourceX: 10, sourceY: 20, targetX: 300, targetY: 200,
  sourcePosition: Position.Bottom, targetPosition: Position.Top, markerEnd: 'url(#arrow)', style: { stroke: 'blue' },
  label: '参考', data: { kind: 'references' }, interactionWidth: 24 } as EdgeProps;

test('relation labels retain their text, exact curve, marker and hit area', () => {
  const html = renderToStaticMarkup(h(RelationEdge, props));
  assert.ok(html.includes(`d="${getBezierPath(props)[0]}"`));
  assert.match(html, /marker-end="url\(#arrow\)"/); assert.match(html, /stroke-width="24"/);
  assert.match(html, />参考<\/div>/);
});

test('hidden labels stay absent and lineage labels keep the curve color', () => {
  assert.doesNotMatch(renderToStaticMarkup(h(RelationEdge, { ...props, label: undefined })), /foreignObject/);
  const html = renderToStaticMarkup(h(RelationEdge, { ...props, label: '分支', data: { kind: 'lineage' }, labelShowBg: false }));
  assert.match(html, /color:blue/); assert.doesNotMatch(html, /background:/); assert.match(html, />分支<\/div>/);
});
