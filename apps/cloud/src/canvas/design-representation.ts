// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CanvasModelView, ArtifactRef } from '@aimo/contracts';
import { fail } from '../store.js';
import { validateModelViewGeometry } from './model-view-validation.js';

// The re-export cycle contains only function declarations; no eager calls.
function requireValid(ok: unknown, code: string, message: string): asserts ok {
  if (!ok) fail(400, code, 'validation', message);
}
function finiteVector(value: unknown, size: number): value is number[] {
  return Array.isArray(value) && value.length === size && Array.from(value).every(Number.isFinite);
}
function validUnit(value: unknown): value is LengthUnit {
  return typeof value === 'string' && Object.hasOwn(LENGTH_UNIT_FACTORS, value);
}
function sameFrame(a: CoordinateFrame, b: CoordinateFrame): boolean {
  return a.system === b.system && a.dimension === b.dimension && a.unit === b.unit && a.name === b.name;
}
function sameRef(a: ArtifactRef, b: ArtifactRef): boolean {
  return a.artifactId === b.artifactId && a.version === b.version;
}
function finiteResult(value: number): number {
  requireValid(Number.isFinite(value), 'numeric_unreliable', 'Result is not finite; numerical range is unsupported.');
  return value;
}


/**
 * Supported physical length units.
 */
export type LengthUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft';

/**
 * Standard unit conversion scale factors relative to meter (SI base unit).
 */
export const LENGTH_UNIT_FACTORS: Readonly<Record<LengthUnit, number>> = Object.freeze({
  m: 1.0,
  cm: 0.01,
  mm: 0.001,
  in: 0.0254,
  ft: 0.3048,
});

/**
 * Convert a physical scalar length value from one unit to another.
 */
export function convertLengthUnit(value: number, from: LengthUnit, to: LengthUnit): number {
  requireValid(Number.isFinite(value) && validUnit(from) && validUnit(to), 'coordinate_unit_invalid', 'Finite length and supported units are required.');
  return finiteResult(value * (LENGTH_UNIT_FACTORS[from] / LENGTH_UNIT_FACTORS[to]));
}

/**
 * Types of coordinate systems.
 */
export type CoordinateSystemType =
  | 'world_3d'
  | 'model_3d'
  | 'cut_plane_2d'
  | 'view_2d'
  | 'sheet_2d'
  | 'page_normalized_2d'
  | 'custom';

/**
 * Coordinate frame specification with explicit system type, unit, and dimension.
 */
export interface CoordinateFrame {
  system: CoordinateSystemType;
  unit: LengthUnit;
  dimension: 2 | 3;
  name?: string;
}

/**
 * Coordinate transform linking two frames with an explicit 4x4 affine matrix.
 * Matrix is row-major. Effective transform is M * diag(unitScale, unitScale, unitScale, 1).
 * M translations are in target units; its linear part excludes physical unit conversion.
 */
export interface CoordinateTransform {
  fromFrame: CoordinateFrame;
  toFrame: CoordinateFrame;
  matrix: number[];
  unitScale?: number;
}

/**
 * Exact source reference to the upstream 3D model artifact.
 * File name alone is disallowed.
 */
export interface DesignSourceRef {
  sourceModelRef: ArtifactRef;
  sourcePath?: string;
  displayName?: string;
  createdAt?: string;
}

/**
 * Level / elevation binding anchored to a specific source model version.
 */
export interface LevelBinding {
  levelId?: string;
  levelName: string;
  elevation: number;
  elevationUnit: LengthUnit;
  sourceModelRef: ArtifactRef;
}

/**
 * Cut / section plane binding anchored to a specific source model version.
 */
export interface CutBinding {
  cutPlane: {
    origin: [number, number, number];
    normal: [number, number, number];
  };
  cutOffset?: number;
  depth?: number;
  unit: LengthUnit;
  sourceModelRef: ArtifactRef;
}

/**
 * View types for architectural representations.
 */
export type ViewType = 'plan' | 'section' | 'elevation' | 'detail' | 'model_view';

/**
 * View binding with camera parameters, optional level/cut bindings, and exact source model version.
 */
export interface DesignViewBinding {
  viewId: string;
  viewVersion: number;
  viewName?: string;
  viewType: ViewType;
  sourceModelRef: ArtifactRef;
  camera: {
    position: [number, number, number];
    target: [number, number, number];
    up: [number, number, number];
    fov: number;
    near: number;
    far: number;
    aspect?: number;
    orthographic?: boolean;
  };
  level?: LevelBinding;
  cut?: CutBinding;
  transformToWorld?: CoordinateTransform;
}

/**
 * Annotation on a view or drawing sheet.
 */
export interface DesignAnnotation {
  annotationId: string;
  targetViewId: string;
  sourceModelRef: ArtifactRef;
  targetViewVersion: number;
  // Local X/Y on the explicit view plane, Z=0, in positionFrame.unit.
  positionFrame: CoordinateFrame;
  position2D: [number, number];
  region?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  note?: string;
  createdAt?: string;
}

/**
 * Restored view context allowing annotations to navigate back to exact view state.
 */
export interface RestoredViewContext {
  viewId: string;
  viewType: ViewType;
  sourceModelRef: ArtifactRef;
  camera: DesignViewBinding['camera'];
  level?: LevelBinding;
  cut?: CutBinding;
  region?: DesignAnnotation['region'];
  worldPositionStatus: 'resolved' | 'unresolved';
  unresolvedReason?: string;
  worldFrame?: CoordinateFrame;
  restoredWorldPosition?: [number, number, number];
}

/**
 * Viewport placed on a sheet page.
 */
