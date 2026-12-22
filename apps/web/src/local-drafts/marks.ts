// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { marksText as text } from './marks.text.js';
import type { Annotation, ArtifactRef, Point2D } from '@aimo/contracts/web';
import { ANNOTATION_COLOR } from '../annotation-color.js';
import type { LocalDraftRecord } from './store.js';

export type LocalMark = NonNullable<LocalDraftRecord['annotations']>[number];

/**
 * A mark kept with a local draft, as the board stores it: a drawn stroke (brush / shape, its note optional), a region
 * outline, or a point. Used to show the marks on the local card and to save them when the draft is synchronized.
 */
export function localAnnotation(mark: LocalMark, index: number, record: Pick<LocalDraftRecord, 'draftId' | 'page'>, artifactRef: ArtifactRef): Annotation {
  const base = { annotationId: mark.annotationId ?? `draft-${record.draftId}-${index}`, artifactRef, pageId: `page-${mark.page ?? record.page}`, coordinateSpace: { kind: 'normalized', width: 1, height: 1 } as const, color: mark.color ?? ANNOTATION_COLOR };
  if (mark.points?.length) return { ...base, kind: 'stroke', points: (mark.points.length > 1 ? mark.points : [mark.points[0]!, mark.points[0]!]) as [Point2D, Point2D, ...Point2D[]], width: mark.width ?? .01, ...(mark.text ? { text: mark.text } : {}) };
  if (mark.end) return { ...base, kind: 'stroke', points: [mark.point, { x: mark.end.x, y: mark.point.y }, mark.end, { x: mark.point.x, y: mark.end.y }, mark.point], width: .01, text: mark.text ?? text.editHere };
  return { ...base, kind: 'text', position: mark.point, text: mark.text ?? text.editHere };
}
