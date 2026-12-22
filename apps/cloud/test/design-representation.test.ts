// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import * as d from '../src/canvas/design-representation.js';
import { validateDesignRepresentation as reexported } from '../src/canvas/model-view-validation.js';

const source = { artifactId: 'model', version: 2 };
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const plane: d.CoordinateFrame = { system: 'view_2d', unit: 'm', dimension: 2, name: 'plan' };
const world: d.CoordinateFrame = { system: 'world_3d', unit: 'mm', dimension: 3 };
function transform(): d.CoordinateTransform {
  return { fromFrame: { ...plane }, toFrame: { ...world }, matrix: [...identity], unitScale: 1000 };
}
function view(): d.DesignViewBinding {
  return {
    viewId: 'plan', viewVersion: 1, viewType: 'plan', sourceModelRef: { ...source },
    camera: { position: [0, 0, 50], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 1000 },
    level: { levelName: 'L2', elevation: 7200, elevationUnit: 'mm', sourceModelRef: { ...source } },
    transformToWorld: { ...transform(), matrix: [1, 0, 0, 100, 0, 1, 0, 200, 0, 0, 1, 7500, 0, 0, 0, 1] },
  };
}
function annotation(): d.DesignAnnotation {
  return { annotationId: 'a', targetViewId: 'plan', targetViewVersion: 1, sourceModelRef: { ...source }, positionFrame: { ...plane }, position2D: [1, 2] };
}
function viewport(): d.SheetViewportMapping {
  return { viewportId: 'vp', viewId: 'plan', viewVersion: 1, sourceModelRef: { ...source }, viewSnapshot: view(), pageRect: { x: 10, y: 20, width: 200, height: 100, unit: 'mm' }, scaleRatio: { model: 100, sheet: 1 } };
}
function sheet(): d.SheetPageMapping {
  return { sheetArtifactRef: { artifactId: 'pdf', version: 3 }, pageNumber: 1, pageSize: { width: 420, height: 297, unit: 'mm' }, viewports: [viewport()] };
}
function representation(): d.DesignRepresentation {
  const v = view();
  return { representationId: 'rep', kind: 'plan', sourceRef: { sourceModelRef: { ...source } }, coordinateFrame: { ...plane }, viewBinding: v, coordinateTransform: structuredClone(v.transformToWorld!), elementMapping: { meaning: 'visual_reference', hasObjectMapping: false } };
}
const mapped: d.ElementMappingDeclaration = { meaning: 'bim_element_mapped', hasObjectMapping: true, claimsDirectComponentEdit: true, elementMap: { line: 'component' } };
const cut: d.CutBinding = { cutPlane: { origin: [0, 0, 7200], normal: [0, 0, 1] }, unit: 'mm', sourceModelRef: source };
function close(actual: number[] | undefined, expected: number[]) {
  assert.ok(actual);
  assert.equal(actual.length, expected.length);
  actual.forEach((n, i) => assert.ok(Math.abs(n - expected[i]!) < 1e-8, `${actual} != ${expected}`));
}
// Unknown-input probes deliberately bypass static typing to exercise runtime boundaries.
const unsafe = (value: unknown): any => value;

test('source validators: exact version, freshness and malformed references', () => {
  d.validateDesignSourceRef({ sourceModelRef: source });
  d.verifySourceFreshness({ sourceModelRef: source }, { ...source });
  for (const ref of [null, {}, { artifactId: '', version: 1 }, { artifactId: 'm', version: 0 }, { artifactId: 'm', version: 1.5 }, { artifactId: 'm', version: NaN }]) {
    assert.throws(() => d.validateDesignSourceRef({ sourceModelRef: ref }));
  }
  assert.throws(() => d.validateDesignSourceRef(null));
  for (const ref of [{ ...source, version: 3 }, { ...source, artifactId: 'other' }, null]) assert.throws(() => d.verifySourceFreshness({ sourceModelRef: source }, unsafe(ref)));
});

test('unit conversion and frame validation: finite values, own units, shape and dimensions', () => {
  assert.equal(d.convertLengthUnit(1, 'm', 'mm'), 1000);
  close([d.convertLengthUnit(1, 'ft', 'in')], [12]);
  for (const n of [NaN, Infinity]) assert.throws(() => d.convertLengthUnit(n, 'm', 'mm'));
  assert.throws(() => d.convertLengthUnit(1, unsafe('toString'), 'm'));
  assert.throws(() => d.convertLengthUnit(Number.MAX_VALUE, 'm', 'mm'));
  d.validateCoordinateFrame(plane);
  for (const frame of [null, { ...plane, unit: 'toString' }, { ...plane, system: 'bad' }, { ...plane, dimension: 3 }, { ...plane, name: '' }]) assert.throws(() => d.validateCoordinateFrame(frame));
});

