// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Structural grouping facts only. Counts, identities, schema, approval and writes remain caller-owned. */
export interface CanvasGroupMemberFacts { parentPlacementId?: string; locked?: boolean }
export type CanvasGroupBlockReason = 'different_parent' | 'locked_member';

/** Reasons are ordered to preserve existing UI precedence; absence is not authorization. */
export function groupMemberBlockers(members: readonly CanvasGroupMemberFacts[]): CanvasGroupBlockReason[] {
  const reasons: CanvasGroupBlockReason[] = [], parent = members[0]?.parentPlacementId;
  if (members.some(member => member.parentPlacementId !== parent)) reasons.push('different_parent');
  if (members.some(member => member.locked)) reasons.push('locked_member');
  return reasons;
}

/** Unwired advisory projection: no target is removed and no positive permission is inferred. */
export function projectGroupingBlockers<T extends CanvasGroupMemberFacts & { placementId: string }>(snapshot: {
  areaId: string; areaRevision: number; truncated: boolean; placements: readonly T[];
}, selectedPlacementIds: readonly string[] = []) {
  const byId = new Map<string, T[]>();
  for (const placement of snapshot.placements) {
    const matches = byId.get(placement.placementId) ?? [];
    matches.push(placement); byId.set(placement.placementId, matches);
  }
  const unknownTargetIds = selectedPlacementIds.filter(id => byId.get(id)?.length !== 1);
  const known = selectedPlacementIds.flatMap(id => byId.get(id)?.length === 1 ? byId.get(id)! : []);
  const blockedReasons = groupMemberBlockers(known);
  return {
    areaId: snapshot.areaId, areaRevision: snapshot.areaRevision, truncated: snapshot.truncated,
    completeness: snapshot.truncated ? 'partial' as const : 'complete' as const, authoritative: false as const,
    placements: snapshot.placements.map(placement => {
      const reasons = groupMemberBlockers([placement]);
      return { placement: structuredClone(placement), groupMembership: { status: reasons.length ? 'blocked' as const : 'unknown' as const, blockedReasons: reasons } };
    }),
    selection: { targets: [...selectedPlacementIds], unknownTargetIds, status: !snapshot.truncated && !unknownTargetIds.length && blockedReasons.length ? 'blocked' as const : 'unknown' as const, blockedReasons },
  };
}
