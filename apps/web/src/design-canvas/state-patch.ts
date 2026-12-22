// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DesignCanvasState } from './controller.js';
import { keepSame } from './stable-data.js';

type Keyed = { [K in keyof DesignCanvasState]?: (value: never) => string };
const listKeys: Keyed = {
  areas: (value: { areaId: string }) => value.areaId,
  artifacts: (value: { artifactId: string; version: number }) => `${value.artifactId}@${value.version}`,
  resources: (value: { resourceId: string }) => value.resourceId,
  graphRelations: (value: { relationId: string }) => value.relationId,
  workflows: (value: { workflowId: string }) => value.workflowId,
  runs: (value: { runId: string }) => value.runId,
  devices: (value: { deviceId: string }) => value.deviceId,
  targetLists: (value: { deviceId: string }) => value.deviceId,
  capabilityCatalogs: (value: { deviceId: string }) => value.deviceId,
};

/**
 * Service reads return fresh objects even when nothing changed. A patch keeps the current value (and the
 * unchanged members of a list) when the content is the same, so views memoized on state identity do not
 * re-render; it is `undefined` when nothing changes at all. An empty patch is an explicit notification.
 */
export function settlePatch(state: DesignCanvasState, patch: Partial<DesignCanvasState>): Partial<DesignCanvasState> | undefined {
  const keys = Object.keys(patch) as Array<keyof DesignCanvasState>;
  if (!keys.length) return patch;
  const settled: Record<string, unknown> = {};
  let changed = false;
  for (const key of keys) {
    const previous = state[key], value = keepSame<unknown>(previous, patch[key], listKeys[key] as never);
    settled[key] = value;
    if (!Object.is(value, previous)) changed = true;
  }
  return changed ? settled as Partial<DesignCanvasState> : undefined;
}