test('matrix exports: direct determinant/inverse coverage and relative numerical range', () => {
  assert.equal(d.matrixDeterminant4x4(identity), 1);
  assert.deepEqual(d.matrixInverse4x4(identity), identity);
  const tiny = [0.0001, 0, 0, 0, 0, 0.0001, 0, 0, 0, 0, 0.0001, 0, 0, 0, 0, 1];
  close(d.matrixInverse4x4(tiny), [10000, 0, 0, 0, 0, 10000, 0, 0, 0, 0, 10000, 0, 0, 0, 0, 1]);
  const t = { ...transform(), fromFrame: world, unitScale: 1, matrix: tiny };
  assert.equal(d.verifyTransformReversibility(t).invertible, true);
  for (const bad of [[], [...identity.slice(0, 15), NaN], Array(16)]) {
    assert.throws(() => d.matrixDeterminant4x4(bad));
    assert.throws(() => d.matrixInverse4x4(bad));
  }
  const singular = identity.map((n, i) => i === 5 ? 0 : n);
  assert.equal(d.matrixDeterminant4x4(singular), 0);
  assert.throws(() => d.matrixInverse4x4(singular));
  assert.throws(() => d.verifyTransformReversibility({ ...t, matrix: singular }));
  assert.throws(() => d.matrixInverse4x4(identity.map((n, i) => i === 0 ? 1e-13 : n)), /condition estimate/);
});

test('transforms: unitScale participates in xyz, translation and inverse order', () => {
  const t = transform();
  d.validateCoordinateTransform(t);
  assert.deepEqual(d.transformPoint([1, 0, 0], t), [1000, 0, 0]);
  assert.deepEqual(d.inverseTransformPoint([1000, 0, 0], t), [1, 0, 0]);
  t.matrix = [0, -2, 0, 100, 2, 0, 0, 200, 0, 0, 2, 300, 0, 0, 0, 1];
  assert.deepEqual(d.transformPoint([1, 2, 3], t), [-3900, 2200, 6300]);
  close(d.inverseTransformPoint([-3900, 2200, 6300], t), [1, 2, 3]);
  assert.equal(d.verifyTransformReversibility(t).invertible, true);
  for (const bad of [{ ...t, unitScale: undefined }, { ...t, unitScale: 100 }, { ...t, unitScale: NaN }, { ...t, unitScale: '1000' }, { ...t, matrix: identity.map((n, i) => i === 12 ? 1 : n) }, { ...t, matrix: [] }]) {
    assert.throws(() => d.validateCoordinateTransform(bad));
    assert.throws(() => d.transformPoint([1, 2, 3], unsafe(bad)));
    assert.throws(() => d.inverseTransformPoint([1, 2, 3], unsafe(bad)));
  }
  for (const bad of [[NaN, 0, 0], [1, 2], [Number.MAX_VALUE, 0, 0]]) assert.throws(() => d.transformPoint(unsafe(bad), t));
  assert.throws(() => d.inverseTransformPoint([Infinity, 0, 0], t));
  assert.throws(() => d.inverseTransformPoint([0, 0, 0], { ...t, matrix: identity.map((n, i) => i === 0 ? 0 : n) }));
  for (const options of [{ tolerance: NaN }, { tolerance: 0 }, { tolerance: -1 }, { tolerance: 2 }, { testPoints: [] }, { testPoints: [[NaN, 0, 0]] }]) assert.throws(() => d.verifyTransformReversibility(t, unsafe(options)));
});

test('level, cut and view validators: structure, scalar parameters and source equality', () => {
  d.validateLevelBinding(view().level);
  for (const bad of [null, { ...view().level, levelName: ' ' }, { ...view().level, elevation: NaN }, { ...view().level, elevationUnit: 'toString' }]) assert.throws(() => d.validateLevelBinding(bad));
  d.validateCutBinding(cut);
  for (const bad of [{ ...cut, cutOffset: NaN }, { ...cut, depth: -1 }, { ...cut, depth: Infinity }, { ...cut, cutPlane: { origin: [0, 0], normal: [0, 0, 1] } }, { ...cut, cutPlane: { origin: [0, 0, 0], normal: [0, 0, 0] } }, { ...cut, cutPlane: { origin: [0, 0, 0], normal: [0, NaN, 1] } }]) assert.throws(() => d.validateCutBinding(bad));
  d.validateDesignViewBinding(view());
  for (const patch of [{ position: [1, 2] }, { target: [NaN, 0, 0] }, { up: [0, 0, 1] }, { fov: NaN }, { fov: 180 }, { near: -1 }, { far: Infinity }, { far: 0.01 }, { aspect: 0 }, { orthographic: 'true' }]) assert.throws(() => d.validateDesignViewBinding({ ...view(), camera: { ...view().camera, ...patch } }));
  assert.throws(() => d.validateDesignViewBinding({ ...view(), viewVersion: 0 }));
  assert.throws(() => d.validateDesignViewBinding({ ...view(), level: { ...view().level, sourceModelRef: { ...source, version: 1 } } }));
  assert.throws(() => d.validateDesignViewBinding({ ...view(), cut: { ...cut, sourceModelRef: { ...source, version: 1 } } }));
});

