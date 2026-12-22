// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { groupRelationsText } from './group-relations.text.js';
import type { CanvasTaskArea, DesignGraphRelation } from '@aimo/contracts/web';
import { canonicalJson } from '@aimo/contracts/web';
import type { CanvasEdit } from './canvas-history.js';
import { ungroupLocals, ungroupPlacement, type LocalMember } from './group-model.js';

/**
 * Ungrouping as one step: user links on the box go, local drafts leave it, then the box. Local drafts leave before the
 * box is removed (and on undo rejoin only after it is back), so a draft never names a box that is not there.
 */
export function ungroupWithRelations(area: CanvasTaskArea, placementId: string, relations: readonly DesignGraphRelation[], locals: readonly LocalMember[] = []): CanvasEdit {
  const patch = ungroupPlacement(area, placementId), ref = area.placements.find(value => value.placementId === placementId)!.resourceRef, local = ungroupLocals(area, placementId, locals);
  const attached = relations.filter(relation => relation.sourceResourceId === ref.resourceId || relation.targetResourceId === ref.resourceId);
  if (!attached.length && !local) return patch;
  if (attached.some(relation => relation.owner !== 'user' || relation.kind === 'derived_from')) throw new Error(groupRelationsText.readonlyLinks);
  return { kind: 'batch', edits: [...(attached.length ? [{ kind: 'relations' as const, changes: attached.map(before => ({ relationId: before.relationId, before: structuredClone(before) })) }] : []), ...(local ? [local] : []), patch] };
}

export function relationContents(relation: DesignGraphRelation | undefined): string {
  if (!relation) return 'null';
  const { relationId, projectId, kind, sourceResourceId, targetResourceId, owner, purpose, provenance, note, sketchAnnotationRef, sourceVersion, targetVersion } = relation;
  return canonicalJson({ relationId, projectId, kind, sourceResourceId, targetResourceId, owner, purpose: purpose ?? null, provenance: provenance ?? null, note: note ?? null, sketchAnnotationRef: sketchAnnotationRef ?? null, sourceVersion: sourceVersion ?? null, targetVersion: targetVersion ?? null });
}