export interface SheetViewportMapping {
  viewportId: string;
  viewId: string;
  viewVersion: number;
  sourceModelRef: ArtifactRef;
  // Embedded versioned snapshot resolves the reference without a mutable view registry.
  viewSnapshot: DesignViewBinding;
  pageRect: {
    x: number;
    y: number;
    width: number;
    height: number;
    unit: LengthUnit;
  };
  scaleRatio?: {
    model: number;
    sheet: number;
  };
  transformToPage?: CoordinateTransform;
}

/**
 * PDF / drawing sheet page mapping to model views.
 */
export interface SheetPageMapping {
  sheetArtifactRef: ArtifactRef;
  pageNumber: number;
  pageSize: {
    width: number;
    height: number;
    unit: LengthUnit;
  };
  viewports: SheetViewportMapping[];
}

/**
 * Semantic meaning of representation.
 */
export type RepresentationMeaning = 'visual_reference' | 'bim_element_mapped';

/**
 * Declaration of element-to-object mapping capabilities.
 */
export interface ElementMappingDeclaration {
  meaning: RepresentationMeaning;
  hasObjectMapping: boolean;
  elementMap?: Record<string, string>;
  claimsDirectComponentEdit?: boolean;
}

/**
 * Unified design representation record.
 */
export interface DesignRepresentation {
  representationId: string;
  kind: 'plan' | 'section' | 'elevation' | 'sheet' | 'model_view';
  sourceRef: DesignSourceRef;
  coordinateFrame: CoordinateFrame;
  viewBinding?: DesignViewBinding;
  coordinateTransform?: CoordinateTransform;
  sheetPageMapping?: SheetPageMapping;
  elementMapping: ElementMappingDeclaration;
}

// ==========================================
// 1. Source Precision Validation & Functions
// ==========================================

export function validateDesignSourceRef(source: unknown): asserts source is DesignSourceRef {
  if (!source || typeof source !== 'object') {
    fail(400, 'design_source_invalid', 'validation', 'Design representation source must be an object.');
  }
  const s = source as Record<string, unknown>;
  const modelRef = s.sourceModelRef as Record<string, unknown> | undefined;
  if (
    !modelRef ||
    typeof modelRef !== 'object' ||
    typeof modelRef.artifactId !== 'string' ||
    !modelRef.artifactId.trim() ||
    typeof modelRef.version !== 'number' ||
    !Number.isSafeInteger(modelRef.version) ||
    modelRef.version <= 0
  ) {
    fail(
      400,
      'design_source_invalid',
      'validation',
      'Exact source model artifact ID and positive integer version are required; file name alone is not acceptable.'
    );
  }
}

export function verifySourceFreshness(source: DesignSourceRef, currentModelRef: ArtifactRef): void {
  validateDesignSourceRef(source);
  validateDesignSourceRef({ sourceModelRef: currentModelRef });
  if (source.sourceModelRef.artifactId !== currentModelRef.artifactId) {
    fail(
      400,
      'source_artifact_mismatch',
      'validation',
      `Representation source artifact '${source.sourceModelRef.artifactId}' does not match target artifact '${currentModelRef.artifactId}'.`
    );
  }
  if (source.sourceModelRef.version !== currentModelRef.version) {
    fail(
      400,
      'source_version_stale',
      'validation',
      `Representation source version ${source.sourceModelRef.version} is stale (current version is ${currentModelRef.version}).`
    );
  }
}

// ==========================================
// 2. Units & Coordinate Transform
// ==========================================

export function matrixDeterminant4x4(m: readonly number[]): number {
  if (!finiteVector(m, 16)) {
    fail(400, 'transform_matrix_invalid', 'validation', 'Transform matrix must have exactly 16 elements (4x4).');
  }
  const m00 = m[0]!, m01 = m[1]!, m02 = m[2]!, m03 = m[3]!;
  const m10 = m[4]!, m11 = m[5]!, m12 = m[6]!, m13 = m[7]!;
  const m20 = m[8]!, m21 = m[9]!, m22 = m[10]!, m23 = m[11]!;
  const m30 = m[12]!, m31 = m[13]!, m32 = m[14]!, m33 = m[15]!;

  const b00 = m00 * m11 - m01 * m10;
  const b01 = m00 * m12 - m02 * m10;
  const b02 = m00 * m13 - m03 * m10;
  const b03 = m01 * m12 - m02 * m11;
  const b04 = m01 * m13 - m03 * m11;
  const b05 = m02 * m13 - m03 * m12;
  const b06 = m20 * m31 - m21 * m30;
  const b07 = m20 * m32 - m22 * m30;
  const b08 = m20 * m33 - m23 * m30;
  const b09 = m21 * m32 - m22 * m31;
  const b10 = m21 * m33 - m23 * m31;
  const b11 = m22 * m33 - m23 * m32;

  return finiteResult(b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06);
}

