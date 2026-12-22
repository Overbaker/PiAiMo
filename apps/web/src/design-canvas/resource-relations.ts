// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CanvasPlacement, DesignGraphRelation, DesignResource, DesignWorkflowRelation } from '@aimo/contracts/web';

/** Resolve visual endpoints without equating resource IDs, file IDs or file versions. */
export function projectResourceRelations(resources: DesignResource[], placements: CanvasPlacement[], relations: DesignGraphRelation[]) {
  const byId = new Map(resources.map(resource => [resource.resourceId, resource]));
  const direct = new Map<string, string[]>(), artifacts = new Map<string, string[]>(), tasks = new Map<string, string[]>();
  for (const placement of placements) {
    const ref = placement.resourceRef;
    if (ref.kind === 'resource' || ref.kind === 'group') direct.set(ref.resourceId, [...(direct.get(ref.resourceId) ?? []), placement.placementId]);
    if (ref.kind === 'task') tasks.set(ref.resourceId, [...(tasks.get(ref.resourceId) ?? []), placement.placementId]);
    if (ref.kind === 'artifact') { const key = JSON.stringify([ref.resourceId, ref.version]); artifacts.set(key, [...(artifacts.get(key) ?? []), placement.placementId]); }
  }
  const endpoint = (resourceId: string): string | undefined => {
    const exact = direct.get(resourceId);
    if (exact?.length) return exact.length === 1 ? exact[0] : undefined;
    const resource = byId.get(resourceId); if (!resource) return undefined;
    const ref = resource.artifactRef;
    // A task resource is drawn at the task card of its run.
    const candidates = ref ? artifacts.get(JSON.stringify([ref.artifactId, ref.version])) : resource.kind === 'task' && resource.runId ? tasks.get(resource.runId) : undefined;
    return candidates?.length === 1 ? candidates[0] : undefined;
  };
  const projected: DesignWorkflowRelation[] = []; let unmapped = 0;
  for (const relation of relations) {
    if (relation.kind === 'derived_from' && relation.owner !== 'ledger') { unmapped++; continue; }
    const source = endpoint(relation.sourceResourceId), target = endpoint(relation.targetResourceId);
    if (!source || !target) { unmapped++; continue; }
    projected.push({ relationId: relation.relationId, kind: relation.kind, source: { nodeId: source }, target: { nodeId: target } });
  }
  return { relations: projected, unmapped };
}
