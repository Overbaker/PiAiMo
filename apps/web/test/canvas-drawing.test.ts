// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultDrawing, MAX_POINTS, penColors, penWidths, shapePoints, storeDrawing, storedDrawing, strokePixels, thinStroke, toSourcePoints } from '../src/design-canvas/drawing.js';
import { DrawingBar, MarkNotePanel } from '../src/design-canvas/drawing-controls.js';
import { closesOnDoubleClick } from '../src/design-canvas/view-toggle.js';
import { localAnnotation } from '../src/local-drafts/marks.js';
import type { Annotation } from '@aimo/contracts/web';
import { historyFor, isEmptyEdit, stepCanvasHistory, type LocalMarksEdit } from '../src/design-canvas/canvas-history.js';
import { drawNumberedMarks, type MarkCanvas } from '../src/design-canvas/marked-inputs.js';

const memory = () => { const values = new Map<string, string>(); return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } }; };

test('a freehand line keeps its shape with fewer points; a tap is a dot; the contract limit holds', () => {
  const line = Array.from({ length: 500 }, (_, index) => ({ x: index / 10_000, y: .5 }));
  const thin = thinStroke(line);
  assert.ok(thin.length < 30); assert.deepEqual(thin[0], line[0]); assert.deepEqual(thin.at(-1), line.at(-1));
  assert.deepEqual(thinStroke([{ x: .3, y: .3 }]), [{ x: .3, y: .3 }, { x: .3, y: .3 }]);
  const long = Array.from({ length: 10_000 }, (_, index) => ({ x: (index % 100) / 100, y: Math.floor(index / 100) / 100 }));
  assert.equal(thinStroke(long, 0).length, MAX_POINTS);
});

test('shapes are outlines between the two drag points; an arrow head keeps its angle on a wide picture', () => {
  const a = { x: .1, y: .2 }, b = { x: .5, y: .6 }, box = { width: 800, height: 200 };
  assert.deepEqual(shapePoints('line', a, b, box), [a, b]);
  assert.deepEqual(shapePoints('rect', a, b, box), [a, { x: .5, y: .2 }, b, { x: .1, y: .6 }, a]);
  const ellipse = shapePoints('ellipse', a, b, box);
  assert.equal(ellipse.length, 49); assert.ok(ellipse.every(point => point.x >= .1 - 1e-9 && point.x <= .5 + 1e-9 && point.y >= .2 - 1e-9 && point.y <= .6 + 1e-9));
  const [, tip, left, , right] = shapePoints('arrow', { x: 0, y: .5 }, { x: 1, y: .5 }, box);
  const px = (point: { x: number; y: number }) => ({ x: point.x * box.width, y: point.y * box.height });
  const angle = (point: { x: number; y: number }) => Math.abs(Math.atan2(px(point).y - px(tip!).y, px(tip!).x - px(point).x));
  assert.ok(Math.abs(angle(left!) - Math.PI / 7) < 1e-6 && Math.abs(angle(right!) - Math.PI / 7) < 1e-6, 'symmetric head at the same angle in pixels');
});

test('drawn points are saved on the unrotated source page, inside it', () => {
  assert.deepEqual(toSourcePoints([{ x: 1.2, y: -.1 }], 0), [{ x: 1, y: 0 }]);
  assert.deepEqual(toSourcePoints([{ x: .25, y: .75 }], 90), [{ x: .75, y: .75 }]);
});

test('pen presets: meaning by colour, three widths that draw at distinct sizes, remembered per user', () => {
  assert.deepEqual(penColors.map(entry => entry.label), ['修改', '参考', '高亮']);
  assert.ok(penColors.every(entry => /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(entry.color)), 'colours fit the annotation contract');
  assert.deepEqual(penWidths.map(entry => strokePixels(entry.width)), [2, 4, 8]);
  assert.ok(penWidths.every(entry => entry.width >= .01 && entry.width <= 100));
  assert.equal(strokePixels(.01), 2, 'earlier region marks draw at the thinnest');
  const storage = memory();
  assert.deepEqual(storedDrawing('u', storage), defaultDrawing);
  storeDrawing('u', { pen: { color: penColors[1].color, width: penWidths[2].width }, shape: 'arrow' }, storage);
  assert.deepEqual(storedDrawing('u', storage), { pen: { color: penColors[1].color, width: penWidths[2].width }, shape: 'arrow' });
  storage.values.set('aimo.canvas.drawing.u', JSON.stringify({ pen: { color: '#123456', width: 9 }, shape: 'star' }));
  assert.deepEqual(storedDrawing('u', storage), defaultDrawing, 'unknown values fall back to the defaults');
});

