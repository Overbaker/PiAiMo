// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CanvasPlacement, DesignResource, Run } from '@aimo/contracts/web';
/** Containment changes only which canonical criterion identities are summarized, never their verdicts. */
export function verificationTargets(nodeIds: readonly string[], placements: readonly CanvasPlacement[], resources: readonly DesignResource[], runs: readonly Run[]): string[] {
  const selected = new Set(nodeIds), visited = new Set<string>(), targets = new Set<string>();
  const include = (placement: CanvasPlacement) => {
    if (visited.has(placement.placementId)) return; visited.add(placement.placementId);
    const ref = placement.resourceRef;
    if (ref.kind === 'resource') targets.add(ref.resourceId);
    if (ref.kind === 'artifact') for (const resource of resources) if (resource.artifactRef?.artifactId === ref.resourceId) targets.add(resource.resourceId);
    if (ref.kind === 'task') {
      const run = runs.find(value => value.runId === ref.resourceId);
      for (const resource of resources) if (resource.runId === ref.resourceId || resource.artifactRef && run?.deliverableRefs?.some(value => value.artifactId === resource.artifactRef!.artifactId)) targets.add(resource.resourceId);
    }
    for (const child of placements) if (child.parentPlacementId === placement.placementId) include(child);
  };
  for (const placement of placements) if (selected.has(placement.placementId)) include(placement);
  return [...targets];
}
