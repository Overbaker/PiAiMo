// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CanvasPlacement } from '@aimo/contracts/web';

type Point = { x: number; y: number };

/**
 * Each card hidden by a collapsed group maps to the outermost collapsed group that hides it. `extra` adds cards
 * that are not placements (local drafts), by id and container.
 */
export function collapsedOwners(placements: readonly CanvasPlacement[], extra: ReadonlyArray<{ id: string; parentId?: string }> = []): Map<string, string> {
  const byId = new Map(placements.map(value => [value.placementId, value])), owners = new Map<string, string>();
  for (const card of [...placements.map(placement => ({ id: placement.placementId, parentId: placement.parentPlacementId })), ...extra]) {
    let owner: string | undefined, depth = 0;
    for (let parent = card.parentId ? byId.get(card.parentId) : undefined; parent && depth <= placements.length; parent = parent.parentPlacementId ? byId.get(parent.parentPlacementId) : undefined, depth++) if (parent.collapsed) owner = parent.placementId;
    if (owner) owners.set(card.id, owner);
  }
  return owners;
}

/** Edges to hidden cards end at their collapsed group; edges inside one group disappear and duplicates merge. */
export function retargetEdges<T extends { id: string; source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }>(edges: readonly T[], owners: ReadonlyMap<string, string>): T[] {
  const seen = new Set<string>();
  return edges.flatMap(edge => {
    const source = owners.get(edge.source) ?? edge.source, target = owners.get(edge.target) ?? edge.target;
    if (source === target) return [];
    if (source === edge.source && target === edge.target) return [edge];
    if (seen.has(`${source}>${target}`)) return []; seen.add(`${source}>${target}`);
    return [{ ...edge, id: `${edge.id}@${source}>${target}`, source, target, ...(source !== edge.source ? { sourceHandle: undefined } : {}), ...(target !== edge.target ? { targetHandle: undefined } : {}) }];
  });
}

/** Canvas-space boxes for every placement, hidden ones included; `live` overrides stored positions with rendered ones. */
export function absoluteBoxes(placements: readonly CanvasPlacement[], live: ReadonlyMap<string, Point> = new Map()): Map<string, Point & { width: number; height: number }> {
  const byId = new Map(placements.map(value => [value.placementId, value])), resolved = new Map<string, Point>();
  const resolve = (placement: CanvasPlacement, depth: number): Point => {
    const known = resolved.get(placement.placementId); if (known) return known;
    const own = live.get(placement.placementId) ?? placement.position, parent = placement.parentPlacementId ? byId.get(placement.parentPlacementId) : undefined;
    const origin = parent && depth <= placements.length ? resolve(parent, depth + 1) : { x: 0, y: 0 };
    const point = { x: origin.x + own.x, y: origin.y + own.y }; resolved.set(placement.placementId, point); return point;
  };
  return new Map(placements.map(placement => [placement.placementId, { ...resolve(placement, 0), width: placement.width, height: placement.height }]));
}