test('annotation restoration: explicit xyz, cross units, rotation, tilted plane and unresolved status', () => {
  const v = view();
  const a = annotation();
  close(d.restoreAnnotationView(a, v).restoredWorldPosition, [1100, 2200, 7500]);
  close(d.restoreAnnotationView({ ...a, positionFrame: { ...plane, unit: 'mm' }, position2D: [1000, 2000] }, v).restoredWorldPosition, [1100, 2200, 7500]);
  v.transformToWorld!.matrix = [0, -1, 0, 100, 1, 0, 0, 200, 0, 0, 1, 300, 0, 0, 0, 1];
  close(d.restoreAnnotationView(a, v).restoredWorldPosition, [-1900, 1200, 300]);
  const q = Math.SQRT1_2;
  v.transformToWorld!.matrix = [1, 0, 0, 100, 0, q, -q, 200, 0, q, q, 300, 0, 0, 0, 1];
  close(d.restoreAnnotationView(a, v).restoredWorldPosition, [1100, 200 + 2000 * q, 300 + 2000 * q]);
  // Camera up parallel to cut normal is irrelevant: explicit basis determines the plane.
  v.cut = { ...cut, cutPlane: { origin: [0, 0, 0], normal: [0, 1, 0] } };
  v.transformToWorld!.matrix = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
  close(d.restoreAnnotationView(a, v).restoredWorldPosition, [1000, 0, 2000]);
  const unresolved = d.restoreAnnotationView(a, { ...v, transformToWorld: undefined });
  assert.equal(unresolved.worldPositionStatus, 'unresolved');
  assert.match(unresolved.unresolvedReason!, /无法解算/);
  assert.equal(unresolved.restoredWorldPosition, undefined);
  for (const patch of [{ targetViewId: 'other' }, { targetViewVersion: 2 }, { sourceModelRef: { ...source, version: 1 } }, { position2D: [NaN, 0] }, { positionFrame: { ...plane, name: 'other' } }, { region: { x: NaN, y: 0, width: 1, height: 1 } }, { region: { x: 0.9, y: 0, width: 0.5, height: 1 } }]) assert.throws(() => d.restoreAnnotationView(unsafe({ ...a, ...patch }), v));
  assert.throws(() => d.restoreAnnotationView(a, { ...v, transformToWorld: { ...v.transformToWorld!, matrix: identity.map((n, i) => i === 5 ? 0 : n) } }));
});

test('page validation: finite bounds, exact snapshot identity and conflicts', () => {
  d.validateSheetPageMapping(sheet());
  for (const key of ['width', 'height']) assert.throws(() => d.validateSheetPageMapping({ ...sheet(), pageSize: { ...sheet().pageSize, [key]: NaN } }));
  for (const key of ['x', 'y', 'width', 'height']) assert.throws(() => d.validateSheetPageMapping({ ...sheet(), viewports: [{ ...viewport(), pageRect: { ...viewport().pageRect, [key]: NaN } }] }));
  for (const patch of [{ viewSnapshot: undefined }, { viewId: 'dangling' }, { viewVersion: 2 }, { sourceModelRef: { ...source, version: 3 } }, { sourceModelRef: { ...source, artifactId: 'other' } }, { scaleRatio: { model: NaN, sheet: 1 } }, { scaleRatio: { model: 1, sheet: 0 } }, { pageRect: { ...viewport().pageRect, x: 400 } }]) assert.throws(() => d.validateSheetPageMapping({ ...sheet(), viewports: [{ ...viewport(), ...patch }] }));
  assert.throws(() => d.validateSheetPageMapping({ ...sheet(), pageNumber: 0 }));
  const conflict = viewport();
  conflict.viewportId = 'vp2';
  conflict.viewSnapshot.camera.fov = 60;
  assert.throws(() => d.validateSheetPageMapping({ ...sheet(), viewports: [viewport(), conflict] }), /conflicting snapshots/);
});

