// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DesignRepresentationAnnotationRecord, DesignRepresentationRecord } from '@aimo/contracts/web';
import { annotationFrame, orderedRecords, representationFacts, representationViews, restoredText, suggestedCamera, suggestedRecord } from '../src/design-canvas/model-representations.js';

const model = { artifactId: 'model-1', version: 3 };
const plane = { system: 'view_2d', unit: 'm', dimension: 2 }, world = { system: 'world_3d', unit: 'mm', dimension: 3 };
const transform = { fromFrame: plane, toFrame: world, matrix: [1, 0, 0, 100, 0, 1, 0, 200, 0, 0, 1, 7500, 0, 0, 0, 1], unitScale: 1000 };
const view = { viewId: 'level-2', viewVersion: 1, viewName: '二层平面', viewType: 'plan', sourceModelRef: model, camera: { position: [0, 0, 50], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 1000 }, level: { levelName: 'L2', elevation: 7200, elevationUnit: 'mm', sourceModelRef: model }, transformToWorld: transform };
const record = (patch: Record<string, unknown> = {}, edit = { visualReferenceOnly: true, canDirectEditComponents: false }): DesignRepresentationRecord => ({
  representationId: 'plan-l2', projectId: 'p', version: 2, contentHash: 'sha256:x', createdAt: '2026-09-25T00:00:00Z',
  representation: { representationId: 'plan-l2', kind: 'plan', sourceRef: { sourceModelRef: model }, coordinateFrame: plane, viewBinding: view, coordinateTransform: transform, elementMapping: { meaning: 'visual_reference', hasObjectMapping: false }, ...patch },
  sources: [{ artifactRef: model, availability: 'available' }], componentEdit: edit,
} as unknown as DesignRepresentationRecord);

test('a representation states its exact source, view, level, units and that it is a visual reference only', () => {
  const facts = representationFacts(record(), ref => ref.artifactId === 'model-1' ? 'site.glb' : '?');
  assert.deepEqual(facts, [
    '来源 site.glb v3',
    '视图 二层平面 · level-2@1',
    '标高 L2 · 7200 mm',
    '坐标 view_2d (m) → world_3d (mm) · 单位换算 ×1000',
    '仅视觉参考：没有已验证的构件映射，批注不会修改原构件',
  ]);
  const mapped = representationFacts(record({ elementMapping: { meaning: 'bim_element_mapped', hasObjectMapping: true, elementMap: { 'wall-1': 'o1', 'wall-2': 'o2' } } }, { visualReferenceOnly: false, canDirectEditComponents: true }), () => 'site.glb');
  assert.match(mapped.at(-1)!, /^已声明构件映射（2 个）；修改原构件前仍须核验/, 'editability only as the service reports it');
  const unavailable = record(); unavailable.sources = [{ artifactRef: model, availability: 'unavailable' }];
  assert.equal(representationFacts(unavailable, () => 'site.glb')[0], '来源 site.glb v3（当前不可用）');
});

test('annotations target the view plane frame; sheets offer each viewport view; restore text comes from the service', () => {
  const plan = record();
  assert.deepEqual(annotationFrame(plan, representationViews(plan)[0]! as never), plane);
  const sheet = record({ kind: 'sheet', viewBinding: undefined, coordinateTransform: undefined, coordinateFrame: { system: 'sheet_2d', unit: 'mm', dimension: 2 }, sheetPageMapping: { sheetArtifactRef: { artifactId: 'pdf', version: 1 }, pageNumber: 2, viewports: [{ viewportId: 'vp', viewSnapshot: view }, { viewportId: 'vp2', viewSnapshot: { ...view, viewId: 'sec-a', viewType: 'section' } }] } });
  assert.deepEqual(representationViews(sheet).map(value => value.viewId), ['level-2', 'sec-a']);
  assert.ok(representationFacts(sheet, () => 'x').includes('图纸第 2 页 · 2 个视口，各自固定视图版本'));
  assert.equal(annotationFrame(sheet, { ...view, transformToWorld: undefined } as never), undefined, 'a sheet frame is not a view plane');
  const resolved = { restored: { camera: view.camera, worldPositionStatus: 'resolved', restoredWorldPosition: [1100, 2200, 7500], worldFrame: world } } as unknown as DesignRepresentationAnnotationRecord;
  assert.equal(restoredText(resolved), '世界坐标 (1100, 2200, 7500) mm');
  const unresolved = { restored: { camera: view.camera, worldPositionStatus: 'unresolved', unresolvedReason: '无法解算：缺少显式视图平面到世界坐标的变换。' } } as unknown as DesignRepresentationAnnotationRecord;
  assert.equal(restoredText(unresolved), '无法解算：缺少显式视图平面到世界坐标的变换。');
});

test('the suggested representation kind is the model card default and listed first; no matching kind changes nothing', () => {
  const plan = record(), section = record({ representationId: 'sec-a', kind: 'section', viewBinding: { ...view, viewId: 'sec-a', viewType: 'section', camera: { ...view.camera, position: [9, 9, 9] } } });
  section.representationId = 'sec-a';
  assert.equal(suggestedRecord([plan, section], 'section'), section);
  assert.deepEqual(suggestedCamera(suggestedRecord([plan, section], 'section'))?.position, [9, 9, 9]);
  assert.deepEqual(orderedRecords([plan, section], 'section'), [section, plan]);
  assert.equal(suggestedRecord([plan, section], 'elevation'), undefined);
  assert.equal(suggestedRecord([plan, section], undefined), undefined);
  assert.equal(suggestedRecord([plan], 'table'), undefined, 'a table is an anchor representation');
  assert.deepEqual(orderedRecords([plan, section], undefined), [plan, section]);
  assert.equal(suggestedCamera(undefined), undefined);
});