export function matrixInverse4x4(m: readonly number[]): number[] {
  requireValid(finiteVector(m, 16), 'transform_matrix_invalid', 'Matrix must contain 16 finite numbers.');
  // Scaled partial pivoting avoids an absolute determinant cutoff.
  const rows = Array.from({ length: 4 }, (_, r) => [...m.slice(r * 4, r * 4 + 4), ...Array.from({ length: 4 }, (_, c) => +(r === c))]);
  const scales = rows.map(row => Math.max(...row.slice(0, 4).map(Math.abs)));
  for (let c = 0; c < 4; c++) {
    let pivot = c;
    for (let r = c + 1; r < 4; r++) {
      if (Math.abs(rows[r]![c]!) / scales[r]! > Math.abs(rows[pivot]![c]!) / scales[pivot]!) pivot = r;
    }
    requireValid(scales[pivot]! > 0 && Math.abs(rows[pivot]![c]!) / scales[pivot]! > 1e-14,
      'transform_singular', 'Matrix is singular or non-invertible within the supported relative pivot range (1e-14).');
    [rows[c], rows[pivot]] = [rows[pivot]!, rows[c]!];
    [scales[c], scales[pivot]] = [scales[pivot]!, scales[c]!];
    const divisor = rows[c]![c]!;
    rows[c] = rows[c]!.map(n => finiteResult(n / divisor));
    for (let r = 0; r < 4; r++) {
      if (r === c) continue;
      const factor = rows[r]![c]!;
      rows[r] = rows[r]!.map((n, j) => finiteResult(n - factor * rows[c]![j]!));
    }
  }
  const inverse = rows.flatMap(row => row.slice(4));
  const norm = (v: readonly number[]) => Math.max(...Array.from({ length: 4 }, (_, r) => v.slice(r * 4, r * 4 + 4).reduce((sum, n) => sum + Math.abs(n), 0)));
  requireValid(finiteResult(norm(m) * norm(inverse)) <= 1e12, 'numeric_unreliable', 'Matrix condition estimate exceeds supported range (1e12).');
  return inverse;
}

function applyMatrix(point: [number, number, number], matrix: readonly number[]): [number, number, number] {
  requireValid(finiteVector(point, 3), 'transform_point_invalid', 'Point must contain three finite coordinates.');
  return [0, 1, 2].map(r => finiteResult(matrix[r * 4]! * point[0] + matrix[r * 4 + 1]! * point[1] + matrix[r * 4 + 2]! * point[2] + matrix[r * 4 + 3]!)) as [number, number, number];
}

export function transformPoint(point: [number, number, number], transform: CoordinateTransform): [number, number, number] {
  validateCoordinateTransform(transform);
  requireValid(finiteVector(point, 3), 'transform_point_invalid', 'Point must contain three finite coordinates.');
  const scale = transform.unitScale ?? 1;
  return applyMatrix(point.map(n => finiteResult(n * scale)) as [number, number, number], transform.matrix);
}

export function inverseTransformPoint(point: [number, number, number], transform: CoordinateTransform): [number, number, number] {
  validateCoordinateTransform(transform);
  const p = applyMatrix(point, matrixInverse4x4(transform.matrix));
  return p.map(n => finiteResult(n / (transform.unitScale ?? 1))) as [number, number, number];
}

export function validateCoordinateFrame(frame: unknown): asserts frame is CoordinateFrame {
  if (!frame || typeof frame !== 'object') {
    fail(400, 'coordinate_frame_invalid', 'validation', 'Coordinate frame must be an object.');
  }
  const f = frame as Record<string, unknown>;
  const validSystems: CoordinateSystemType[] = [
    'world_3d',
    'model_3d',
    'cut_plane_2d',
    'view_2d',
    'sheet_2d',
    'page_normalized_2d',
    'custom',
  ];
  if (!validSystems.includes(f.system as CoordinateSystemType)) {
    fail(400, 'coordinate_frame_invalid', 'validation', `Invalid coordinate system: '${f.system}'.`);
  }
  if (!validUnit(f.unit)) {
    fail(400, 'coordinate_unit_invalid', 'validation', `Invalid coordinate unit: '${f.unit}'.`);
  }
  requireValid(f.name === undefined || (typeof f.name === 'string' && !!f.name.trim()), 'coordinate_frame_invalid', 'Frame name must be non-empty.');
  requireValid(f.system === 'custom' || f.dimension === (String(f.system).endsWith('_3d') ? 3 : 2), 'coordinate_frame_invalid', 'System and dimension must agree.');
  if (f.dimension !== 2 && f.dimension !== 3) {
    fail(400, 'coordinate_frame_invalid', 'validation', `Coordinate frame dimension must be 2 or 3, received ${f.dimension}.`);
  }
}

export function validateCoordinateTransform(transform: unknown): asserts transform is CoordinateTransform {
  if (!transform || typeof transform !== 'object') {
    fail(400, 'coordinate_transform_invalid', 'validation', 'Coordinate transform must be an object.');
  }
  const t = transform as Record<string, unknown>;
  validateCoordinateFrame(t.fromFrame);
  validateCoordinateFrame(t.toFrame);

  const fromFrame = t.fromFrame as CoordinateFrame;
  const toFrame = t.toFrame as CoordinateFrame;

  if (!finiteVector(t.matrix, 16)) {
    fail(400, 'transform_matrix_invalid', 'validation', 'Transform matrix must be an array of 16 finite numbers.');
  }

  requireValid(t.matrix[12] === 0 && t.matrix[13] === 0 && t.matrix[14] === 0 && t.matrix[15] === 1, 'transform_matrix_invalid', 'Affine matrix last row must be [0,0,0,1].');
  requireValid(t.unitScale === undefined || (typeof t.unitScale === 'number' && Number.isFinite(t.unitScale) && t.unitScale > 0), 'coordinate_unit_scale_invalid', 'unitScale must be finite and positive.');

  // Explicit unit conversion enforcement
  const unitScale = typeof t.unitScale === 'number' ? t.unitScale : undefined;
  if (fromFrame.unit !== toFrame.unit) {
    const expectedScale = convertLengthUnit(1, fromFrame.unit, toFrame.unit);
    if (unitScale === undefined || !Number.isFinite(unitScale)) {
      fail(
        400,
        'coordinate_unit_mismatch',
        'validation',
        `Implicit unit conversion detected: fromFrame unit '${fromFrame.unit}' differs from toFrame unit '${toFrame.unit}', but unitScale was not declared.`
      );
    }
    if (Math.abs(unitScale - expectedScale) / expectedScale > 1e-5) {
      fail(
        400,
        'coordinate_unit_scale_invalid',
        'validation',
        `Declared unitScale ${unitScale} does not match expected conversion factor ${expectedScale} from '${fromFrame.unit}' to '${toFrame.unit}'.`
      );
    }
  } else if (unitScale !== undefined && Math.abs(unitScale - 1.0) > 1e-5) {
    fail(
      400,
      'coordinate_unit_scale_invalid',
      'validation',
      `Declared unitScale ${unitScale} is inconsistent with identical units '${fromFrame.unit}'.`
    );
  }
}