test('trace exports and rectangle normalization: positive and rejected inputs', () => {
  const s = sheet();
  s.viewports.push({ ...viewport(), viewportId: 'vp2' });
  assert.deepEqual(d.traceSheetToModelViews(s), ['plan']);
  assert.throws(() => d.traceSheetToModelViews({ ...s, pageNumber: 0 }));
  assert.equal(d.traceModelViewToSheets('plan', [s]).length, 2);
  assert.deepEqual(d.traceModelViewToSheets('missing', [s]), []);
  assert.throws(() => d.traceModelViewToSheets(' ', [s]));
  assert.throws(() => d.traceModelViewToSheets('plan', [{ ...s, pageNumber: 0 }]));
  const conflict = sheet();
  conflict.viewports[0]!.viewSnapshot.sourceModelRef.version = 3;
  conflict.viewports[0]!.sourceModelRef.version = 3;
  conflict.viewports[0]!.viewSnapshot.level = undefined;
  assert.throws(() => d.traceModelViewToSheets('plan', [s, conflict]), /conflicting snapshots/);
  assert.deepEqual(d.mapPagePointToView([110, 70], viewport()), [0.5, 0.5]);
  assert.throws(() => d.mapPagePointToView([0, 0], viewport()));
  assert.throws(() => d.mapPagePointToView([NaN, 0], viewport()));
  assert.throws(() => d.mapPagePointToView([0, 0], { ...viewport(), pageRect: { ...viewport().pageRect, width: 0 } }));
});

test('edit guard: malformed mapping, inherited keys, unknown target and read-only declarations', () => {
  assert.equal(d.validateElementMappingDeclaration(mapped).canDirectEditComponents, true);
  assert.doesNotMatch(d.validateElementMappingDeclaration(mapped).statusMessage, /已验证/);
  assert.deepEqual(d.assertDirectComponentEditAllowed(mapped, 'line'), { targetComponentId: 'component' });
  const visual = { meaning: 'visual_reference', hasObjectMapping: false };
  assert.equal(d.validateElementMappingDeclaration(visual).canDirectEditComponents, false);
  for (const patch of [{ elementMap: {} }, { elementMap: { line: '' } }, { elementMap: { line: ' ' } }, { elementMap: { ' ': 'component' } }, { elementMap: { line: 1 } }, { elementMap: [] }, { elementMap: Object.create({ line: 'component' }) }, { hasObjectMapping: 'true' }, { claimsDirectComponentEdit: 1 }, { meaning: 'other' }, { meaning: 'visual_reference' }]) assert.throws(() => d.validateElementMappingDeclaration({ ...mapped, ...patch }));
  const accessor = Object.defineProperty({}, 'line', { enumerable: true, get: () => 'component' });
  assert.throws(() => d.validateElementMappingDeclaration({ ...mapped, elementMap: accessor }));
  for (const id of ['toString', 'constructor', '__proto__', 'missing', '', undefined]) assert.throws(() => d.assertDirectComponentEditAllowed(mapped, id));
  const readonly = { ...mapped, claimsDirectComponentEdit: false };
  assert.equal(d.validateElementMappingDeclaration(readonly).canDirectEditComponents, false);
  assert.throws(() => d.assertDirectComponentEditAllowed(readonly, 'line'));
  assert.throws(() => d.assertDirectComponentEditAllowed(unsafe(visual), 'line'));
});

test('aggregate: required mappings, kind, source and frame endpoints', () => {
  d.validateDesignRepresentation(representation());
  reexported(representation());
  const pageRep = { ...representation(), kind: 'sheet', viewBinding: undefined, coordinateTransform: undefined, coordinateFrame: { system: 'sheet_2d', dimension: 2, unit: 'mm' }, sheetPageMapping: sheet() };
  d.validateDesignRepresentation(pageRep);
  for (const patch of [{ kind: 'bad' }, { viewBinding: undefined }, { coordinateTransform: undefined }, { coordinateFrame: { ...plane, unit: 'mm' } }, { viewBinding: { ...view(), sourceModelRef: { ...source, version: 3 }, level: undefined } }, { viewBinding: { ...view(), viewType: 'section' } }]) assert.throws(() => d.validateDesignRepresentation({ ...representation(), ...patch }));
  assert.throws(() => d.validateDesignRepresentation({ ...pageRep, sheetPageMapping: undefined }));
  assert.throws(() => d.validateDesignRepresentation({ ...pageRep, sourceRef: { sourceModelRef: { ...source, version: 3 } } }));
  assert.throws(() => d.validateDesignRepresentation({ ...representation(), coordinateTransform: transform() }));
});

test('JSON codec roundtrip preserves snapshot and annotation resolution (not production persistence)', () => {
  const loaded = JSON.parse(JSON.stringify({ representation: representation(), annotation: annotation(), sheet: sheet() }));
  d.validateDesignRepresentation(loaded.representation);
  d.validateSheetPageMapping(loaded.sheet);
  close(d.restoreAnnotationView(loaded.annotation, loaded.sheet.viewports[0].viewSnapshot).restoredWorldPosition, [1100, 2200, 7500]);
  loaded.annotation.targetViewVersion++;
  assert.throws(() => d.restoreAnnotationView(loaded.annotation, loaded.representation.viewBinding));
});
