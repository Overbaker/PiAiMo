// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CanvasPlacement, Run } from '@aimo/contracts/web';
import { sideHandle } from './intent-links.js';
import type { Box } from './task-outputs.js';

export interface LineageLink { id: string; source: string; target: string; sourceHandle: string; targetHandle: string; fork: boolean }

/**
 * One edge from the chosen task card to the task it produced, derived from the persisted previousRunId.
 * Never stored as a relation and never editable; the service's lineage decides continue or branch.
 */
export function lineageLinks(placements: readonly CanvasPlacement[], runs: readonly Run[], boxes: ReadonlyMap<string, Box>): LineageLink[] {
  const cards = new Map<string, string>();
  for (const placement of placements) if (placement.resourceRef.kind === 'task' && !cards.has(placement.resourceRef.resourceId)) cards.set(placement.resourceRef.resourceId, placement.placementId);
  const byId = new Map(runs.map(run => [run.runId, run]));
  return runs.flatMap(run => {
    const previous = run.frozenInput.previousRunId, source = previous && cards.get(previous), target = cards.get(run.runId);
    const from = source && boxes.get(source), to = target && boxes.get(target);
    if (!source || !target || !from || !to || source === target) return [];
    const fork = (run.lineage?.mode ?? (byId.get(previous)?.conversationId === run.conversationId ? 'continue' : 'fork')) === 'fork';
    const beside = to.x >= from.x + from.width;
    return [{ id: `lineage:${source}:${target}`, source, target, sourceHandle: sideHandle(beside ? 'right' : 'bottom'), targetHandle: sideHandle(beside ? 'left' : 'top'), fork }];
  });
}
