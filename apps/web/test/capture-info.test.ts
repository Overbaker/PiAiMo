// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ViewCaptureRecord } from '@aimo/contracts/web';
import { captureInfoSummary, captureInfoActions, captureInfoObjects, CaptureInfoPanel, CAPTURE_INFO_OBJECT_LIMIT } from '../src/design-canvas/capture-info.js';

const fixture = () => JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-rhino-full.json', import.meta.url), 'utf8')) as ViewCaptureRecord;

test('capture strip describes empty and populated selections, units, projections and local time in both languages', () => {
  const record = fixture();
  record.projection = 'Parallel'; record.size = { width: 1793, height: 831 }; record.selection = { total: 0, objects: [], truncated: false };
  assert.equal(captureInfoSummary(record, 'zh'), `Rhino · Perspective · Shaded · 平行 · 1793×831 · 毫米 · 未选中对象 · ${new Date(record.capturedAt).toLocaleString('zh-CN')}`);
  assert.equal(captureInfoSummary(record, 'en'), `Rhino · Perspective · Shaded · Parallel · 1793×831 · Millimeters · No objects selected · ${new Date(record.capturedAt).toLocaleString('en-US')}`);
  record.projection = 'Perspective'; record.selection = fixture().selection;
  assert.match(captureInfoSummary(record, 'zh'), /透视.*3 个对象/);
  assert.match(captureInfoSummary(record, 'en'), /Perspective.*3 objects/);
  record.projection = 'TwoPointPerspective'; record.selection.total = 1;
  assert.match(captureInfoSummary(record, 'zh'), /两点透视.*1 个对象/);
  assert.match(captureInfoSummary(record, 'en'), /Two-point perspective.*1 object ·/);
  record.units = { model: 'Feet' }; assert.match(captureInfoSummary(record, 'zh'), /英尺/);
  delete record.units; assert.match(captureInfoSummary(record, 'en'), /Unknown units/);
});

test('host actions require a loaded restorable record and a connected source; selection and outlines require objects and valid boxes', () => {
  const record = fixture();
  assert.deepEqual(captureInfoActions(record, true, 'en'), { disabledReason: undefined, canSelect: true, canOutline: true });
  assert.match(captureInfoActions(undefined, true, 'en').disabledReason!, /Loading/);
  assert.match(captureInfoActions(record, false, 'en').disabledReason!, /disconnected/);
  record.restoreUnavailable = true;
  assert.match(captureInfoActions(record, true, 'zh').disabledReason!, /无法恢复/);
  for (const object of record.selection.objects) delete object.screenBox;
  assert.equal(captureInfoActions(record, true).canOutline, false);
  record.selection.objects[0]!.screenBox = { x: 0, y: 0, w: 0, h: .5 };
  assert.equal(captureInfoActions(record, true).canOutline, false);
  record.selection.objects = []; record.selection.total = 0;
  assert.equal(captureInfoActions(record, true).canSelect, false);
});

test('inline panel rounds camera values, includes provenance and caps objects including upstream truncation', () => {
  const record = fixture(); record.camera.location.x = 10.123456;
  record.selection.objects = Array.from({ length: 12 }, (_, i) => ({ ...record.selection.objects[0]!, id: String(i), name: `Column-${i}` }));
  record.selection.total = 20; record.selection.truncated = true;
  const capped = captureInfoObjects(record);
  assert.equal(capped.objects.length, CAPTURE_INFO_OBJECT_LIMIT); assert.equal(capped.remaining, 12);
  const zh = renderToStaticMarkup(h(CaptureInfoPanel, { record, lang: 'zh' }));
  assert.match(zh, /10.12, -20, 15/); assert.doesNotMatch(zh, /10.123456/);
  assert.match(zh, /Rhino 8.31/); assert.match(zh, /11111111/); assert.doesNotMatch(zh, /11111111-2222/);
  assert.match(zh, /Brep · Structure::Columns · Column-0 · IfcColumn/);
  assert.match(zh, /还有 12 个/); assert.doesNotMatch(zh, /Column-8/);
  assert.equal((zh.match(/<li>/g) ?? []).length, 8);
  assert.match(renderToStaticMarkup(h(CaptureInfoPanel, { record, lang: 'en' })), /12 more/);
});

test('empty panel explains selecting objects before capture and tolerates v1 optional fields', () => {
  const record = fixture(); record.selection = { total: 0, objects: [], truncated: false };
  delete record.host; delete record.captureId; delete record.camera.lensLengthMillimeters;
  const zh = renderToStaticMarkup(h(CaptureInfoPanel, { record, lang: 'zh' }));
  assert.match(zh, /截图前先在 Rhino 里选中对象，就能在图上圈选到具体对象/);
  assert.doesNotMatch(zh, /<li>|镜头/);
  assert.match(renderToStaticMarkup(h(CaptureInfoPanel, { record, lang: 'en' })), /Select objects in Rhino before capturing/);
});
