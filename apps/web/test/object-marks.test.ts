// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ViewCaptureRecord } from '@aimo/contracts/web';
import { resolveMarkObjects, objectOutlines, ObjectOutlines, ObjectChip, objectLabel, showObjectOutlines } from '../src/design-canvas/object-marks.js';
import { turn, unturn } from '../src/design-canvas/annotation-layer.js';
const fixture = (name = 'v2-rhino-full') => JSON.parse(readFileSync(new URL(`../../../packages/contracts/fixtures/view-capture/${name}.json`, import.meta.url), 'utf8')) as ViewCaptureRecord;
const region = (x: number, y: number, w: number, h: number) => ({ kind: 'region' as const, first: { x, y }, second: { x: x + w, y: y + h } });

test('region includes centers or 60% overlap; excludes grazing edges and sorts overlap descending', () => {
  const record = fixture();
  assert.deepEqual(resolveMarkObjects(region(.09, .19, .42, .62), record)?.map(o => o.name), ['C-01', 'C-02']);
  assert.deepEqual(resolveMarkObjects(region(.09, .19, .02, .62), record), []);
  assert.deepEqual(resolveMarkObjects(region(.149, .499, .002, .002), record)?.map(o => o.name), ['C-01'], 'center rule applies to a tiny region');
  const centerOutside = region(.1, .2, .049, .6);
  assert.deepEqual(resolveMarkObjects(centerOutside, record), [], '49% without center is excluded');
  assert.deepEqual(resolveMarkObjects(region(.1, .2, .061, .6), record)?.map(o => o.name), ['C-01']);
});
test('overlapping points sort by smallest box, deduplicate and stop at three', () => {
  const record = fixture();
  record.selection.objects = [.8, .4, .2, .1].map((w, i) => ({ id: String(i), type: 'Brep', screenBox: { x: 0, y: 0, w, h: w } }));
  record.selection.objects.push(record.selection.objects[3]!);
  assert.deepEqual(resolveMarkObjects({ kind: 'point', point: { x: .05, y: .05 } }, record)?.map(o => o.id), ['3', '2', '1']);
});
test('missing positions are unknown, empty hits are empty; region results cap at fifty', () => {
  assert.equal(resolveMarkObjects(region(0, 0, 1, 1), fixture('v1-min')), undefined);
  const record = fixture(); record.selection.objects = Array.from({ length: 240 }, (_, i) => ({ ...record.selection.objects[0]!, id: String(i) }));
  assert.equal(resolveMarkObjects(region(0, 0, 1, 1), record)?.length, 50);
  assert.equal(objectOutlines(record).length, 0);
  assert.equal(objectOutlines(record, record.selection.objects).length, 200);
  assert.equal(objectOutlines(record, [{ id: '201' }])[0]?.id, '201');
});
test('rotating a card leaves source-coordinate resolution unchanged and rotates outlines', () => {
  const record = fixture(), source = { x: .15, y: .5 }, displayed = turn(source, 90);
  assert.deepEqual(resolveMarkObjects({ kind: 'point', point: unturn(displayed, 90) }, record), resolveMarkObjects({ kind: 'point', point: source }, record));
  const markup = renderToStaticMarkup(h(ObjectOutlines, { record, rotation: 90, resolved: [{ id: record.selection.objects[0]!.id }] }));
  assert.match(markup, /is-resolved/); assert.match(markup, /aria-hidden="true"/);
  assert.equal(renderToStaticMarkup(h(ObjectOutlines, { record, visible: false })), '');
});
test('outline preference and chips preserve uncertainty and IFC class/function labels', () => {
  assert.equal(showObjectOutlines({ getItem: () => '0' }), false);
  assert.equal(showObjectOutlines({ getItem: () => { throw Error(); } }), true);
  assert.match(renderToStaticMarkup(h(ObjectChip, {})), /此截图无对象位置/);
  assert.match(renderToStaticMarkup(h(ObjectChip, { objects: [] })), /未圈中对象/);
  const record = fixture(); assert.match(objectLabel(record.selection.objects[0]!, record), /IfcColumn · Load-bearing column/);
});

test('outline preference storage can be scoped to the signed-in user', () => {
  let read = '';
  assert.equal(showObjectOutlines({ getItem: key => { read = key; return '0'; } }, 'aimo.canvas.showObjects.owner'), false);
  assert.equal(read, 'aimo.canvas.showObjects.owner');
});
