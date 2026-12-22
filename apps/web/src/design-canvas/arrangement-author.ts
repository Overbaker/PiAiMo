// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, type CanvasTaskArea, type DesignResource, type Message, type Run } from '@aimo/contracts/web';
import type { CanvasAuthorKind } from './annotation-layer.js';
import type { RowComposition } from './task-outputs.js';

export interface ArrangementComposition { run: Run; message?: Message; composition?: RowComposition }

export function validArrangementOverview(area: CanvasTaskArea, compositions: readonly ArrangementComposition[]) {
  if (!area.runRefs.length || area.runRefs.some(id => compositions.find(value => value.run.runId === id)?.run.phase !== 'terminal')) return;
  const latest = compositions.filter(value => area.runRefs.includes(value.run.runId) && value.message).sort((a, b) => Date.parse(a.message!.createdAt) - Date.parse(b.message!.createdAt)).at(-1);
  const proposal = latest?.composition?.areaOverview;
  if (!latest?.message || !proposal || proposal.turns !== area.runRefs.length || canonicalJson(proposal.adopted) !== canonicalJson(area.adoptedRefs)) return;
  return { ...proposal, key: `${latest.run.runId}:${latest.message.messageId}:${latest.message.text}`, mode: latest.run.frozenInput.approvalMode === 'yolo' ? 'yolo' as const : 'ask' as const };
}

/** Provenance is derived from saved identity and current messages, never browser preferences. */
export function deriveArrangementAuthor(area: CanvasTaskArea, placementId: string, compositions: readonly ArrangementComposition[], resources: readonly DesignResource[]): CanvasAuthorKind {
  const plans = compositions.filter(value => area.runRefs.includes(value.run.runId));
  if (placementId === 'area') return area.collapsed && validArrangementOverview(area, plans)?.mode === 'yolo' ? 'agent' : 'human';
  const placement = area.placements.find(value => value.placementId === placementId);
  if (!placement) return 'human';
  if (placement.resourceRef.kind === 'task') return placement.collapsed && plans.some(value => value.composition?.collapse?.rows.includes(placement.resourceRef.resourceId)) ? 'agent' : 'human';
  if (placement.resourceRef.kind !== 'group' || !placementId.startsWith('group:')) return 'human';
  const members = area.placements.filter(member => member.parentPlacementId === placementId).map(member => {
    const ref = member.resourceRef;
    return ref.kind === 'artifact' && ref.version !== undefined ? { artifactId: ref.resourceId, version: ref.version }
      : ref.kind === 'resource' ? resources.find(resource => resource.resourceId === ref.resourceId)?.artifactRef : undefined;
  });
  if (!members.length || members.some(ref => !ref)) return 'human';
  const keys = (refs: Array<{ artifactId: string; version: number }>) => canonicalJson([...new Set(refs.map(ref => `${ref.artifactId}@${ref.version}`))].sort());
  return plans.some(value => value.composition?.groups?.some(group => keys(group.members) === keys(members as NonNullable<typeof members[number]>[]))) ? 'agent' : 'human';
}
