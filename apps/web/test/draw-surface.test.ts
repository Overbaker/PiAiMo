// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DrawSurface, surfaceIdentity, surfaceMark, surfacePoint, surfaceStroke, TAP_PIXELS } from '../src/design-canvas/draw-surface.js';
import { localAnnotation } from '../src/local-drafts/marks.js';

const pen = { tool: 'pen' as const, style: { color: '#c8372d', width: .04 } }; // color-literal-ok: test data
const size = { width: 200, height: 100 };

test('a point on the surface is a fraction of its box, outside 0..1 beyond its edges', () => {
  assert.deepEqual(surfacePoint({ left: 10, top: 20, width: 200, height: 100 }, { x: 110, y: 45 }), { x: .5, y: .25 });
  assert.deepEqual(surfacePoint({ left: 10, top: 20, width: 200, height: 100 }, { x: 0, y: 220 }), { x: -.05, y: 2 });
  assert.deepEqual(surfacePoint({ left: 0, top: 0, width: 0, height: 0 }, { x: 5, y: 5 }), { x: 0, y: 0 });
});

test('a drag draws a stroke kept inside the box; a tap draws nothing so a double-click still opens the card', () => {
  assert.equal(surfaceStroke(pen, [{ x: .5, y: .5 }, { x: .5 + (TAP_PIXELS - 1) / size.width, y: .5 }], size), undefined);
  const line = surfaceStroke(pen, [{ x: .1, y: .1 }, { x: .4, y: .3 }, { x: 1.2, y: .5 }], size)!;
  assert.deepEqual(line.at(-1), { x: 1, y: .5 }, 'clamped into the box');
  assert.equal(line[0]!.x, .1);
  const rect = surfaceStroke({ tool: 'shape', style: pen.style, shape: 'rect' }, [{ x: .1, y: .1 }, { x: .3, y: .2 }, { x: .5, y: .6 }], size)!;
  assert.deepEqual(rect, [{ x: .1, y: .1 }, { x: .5, y: .1 }, { x: .5, y: .6 }, { x: .1, y: .6 }, { x: .1, y: .1 }], 'a shape spans the drag ends');
});

test('in mark mode a tap is a point and a drag a region', () => {
  assert.deepEqual(surfaceMark({ x: .5, y: .5 }, { x: .501, y: .5 }, size), { kind: 'point', point: { x: .501, y: .5 } });
  assert.deepEqual(surfaceMark({ x: .1, y: .2 }, { x: .6, y: .7 }, size), { kind: 'region', first: { x: .1, y: .2 }, second: { x: .6, y: .7 } });
});

test('the identity is the version and page shown, so another version drops what was being drawn', () => {
  assert.equal(surfaceIdentity({ artifactRef: { artifactId: 'a', version: 2 }, pageId: 'page-1' }), 'a@2#page-1');
  assert.equal(surfaceIdentity(undefined), '');
});

test('the surface shows only while a tool is on, and is labelled by its mode', () => {
  assert.equal(renderToStaticMarkup(h(DrawSurface, { title: 'Plan' })), '');
  assert.equal(renderToStaticMarkup(h(DrawSurface, { title: 'Plan', drawing: pen })), '', 'no save, no surface');
  const drawing = renderToStaticMarkup(h(DrawSurface, { title: 'Plan', drawing: pen, onStroke: async () => {} }));
  assert.match(drawing, /class="draw-surface nodrag nopan nowheel is-drawing"/);
  assert.match(drawing, /aria-label="在「Plan」上绘制"/);
  const marking = renderToStaticMarkup(h(DrawSurface, { title: 'Plan', drawing: pen, onStroke: async () => {}, marking: true, onMark: async () => {} }));
  assert.match(marking, /is-marking/, 'mark mode wins over the pen');
});

test('a stroke drawn on a local draft before upload is carried to the board as a stroke when it synchronises', () => {
  const mark = { point: { x: .1, y: .2 }, points: [{ x: .1, y: .2 }, { x: .4, y: .5 }], color: '#c8372d', width: .04, page: 1, annotationId: 'mark:local' }; // color-literal-ok: test data
  const annotation = localAnnotation(mark, 0, { draftId: 'd1', page: 1 }, { artifactId: 'art', version: 1 });
  assert.deepEqual(annotation, { annotationId: 'mark:local', artifactRef: { artifactId: 'art', version: 1 }, pageId: 'page-1', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, color: '#c8372d', kind: 'stroke', points: mark.points, width: .04 }); // color-literal-ok: test data
  const region = localAnnotation({ point: { x: .1, y: .1 }, end: { x: .3, y: .4 }, text: '改', page: 1, annotationId: 'mark:r' }, 0, { draftId: 'd1', page: 1 }, { artifactId: 'art', version: 1 });
  assert.equal(region.kind, 'stroke'); assert.equal(region.text, '改');
});