export function verifyTransformReversibility(
  transform: CoordinateTransform,
  options?: { testPoints?: [number, number, number][]; tolerance?: number }
): { invertible: boolean; determinant: number; maxRoundtripError: number } {
  validateCoordinateTransform(transform);
  const det = matrixDeterminant4x4(transform.matrix);
  matrixInverse4x4(transform.matrix);

  const tolerance = options?.tolerance ?? 1e-5;
  const testPoints: [number, number, number][] = options?.testPoints ?? [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [10, -5, 2],
    [100, 200, 50],
  ];

  requireValid(Number.isFinite(tolerance) && tolerance > 0 && tolerance <= 1, 'transform_options_invalid', 'Tolerance must be finite in (0,1].');
  requireValid(Array.isArray(testPoints) && testPoints.length > 0 && testPoints.every(p => finiteVector(p, 3)), 'transform_options_invalid', 'Test points must be a non-empty array of finite triples.');
  let maxRoundtripError = 0;
  for (const p of testPoints) {
    const forward = transformPoint(p, transform);
    const roundtrip = inverseTransformPoint(forward, transform);
    const err = Math.hypot(roundtrip[0]! - p[0]!, roundtrip[1]! - p[1]!, roundtrip[2]! - p[2]!);
    finiteResult(err);
    if (err > maxRoundtripError) maxRoundtripError = err;
    if (err > tolerance) {
      fail(
        400,
        'transform_irreversible',
        'validation',
        `Coordinate transform failed reversibility check at point [${p.join(', ')}]: roundtrip error ${err} exceeds tolerance ${tolerance}.`
      );
    }
  }

  return { invertible: true, determinant: det, maxRoundtripError };
}

// ==========================================
// 3. View / Level / Cut Binding & Annotations
// ==========================================

export function validateLevelBinding(level: unknown): asserts level is LevelBinding {
  if (!level || typeof level !== 'object') {
    fail(400, 'level_binding_invalid', 'validation', 'Level binding must be an object.');
  }
  const l = level as Record<string, unknown>;
  if (typeof l.levelName !== 'string' || !l.levelName.trim()) {
    fail(400, 'level_binding_invalid', 'validation', 'Level binding requires a non-empty levelName.');
  }
  if (typeof l.elevation !== 'number' || !Number.isFinite(l.elevation)) {
    fail(400, 'level_binding_invalid', 'validation', 'Level elevation must be a finite number.');
  }
  if (!validUnit(l.elevationUnit)) {
    fail(400, 'coordinate_unit_invalid', 'validation', `Invalid level elevationUnit: '${l.elevationUnit}'.`);
  }
  validateDesignSourceRef({ sourceModelRef: l.sourceModelRef });
}

export function validateCutBinding(cut: unknown): asserts cut is CutBinding {
  if (!cut || typeof cut !== 'object') {
    fail(400, 'cut_binding_invalid', 'validation', 'Cut binding must be an object.');
  }
  const c = cut as Record<string, unknown>;
  const plane = c.cutPlane as Record<string, unknown> | undefined;
  if (!plane || typeof plane !== 'object' || !Array.isArray(plane.origin) || !Array.isArray(plane.normal)) {
    fail(400, 'cut_plane_invalid', 'validation', 'Cut binding requires cutPlane with origin and normal vectors.');
  }
  if (!finiteVector(plane.origin, 3)) {
    fail(400, 'cut_plane_invalid', 'validation', 'Cut plane origin must be 3 finite coordinates.');
  }
  if (!finiteVector(plane.normal, 3)) {
    fail(400, 'cut_plane_invalid', 'validation', 'Cut plane normal must be 3 finite numbers.');
  }
  const normal = plane.normal as number[];
  const normLen = Math.hypot(normal[0]!, normal[1]!, normal[2]!);
  if (!Number.isFinite(normLen) || normLen <= 1e-6) {
    fail(400, 'cut_plane_invalid', 'validation', 'Cut plane normal must be non-zero.');
  }
  if (!validUnit(c.unit)) {
    fail(400, 'coordinate_unit_invalid', 'validation', `Invalid cut unit: '${c.unit}'.`);
  }
  requireValid(c.cutOffset === undefined || Number.isFinite(c.cutOffset), 'cut_plane_invalid', 'Cut offset must be finite.');
  requireValid(c.depth === undefined || (typeof c.depth === 'number' && Number.isFinite(c.depth) && c.depth > 0), 'cut_plane_invalid', 'Cut depth must be finite and positive.');
  validateDesignSourceRef({ sourceModelRef: c.sourceModelRef });
}