test('the drawing bar shows shapes only for 图形; the note panel never asks for focus', () => {
  const pen = renderToStaticMarkup(h(DrawingBar, { tool: 'pen', settings: defaultDrawing, onChange: () => undefined }));
  assert.match(pen, /aria-label="画笔设置"/); assert.doesNotMatch(pen, /aria-label="图形"/); assert.match(pen, /修改/);
  const shape = renderToStaticMarkup(h(DrawingBar, { tool: 'shape', settings: defaultDrawing, onChange: () => undefined }));
  for (const label of ['矩形', '椭圆', '箭头', '直线']) assert.match(shape, new RegExp(`aria-label="${label}"`));
  const note = renderToStaticMarkup(h(MarkNotePanel, { markKey: 'm', onSave: async () => undefined, onClose: () => undefined }));
  assert.match(note, /加备注（可选）/); assert.doesNotMatch(note, /autofocus/i); assert.match(note, /disabled=""[^>]*>保存/);
});

test('a double-click closes an open view only on its background, never on a control, a field or a selected word', () => {
  const at = (selector: string | undefined, text = '') => ({ closest: (query: string) => selector && query.split(',').map(part => part.trim()).includes(selector) ? {} : null, childNodes: text ? [{ nodeType: 3, textContent: text }] : [{ nodeType: 1, textContent: '' }] });
  assert.equal(closesOnDoubleClick(at(undefined), { toString: () => '' }), true);
  for (const control of ['button', 'textarea', 'input', 'canvas', '[contenteditable="true"]']) assert.equal(closesOnDoubleClick(at(control), { toString: () => '' }), false, control);
  assert.equal(closesOnDoubleClick(at(undefined), { toString: () => '立面' }), false, 'selecting a word');
  assert.equal(closesOnDoubleClick(at(undefined, '图片 · v1 · image/png'), { toString: () => '' }), false, 'on a line of text');
  assert.equal(closesOnDoubleClick(null), false);
});

test('a stroke drawn on a local draft becomes a board stroke on sync, with its colour and an optional note', () => {
  const ref = { artifactId: 'a', version: 1 }, record = { draftId: 'd', page: 2 };
  const stroke = localAnnotation({ point: { x: .1, y: .1 }, points: [{ x: .1, y: .1 }, { x: .2, y: .3 }], color: '#2c6bb5', width: .04, annotationId: 'mark-1' }, 0, record, ref);
  assert.deepEqual(stroke, { annotationId: 'mark-1', artifactRef: ref, pageId: 'page-2', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, color: '#2c6bb5', kind: 'stroke', points: [{ x: .1, y: .1 }, { x: .2, y: .3 }], width: .04 });
  assert.equal(localAnnotation({ point: { x: .1, y: .1 }, points: [{ x: .1, y: .1 }], text: '落地窗', page: 1 }, 3, record, ref).kind, 'stroke');
  const region = localAnnotation({ point: { x: .1, y: .1 }, end: { x: .4, y: .4 }, text: '这里' }, 1, record, ref);
  assert.equal(region.kind === 'stroke' && region.points.length, 5); assert.equal(region.annotationId, 'draft-d-1');
});

test('a mark drawn on a local draft is one undo step that names only that mark', async () => {
  const mark = { point: { x: .2, y: .2 }, points: [{ x: .2, y: .2 }, { x: .3, y: .3 }], color: '#c8372d', width: .04, annotationId: 'm' };
  const applied: LocalMarksEdit[] = [], editor = { edit: async () => undefined, applyLocalMarks: async (edit: LocalMarksEdit) => { applied.push(edit); } };
  historyFor(editor).push('area', '添加标注', { kind: 'localMarks', draftId: 'd', changes: [{ annotationId: 'm', after: mark }] });
  await stepCanvasHistory(editor, 'area', 'undo'); await stepCanvasHistory(editor, 'area', 'redo');
  assert.equal(applied.length, 2); assert.deepEqual(applied[0]!.changes, [{ annotationId: 'm', after: mark }]);
  assert.equal(isEmptyEdit({ kind: 'localMarks', draftId: 'd', changes: [{ annotationId: 'm', before: mark, after: structuredClone(mark) }] }), true);
});

test('a task input image draws each stroke in its own colour and thickness', () => {
  const calls: Array<[string, unknown]> = [];
  const context = new Proxy({} as MarkCanvas, { set: (_target, key, value) => { calls.push([String(key), value]); return true; }, get: () => () => undefined });
  const mark = (color: string, width: number) => ({ annotationId: color, artifactRef: { artifactId: 'a', version: 1 }, pageId: 'page-1', coordinateSpace: { kind: 'normalized', width: 1, height: 1 }, color, kind: 'stroke', points: [{ x: .1, y: .1 }, { x: .5, y: .5 }], width }) as Annotation;
  drawNumberedMarks(context, { width: 800, height: 400 }, [mark('#2c6bb5', .02), mark('#e5b200b3', .08)]);
  const strokes = calls.filter(([key]) => key === 'strokeStyle').map(([, value]) => value), widths = calls.filter(([key]) => key === 'lineWidth').map(([, value]) => value as number);
  assert.deepEqual(strokes, ['#2c6bb5', '#e5b200b3']); assert.ok(widths[1]! > widths[0]!, 'the thick pen draws thicker');
});
