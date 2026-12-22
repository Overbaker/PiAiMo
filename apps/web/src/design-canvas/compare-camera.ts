// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ModelViewAccess } from '../glb-viewer.js';
import { presetCamera, type CameraPreset, type ModelBounds, type ModelCameraState } from '../model-camera.js';

export type CompareSide = 'left' | 'right';

/** Drawer-local cameras. Restores emit change events, so suppress them during a broadcast. */
export class CompareCameraSession {
  private views = new Map<CompareSide, ModelViewAccess>();
  private camera?: ModelCameraState;
  private restoring = false;
  private pending?: CompareSide;
  private timer?: ReturnType<typeof setTimeout>;
  private preset: CameraPreset = 'axon';

  connect(side: CompareSide, access: ModelViewAccess): void {
    this.cancel();
    this.views.set(side, access);
    this.applyPreset();
  }

  disconnect(side: CompareSide): void {
    this.cancel();
    this.views.delete(side);
    for (const view of this.views.values()) view.distanceRange?.();
    this.camera = undefined;
  }

  selectPreset(preset: CameraPreset): void {
    this.cancel();
    this.preset = preset;
    this.camera = undefined;
    this.applyPreset();
  }

  changed(side: CompareSide): void {
    if (this.restoring || this.views.size !== 2) return;
    this.pending = side;
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const source = this.pending && this.views.get(this.pending);
      this.pending = undefined;
      if (source && this.views.size === 2) this.broadcast(source.capture());
    }, 100);
  }

  dispose(): void {
    this.cancel();
    this.views.clear();
    this.camera = undefined;
  }

  private cancel(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
  }

  private applyPreset(): void {
    const bounds = [...this.views.values()].flatMap(view => {
      const box = view.bounds?.();
      return box ? [box] : [];
    });
    if (!bounds.length) return;
    const combined: ModelBounds = {
      min: [0, 1, 2].map(axis => Math.min(...bounds.map(box => box.min[axis]!))) as ModelBounds['min'],
      max: [0, 1, 2].map(axis => Math.max(...bounds.map(box => box.max[axis]!))) as ModelBounds['max'],
    };
    // Each viewer clamps orbit distance to its own model; one shared range keeps restores identical.
    for (const view of this.views.values()) view.distanceRange?.(this.views.size === 2 ? combined : undefined);
    this.broadcast(presetCamera(this.preset, combined));
  }

  private broadcast(camera: ModelCameraState): void {
    this.camera = camera;
    this.restoring = true;
    try { for (const view of this.views.values()) view.restore(this.camera); }
    finally { this.restoring = false; }
  }
}