export function validateDesignViewBinding(view: unknown): asserts view is DesignViewBinding {
  if (!view || typeof view !== 'object') {
    fail(400, 'view_binding_invalid', 'validation', 'View binding must be an object.');
  }
  const v = view as Record<string, unknown>;
  if (typeof v.viewId !== 'string' || !v.viewId.trim()) {
    fail(400, 'view_binding_invalid', 'validation', 'View binding requires a non-empty viewId.');
  }
  requireValid(Number.isSafeInteger(v.viewVersion) && (v.viewVersion as number) > 0, 'view_binding_invalid', 'Immutable viewVersion must be a positive safe integer.');
  const validViewTypes: ViewType[] = ['plan', 'section', 'elevation', 'detail', 'model_view'];
  if (!validViewTypes.includes(v.viewType as ViewType)) {
    fail(400, 'view_binding_invalid', 'validation', `Invalid viewType: '${v.viewType}'.`);
  }
  validateDesignSourceRef({ sourceModelRef: v.sourceModelRef });

  const camera = v.camera as Record<string, unknown> | undefined;
  if (!camera || typeof camera !== 'object' || !Array.isArray(camera.position) || !Array.isArray(camera.target) || !Array.isArray(camera.up)) {
    fail(400, 'canvas_model_camera_invalid', 'validation', 'Camera parameters position, target, and up vectors are required.');
  }
  requireValid(finiteVector(camera.position, 3) && finiteVector(camera.target, 3) && finiteVector(camera.up, 3), 'canvas_model_camera_invalid', 'Camera vectors must be finite triples.');
  requireValid(typeof camera.near === 'number' && Number.isFinite(camera.near) && camera.near > 0 && Number.isFinite(camera.far) &&
    typeof camera.fov === 'number' && Number.isFinite(camera.fov) && camera.fov > 0 && camera.fov < 180 &&
    (camera.aspect === undefined || (typeof camera.aspect === 'number' && Number.isFinite(camera.aspect) && camera.aspect > 0)) &&
    (camera.orthographic === undefined || typeof camera.orthographic === 'boolean'), 'canvas_model_camera_invalid', 'Camera scalar parameters are invalid.');
  // Reuse the existing core geometry rule after validating unknown input shape.
  const target = camera.target as number[];
  const direction = camera.position.map((n, i) => finiteResult(n - target[i]!));
  requireValid(Number.isFinite(Math.hypot(...direction)), 'canvas_model_camera_invalid', 'Camera direction is numerically unsupported.');
  const up = camera.up;
  requireValid([direction[1]! * up[2]! - direction[2]! * up[1]!, direction[2]! * up[0]! - direction[0]! * up[2]!, direction[0]! * up[1]! - direction[1]! * up[0]!].every(Number.isFinite), 'canvas_model_camera_invalid', 'Camera cross product is numerically unsupported.');
  validateModelViewGeometry({ camera } as unknown as CanvasModelView);

  // Ensure bound level belongs to same source model and version
  if (v.level !== undefined) {
    validateLevelBinding(v.level);
    const lvlSource = (v.level as LevelBinding).sourceModelRef;
    const viewSource = v.sourceModelRef as ArtifactRef;
    if (lvlSource.artifactId !== viewSource.artifactId || lvlSource.version !== viewSource.version) {
      fail(
        400,
        'level_source_version_mismatch',
        'validation',
        `Level binding source version (${lvlSource.artifactId}:${lvlSource.version}) must match view source version (${viewSource.artifactId}:${viewSource.version}).`
      );
    }
  }

  // Ensure bound cut plane belongs to same source model and version
  if (v.cut !== undefined) {
    validateCutBinding(v.cut);
    const cutSource = (v.cut as CutBinding).sourceModelRef;
    const viewSource = v.sourceModelRef as ArtifactRef;
    if (cutSource.artifactId !== viewSource.artifactId || cutSource.version !== viewSource.version) {
      fail(
        400,
        'cut_source_version_mismatch',
        'validation',
        `Cut binding source version (${cutSource.artifactId}:${cutSource.version}) must match view source version (${viewSource.artifactId}:${viewSource.version}).`
      );
    }
  }

  if (v.transformToWorld !== undefined) {
    validateCoordinateTransform(v.transformToWorld);
    requireValid(['view_2d', 'cut_plane_2d'].includes(v.transformToWorld.fromFrame.system) && v.transformToWorld.toFrame.system === 'world_3d', 'view_frame_invalid', 'View transform must map its explicit 2D plane to world_3d.');
    verifyTransformReversibility(v.transformToWorld);
  }
}

export function restoreAnnotationView(annotation: DesignAnnotation, view: DesignViewBinding): RestoredViewContext {
  validateDesignViewBinding(view);
  if (!annotation || typeof annotation !== 'object') {
    fail(400, 'annotation_invalid', 'validation', 'Annotation must be an object.');
  }
  validateDesignSourceRef({ sourceModelRef: annotation.sourceModelRef });
  requireValid(typeof annotation.annotationId === 'string' && !!annotation.annotationId.trim() && finiteVector(annotation.position2D, 2), 'annotation_invalid', 'Annotation ID and finite position pair are required.');
  validateCoordinateFrame(annotation.positionFrame);
  requireValid(['view_2d', 'cut_plane_2d'].includes(annotation.positionFrame.system), 'annotation_invalid', 'Annotation must declare a local view plane frame.');
  requireValid(annotation.targetViewVersion === view.viewVersion, 'annotation_view_mismatch', 'Annotation view version differs from snapshot.');
  if (annotation.targetViewId !== view.viewId) {
    fail(
      400,
      'annotation_view_mismatch',
      'validation',
      `Annotation targets view '${annotation.targetViewId}' but current view is '${view.viewId}'.`
    );
  }
  if (
    annotation.sourceModelRef.artifactId !== view.sourceModelRef.artifactId ||
    annotation.sourceModelRef.version !== view.sourceModelRef.version
  ) {
    fail(
      400,
      'annotation_source_version_mismatch',
      'validation',
      `Annotation was created for source version ${annotation.sourceModelRef.artifactId}:${annotation.sourceModelRef.version}, but view is on ${view.sourceModelRef.artifactId}:${view.sourceModelRef.version}.`
    );
  }

  if (annotation.region) {
    const r = annotation.region;
    requireValid([r.x, r.y, r.width, r.height].every(Number.isFinite) && r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0, 'annotation_region_invalid', 'Annotation region must be finite and positive.');
    validateModelViewGeometry({ camera: view.camera, region: r } as unknown as CanvasModelView);
  }

  let restoredWorldPosition: [number, number, number] | undefined;
  if (view.transformToWorld) {
    const t = view.transformToWorld;
    requireValid(sameFrame({ ...annotation.positionFrame, unit: t.fromFrame.unit }, t.fromFrame), 'annotation_frame_mismatch', 'Annotation axes/frame differ from the view transform.');
    const [x, y] = annotation.position2D.map(n => convertLengthUnit(n, annotation.positionFrame.unit, t.fromFrame.unit));
    restoredWorldPosition = transformPoint([x!, y!, 0], t);
  }

  return {
    viewId: view.viewId,
    viewType: view.viewType,
    sourceModelRef: view.sourceModelRef,
    camera: { ...view.camera },
    level: view.level ? { ...view.level } : undefined,
    cut: view.cut ? { ...view.cut } : undefined,
    region: annotation.region ? { ...annotation.region } : undefined,
    restoredWorldPosition,
    worldPositionStatus: restoredWorldPosition ? 'resolved' : 'unresolved',
    unresolvedReason: restoredWorldPosition ? undefined : '无法解算：缺少显式视图平面到世界坐标的变换。',
    worldFrame: view.transformToWorld?.toFrame,
  };
}

