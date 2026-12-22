// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CanvasModelView } from '@aimo/contracts';
import { fail } from '../store.js';

export function validateModelViewGeometry(view: CanvasModelView): void {
  const camera = view.camera;
  const direction = camera.position.map((n, i) => n - camera.target[i]!);
  const cross = [direction[1]! * camera.up[2]! - direction[2]! * camera.up[1]!, direction[2]! * camera.up[0]! - direction[0]! * camera.up[2]!, direction[0]! * camera.up[1]! - direction[1]! * camera.up[0]!];
  if (camera.far <= camera.near || Math.hypot(...direction) <= 1e-10 || Math.hypot(...cross) <= 1e-10) fail(400, 'canvas_model_camera_invalid', 'validation', 'Camera orientation and clipping planes must be nondegenerate.');
  const region = view.region;
  if (region && (region.x + region.width > 1 + 1e-10 || region.y + region.height > 1 + 1e-10)) fail(400, 'canvas_model_region_invalid', 'validation', 'Model annotation must remain inside the captured viewport.');
}

export {
  validateDesignSourceRef,
  verifySourceFreshness,
  validateCoordinateTransform,
  verifyTransformReversibility,
  validateLevelBinding,
  validateCutBinding,
  validateDesignViewBinding,
  restoreAnnotationView,
  validateSheetPageMapping,
  traceSheetToModelViews,
  traceModelViewToSheets,
  mapPagePointToView,
  validateElementMappingDeclaration,
  assertDirectComponentEditAllowed,
  validateDesignRepresentation,
} from './design-representation.js';
