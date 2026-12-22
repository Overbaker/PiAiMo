// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { Box3, Matrix4, PerspectiveCamera, Plane, Vector3 } from 'three';
import { validModelCamera, type ModelBounds, type ModelCameraState } from './model-camera.js';

export interface ScreenRegion { x: number; y: number; width: number; height: number }
/** Service matrices are row-major; unit conversion happens before the affine transform. */
export interface RegionCoordinateTransform {
  matrix: readonly number[];
  unitScale?: number;
  toFrame: { system: string; unit: string };
}
export interface WorldRegion extends ModelBounds { unit: string }

export function validRegionTransform(transform: RegionCoordinateTransform): boolean {
  const m = transform.matrix, scale = transform.unitScale ?? 1;
  return transform.toFrame.system === 'world_3d' && !!transform.toFrame.unit && Array.isArray(m) && m.length === 16 && m.every(Number.isFinite)
    && m[12] === 0 && m[13] === 0 && m[14] === 0 && m[15] === 1 && Number.isFinite(scale) && scale > 0
    && new Matrix4().set(...m as Parameters<Matrix4['set']>).determinant() !== 0;
}

/**
 * Intersect the screen rectangle's camera frustum with the model AABB. This bounds depth by
 * the model, rather than the camera's often enormous far plane. Transform every intersection
 * vertex before taking the world AABB (transforming just min/max fails for rotated frames).
 * The result encloses a volume, including empty space; this is not a visible-mesh selection.
 */
export function screenRegionToWorldAabb(region: ScreenRegion, cameraState: ModelCameraState, bounds: ModelBounds, transform: RegionCoordinateTransform): WorldRegion | undefined {
  if (!validModelCamera(cameraState) || !validRegionTransform(transform) || ![region.x, region.y, region.width, region.height, ...bounds.min, ...bounds.max].every(Number.isFinite)
    || region.width <= 0 || region.height <= 0 || bounds.min.some((n, i) => n > bounds.max[i]!)) return;
  const left = Math.max(0, region.x), right = Math.min(1, region.x + region.width);
  const top = Math.max(0, region.y), bottom = Math.min(1, region.y + region.height);
  if (left >= right || top >= bottom) return;
  const camera = new PerspectiveCamera(cameraState.fov, cameraState.aspect ?? 1, cameraState.near, cameraState.far);
  camera.position.fromArray(cameraState.position); camera.up.fromArray(cameraState.up);
  camera.lookAt(new Vector3(...cameraState.target)); camera.updateMatrixWorld(true);
  const origin = camera.position;
  const ray = (x: number, y: number) => new Vector3(x * 2 - 1, 1 - y * 2, .5).unproject(camera).sub(origin).normalize();
  const tl = ray(left, top), tr = ray(right, top), bl = ray(left, bottom), br = ray(right, bottom);
  const inside = ray((left + right) / 2, (top + bottom) / 2).add(origin);
  const side = (a: Vector3, b: Vector3) => {
    const plane = new Plane().setFromNormalAndCoplanarPoint(new Vector3().crossVectors(a, b).normalize(), origin);
    return plane.distanceToPoint(inside) < 0 ? plane.negate() : plane;
  };
  const forward = camera.getWorldDirection(new Vector3());
  const planes = [side(tl, bl), side(br, tr), side(tr, tl), side(bl, br),
    new Plane().setFromNormalAndCoplanarPoint(forward, origin.clone().addScaledVector(forward, camera.near)),
    new Plane().setFromNormalAndCoplanarPoint(forward.clone().negate(), origin.clone().addScaledVector(forward, camera.far)),
    ...[0, 1, 2].flatMap(axis => {
      const normal = new Vector3().setComponent(axis, 1);
      return [new Plane(normal, -bounds.min[axis]!), new Plane(normal.clone().negate(), bounds.max[axis]!)];
    })];
  const world = new Box3(), matrix = new Matrix4().set(...transform.matrix as Parameters<Matrix4['set']>);
  const tolerance = Math.max(1, ...bounds.min.map(Math.abs), ...bounds.max.map(Math.abs)) * 1e-8;
  // All vertices of a bounded convex polyhedron lie on at least three boundary planes.
  for (let i = 0; i < planes.length; i++) for (let j = i + 1; j < planes.length; j++) for (let k = j + 1; k < planes.length; k++) {
    const a = planes[i]!, b = planes[j]!, c = planes[k]!;
    const bc = new Vector3().crossVectors(b.normal, c.normal), determinant = a.normal.dot(bc);
    if (Math.abs(determinant) < 1e-12) continue;
    const point = bc.multiplyScalar(-a.constant)
      .addScaledVector(new Vector3().crossVectors(c.normal, a.normal), -b.constant)
      .addScaledVector(new Vector3().crossVectors(a.normal, b.normal), -c.constant).divideScalar(determinant);
    if (planes.some(plane => plane.distanceToPoint(point) < -tolerance)) continue;
    world.expandByPoint(point.multiplyScalar(transform.unitScale ?? 1).applyMatrix4(matrix));
  }
  if (world.isEmpty() || ![...world.min.toArray(), ...world.max.toArray()].every(Number.isFinite)) return;
  return { min: world.min.toArray(), max: world.max.toArray(), unit: transform.toFrame.unit };
}