// ==========================================
// 4. Page Mapping (PDF/Sheets to Model Views)
// ==========================================

function sameTransform(a: CoordinateTransform, b: CoordinateTransform): boolean {
  return sameFrame(a.fromFrame, b.fromFrame) && sameFrame(a.toFrame, b.toFrame) && (a.unitScale ?? 1) === (b.unitScale ?? 1) && a.matrix.every((n, i) => n === b.matrix[i]);
}

function validateViewport(vp: SheetViewportMapping): void {
  requireValid(vp && typeof vp === 'object' && typeof vp.viewportId === 'string' && !!vp.viewportId.trim(), 'sheet_viewport_invalid', 'Viewport identity is required.');
  validateDesignSourceRef({ sourceModelRef: vp.sourceModelRef });
  validateDesignViewBinding(vp.viewSnapshot);
  requireValid(vp.viewId === vp.viewSnapshot.viewId && vp.viewVersion === vp.viewSnapshot.viewVersion && sameRef(vp.sourceModelRef, vp.viewSnapshot.sourceModelRef), 'sheet_view_reference_invalid', 'Viewport must resolve to its exact view and model version snapshot.');
  requireValid(vp.viewSnapshot.transformToWorld, 'sheet_view_reference_invalid', 'Snapshot must have an explicit world transform.');
  const r = vp.pageRect;
  requireValid(r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0 && validUnit(r.unit), 'sheet_viewport_rect_invalid', 'Viewport rectangle must be finite, positive and have supported units.');
  if (vp.scaleRatio !== undefined) requireValid(vp.scaleRatio && [vp.scaleRatio.model, vp.scaleRatio.sheet].every(n => Number.isFinite(n) && n > 0), 'sheet_scale_invalid', 'Scale ratio must contain positive finite terms.');
  if (vp.transformToPage !== undefined) {
    validateCoordinateTransform(vp.transformToPage);
    requireValid(sameFrame(vp.transformToPage.fromFrame, vp.viewSnapshot.transformToWorld.fromFrame) && vp.transformToPage.toFrame.system === 'sheet_2d' && vp.transformToPage.toFrame.unit === r.unit, 'sheet_frame_invalid', 'Page transform endpoints must match view plane and rectangle units.');
    verifyTransformReversibility(vp.transformToPage);
  }
}

// Stable key ordering makes conflict detection independent of JSON property order.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}';
  return JSON.stringify(value);
}
function checkSnapshots(sheets: SheetPageMapping[]): void {
  const snapshots = new Map<string, string>();
  for (const sheet of sheets) for (const vp of sheet.viewports) {
    const key = canonical([vp.viewId, vp.viewVersion]);
    const snapshot = canonical(vp.viewSnapshot);
    requireValid(!snapshots.has(key) || snapshots.get(key) === snapshot, 'sheet_view_version_conflict', 'One immutable view identity cannot resolve to conflicting snapshots.');
    snapshots.set(key, snapshot);
  }
}

export function validateSheetPageMapping(sheet: unknown): asserts sheet is SheetPageMapping {
  if (!sheet || typeof sheet !== 'object') {
    fail(400, 'sheet_mapping_invalid', 'validation', 'Sheet mapping must be an object.');
  }
  const s = sheet as Record<string, unknown>;
  validateDesignSourceRef({ sourceModelRef: s.sheetArtifactRef });

  if (typeof s.pageNumber !== 'number' || !Number.isInteger(s.pageNumber) || s.pageNumber <= 0) {
    fail(400, 'sheet_page_invalid', 'validation', 'Sheet pageNumber must be a positive integer (>= 1).');
  }

  const size = s.pageSize as Record<string, unknown> | undefined;
  if (!size || typeof size !== 'object' || typeof size.width !== 'number' || !Number.isFinite(size.width) || typeof size.height !== 'number' || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) {
    fail(400, 'sheet_page_size_invalid', 'validation', 'Sheet pageSize must have positive width and height.');
  }
  if (!validUnit(size.unit)) {
    fail(400, 'coordinate_unit_invalid', 'validation', `Invalid sheet pageSize unit: '${size.unit}'.`);
  }

  if (!Array.isArray(s.viewports) || s.viewports.length === 0) {
    fail(400, 'sheet_viewports_invalid', 'validation', 'Mapped sheet requires a non-empty viewport array.');
  }

  const ids = new Set<string>();
  for (const vp of s.viewports as SheetViewportMapping[]) {
    requireValid(vp && !ids.has(vp.viewportId), 'sheet_viewport_invalid', 'Viewport IDs must be unique within a page.');
    ids.add(vp.viewportId);
    if (!vp || typeof vp !== 'object' || typeof vp.viewportId !== 'string' || !vp.viewportId.trim() || typeof vp.viewId !== 'string' || !vp.viewId.trim()) {
      fail(400, 'sheet_viewport_invalid', 'validation', 'Viewport must specify valid viewportId and viewId.');
    }
    validateViewport(vp);
    const rect = vp.pageRect;
    if (!rect || typeof rect !== 'object' || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) {
      fail(400, 'sheet_viewport_rect_invalid', 'validation', 'Viewport pageRect must have finite coordinates and positive width/height.');
    }
    if (!validUnit(rect.unit)) {
      fail(400, 'coordinate_unit_invalid', 'validation', `Invalid viewport pageRect unit: '${rect.unit}'.`);
    }

    // Check bounds on sheet page (normalized to page size unit)
    const pageUnit = size.unit as LengthUnit;
    const rectX = convertLengthUnit(rect.x, rect.unit, pageUnit);
    const rectY = convertLengthUnit(rect.y, rect.unit, pageUnit);
    const rectW = convertLengthUnit(rect.width, rect.unit, pageUnit);
    const rectH = convertLengthUnit(rect.height, rect.unit, pageUnit);

    if (rectX < -1e-6 || rectY < -1e-6 || finiteResult(rectX + rectW) > (size.width as number) + 1e-6 || finiteResult(rectY + rectH) > (size.height as number) + 1e-6) {
      fail(400, 'sheet_viewport_out_of_bounds', 'validation', `Viewport '${vp.viewportId}' extends outside the sheet page boundaries.`);
    }

    if (vp.transformToPage) {
      validateCoordinateTransform(vp.transformToPage);
    }
  }
  checkSnapshots([sheet as SheetPageMapping]);
}

export function traceSheetToModelViews(sheet: SheetPageMapping): string[] {
  validateSheetPageMapping(sheet);
  return Array.from(new Set(sheet.viewports.map(vp => vp.viewId)));
}

export function traceModelViewToSheets(
  viewId: string,
  sheets: SheetPageMapping[]
): Array<{ sheetArtifactRef: ArtifactRef; pageNumber: number; viewport: SheetViewportMapping }> {
  if (typeof viewId !== 'string' || !viewId.trim() || !Array.isArray(sheets)) {
    fail(400, 'view_id_invalid', 'validation', 'Valid viewId is required for sheet tracing.');
  }
  const matches: Array<{ sheetArtifactRef: ArtifactRef; pageNumber: number; viewport: SheetViewportMapping }> = [];
  for (const sheet of sheets) {
    validateSheetPageMapping(sheet);
    for (const vp of sheet.viewports) {
      if (vp.viewId === viewId) {
        matches.push({
          sheetArtifactRef: sheet.sheetArtifactRef,
          pageNumber: sheet.pageNumber,
          viewport: vp,
        });
      }
    }
  }
  checkSnapshots(sheets);
  return matches;
}

export function mapPagePointToView(pagePoint: [number, number], viewport: SheetViewportMapping): [number, number] {
  requireValid(finiteVector(pagePoint, 2), 'point_invalid', 'Page point must be a finite pair in pageRect.unit.');
  validateViewport(viewport);
  const px = pagePoint[0];
  const py = pagePoint[1];
  const rect = viewport.pageRect;
  if (px < rect.x - 1e-6 || py < rect.y - 1e-6 || px > rect.x + rect.width + 1e-6 || py > rect.y + rect.height + 1e-6) {
    fail(
      400,
      'point_outside_viewport',
      'validation',
      `Page point [${px}, ${py}] falls outside viewport '${viewport.viewportId}' bounding box.`
    );
  }
  const u = (px - rect.x) / rect.width;
  const v = (py - rect.y) / rect.height;
  return [Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v))];
}

// ==========================================
// 5. Element Mapping & Edit Disclaimer Guard
// ==========================================

export function validateElementMappingDeclaration(mapping: unknown): {
  isVisualReferenceOnly: boolean;
  canDirectEditComponents: boolean;
  statusMessage: string;
} {
  if (!mapping || typeof mapping !== 'object') {
    fail(400, 'element_mapping_invalid', 'validation', 'Element mapping declaration must be an object.');
  }
  const m = mapping as Record<string, unknown>;
  requireValid((m.meaning === 'visual_reference' || m.meaning === 'bim_element_mapped') && typeof m.hasObjectMapping === 'boolean' &&
    (m.claimsDirectComponentEdit === undefined || typeof m.claimsDirectComponentEdit === 'boolean'), 'element_mapping_invalid', 'Mapping meaning and flags must have strict types.');
  const hasObjectMapping = m.hasObjectMapping;
  const elementMap = m.elementMap as Record<string, string> | undefined;
  if (elementMap !== undefined) {
    requireValid(elementMap && typeof elementMap === 'object' && !Array.isArray(elementMap) &&
      (Object.getPrototypeOf(elementMap) === Object.prototype || Object.getPrototypeOf(elementMap) === null), 'element_mapping_invalid', 'Mapping must be a plain own-property record.');
    requireValid(Reflect.ownKeys(elementMap).every(key => typeof key === 'string' && !!key.trim() &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(elementMap, key)!, 'value') && typeof elementMap[key] === 'string' && !!elementMap[key]!.trim()), 'element_mapping_invalid', 'Mapping keys and values must be non-empty strings.');
  }
  const mapEntriesCount = elementMap ? Object.keys(elementMap).length : 0;
  const claimsDirectEdit = m.claimsDirectComponentEdit === true;
  requireValid(!claimsDirectEdit || m.meaning === 'bim_element_mapped', 'canvas_element_edit_forbidden', 'Direct model component editing cannot be claimed without verified element-to-model object mapping.');

  if (!hasObjectMapping || mapEntriesCount === 0) {
    if (claimsDirectEdit) {
      fail(
        400,
        'canvas_element_edit_forbidden',
        'validation',
        'Direct model component editing cannot be claimed without verified element-to-model object mapping.'
      );
    }
    if (m.meaning === 'bim_element_mapped') {
      fail(
        400,
        'canvas_meaning_mismatch',
        'validation',
        'Representation meaning cannot be bim_element_mapped when hasObjectMapping is false or elementMap is empty.'
      );
    }
    return {
      isVisualReferenceOnly: true,
      canDirectEditComponents: false,
      statusMessage: '视图参考：当前平面/视图没有已验证的构件映射，不可直接修改原构件。',
    };
  }

  return {
    isVisualReferenceOnly: m.meaning === 'visual_reference',
    canDirectEditComponents: claimsDirectEdit,
    statusMessage: claimsDirectEdit
      ? '映射格式有效：仅可定位声明的构件；执行前仍须核验源版本、构件存在性与写入权限。'
      : '构件映射已建立：当前处于只读参考模式。',
  };
}

export function assertDirectComponentEditAllowed(
  mapping: ElementMappingDeclaration,
  targetElementId?: string
): { targetComponentId?: string } {
  const status = validateElementMappingDeclaration(mapping);
  if (!status.canDirectEditComponents || !mapping.hasObjectMapping || !mapping.elementMap) {
    fail(
      400,
      'canvas_direct_edit_disallowed',
      'validation',
      'Direct component modification is disallowed: this representation is visual reference only without object mapping.'
    );
  }
  requireValid(typeof targetElementId === 'string' && !!targetElementId.trim(), 'canvas_element_not_mapped', 'An explicit non-empty target element is required.');
  if (targetElementId !== undefined) {
    const targetComponentId = Object.hasOwn(mapping.elementMap, targetElementId) ? mapping.elementMap[targetElementId] : undefined;
    if (!targetComponentId) {
      fail(
        400,
        'canvas_element_not_mapped',
        'validation',
        `Element '${targetElementId}' has no verified model component mapping and cannot be directly edited.`
      );
    }
    return { targetComponentId };
  }
  return {};
}

// ==========================================
// Unified Aggregate Validator
// ==========================================

export function validateDesignRepresentation(rep: unknown): asserts rep is DesignRepresentation {
  if (!rep || typeof rep !== 'object') {
    fail(400, 'representation_invalid', 'validation', 'Design representation must be an object.');
  }
  const r = rep as Record<string, unknown>;
  if (typeof r.representationId !== 'string' || !r.representationId.trim()) {
    fail(400, 'representation_invalid', 'validation', 'Design representation requires a valid representationId.');
  }
  requireValid(['plan', 'section', 'elevation', 'sheet', 'model_view'].includes(r.kind as string), 'representation_invalid', 'Unknown representation kind.');
  requireValid(r.kind === 'sheet' ? !!r.sheetPageMapping : !!r.viewBinding && !!r.coordinateTransform, 'representation_unmapped', 'Complete representation requires a page, or view and transform.');
  validateDesignSourceRef(r.sourceRef);
  validateCoordinateFrame(r.coordinateFrame);

  if (r.viewBinding) {
    validateDesignViewBinding(r.viewBinding);
    requireValid(r.kind === 'sheet' || r.viewBinding.viewType === r.kind, 'representation_invalid', 'View type must match representation kind.');
    const viewSource = (r.viewBinding as DesignViewBinding).sourceModelRef;
    const repSource = (r.sourceRef as DesignSourceRef).sourceModelRef;
    if (viewSource.artifactId !== repSource.artifactId || viewSource.version !== repSource.version) {
      fail(
        400,
        'representation_source_mismatch',
        'validation',
        `View binding source (${viewSource.artifactId}:${viewSource.version}) must match representation source (${repSource.artifactId}:${repSource.version}).`
      );
    }
  }

  if (r.coordinateTransform) {
    validateCoordinateTransform(r.coordinateTransform);
    verifyTransformReversibility(r.coordinateTransform);
    requireValid(sameFrame(r.coordinateFrame as CoordinateFrame, r.coordinateTransform.fromFrame), 'representation_frame_mismatch', 'Aggregate frame must equal transform source frame.');
    const view = r.viewBinding as DesignViewBinding | undefined;
    requireValid(view?.transformToWorld && sameTransform(view.transformToWorld, r.coordinateTransform), 'representation_frame_mismatch', 'Aggregate transform must equal the view plane to world transform.');
  }

  if (r.sheetPageMapping) {
    validateSheetPageMapping(r.sheetPageMapping);
    const frame = r.coordinateFrame as CoordinateFrame;
    requireValid(frame.system === 'sheet_2d' && frame.unit === r.sheetPageMapping.pageSize.unit, 'representation_frame_mismatch', 'Sheet aggregate frame must match page units.');
    for (const vp of r.sheetPageMapping.viewports) {
      requireValid(sameRef(vp.sourceModelRef, (r.sourceRef as DesignSourceRef).sourceModelRef), 'representation_source_mismatch', 'Viewport source must equal aggregate source.');
    }
  }

  validateElementMappingDeclaration(r.elementMapping);
}
