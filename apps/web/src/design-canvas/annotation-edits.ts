// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { annotationEditsText } from './annotation-edits.text.js';
import type { Annotation, ArtifactRef, Board, BoardOperation, Point2D } from '@aimo/contracts/web';
import { canonicalJson } from '@aimo/contracts/web';
import { ApiFailure, type ApiClient } from '../api.js';
import { AnnotationConflict, annotationOperations, historyFor, type AnnotationEdit, type HistoryDirection } from './canvas-history.js';
import { markText, MARK_TEXT_LIMIT, outlineBounds } from './annotation-layer.js';

/** What mark edits need from the canvas controller: the API, the board id and a way to publish the saved board. */
export interface AnnotationHost { readonly api: ApiClient; readonly state: { boardId: string; board?: Board }; acceptBoard(board: Board): void }

export const MARK_TEXT_REQUIRED = annotationEditsText.enterAnAnnotationOf1Characters(MARK_TEXT_LIMIT);

const STEP_CONFLICT = annotationEditsText.anotherEditorChangedThisAnnotationTheirChanges;
/** An edit that is no longer the user's to make: the mark changed after they started editing it. */
const EDIT_CONFLICT = annotationEditsText.anotherEditorChangedThisAnnotationWhileYou;

/**
 * Patches the board at the revision just read. A revision conflict re-reads the board once and
 * replays only while `build` still applies; otherwise the edit is refused, never overwriting.
 * No operations means the board already holds the change, so nothing is sent.
 */
export async function patchMarks(host: AnnotationHost, build: (board: Board) => BoardOperation[] | undefined, conflict = STEP_CONFLICT): Promise<Board> {
  for (let attempt = 0; ; attempt++) {
    const board = await host.api.request<Board>('getBoard', { params: { id: host.state.boardId } });
    host.acceptBoard(board);
    const operations = build(board);
    if (!operations) throw new AnnotationConflict(conflict);
    if (!operations.length) return board;
    try {
      const saved = await host.api.request<Board>('patchBoard', { params: { id: board.boardId }, body: { expectedRevision: board.revision, operations } });
      host.acceptBoard(saved); return saved;
    } catch (error) { if (attempt === 0 && error instanceof ApiFailure && error.status === 409) continue; throw error; }
  }
}

/** Saves one direction of a mark edit (also the undo/redo path). */
export async function applyMarkEdit(host: AnnotationHost, edit: AnnotationEdit, direction: HistoryDirection, conflict?: string): Promise<void> {
  await patchMarks(host, board => annotationOperations(board.annotations, edit, direction), conflict);
}

/** Saves an edit made now and records it as one canvas undo step of the area. */
async function recordMarkEdit(host: AnnotationHost, areaId: string, label: string, edit: AnnotationEdit, conflict?: string): Promise<void> {
  await applyMarkEdit(host, edit, 'redo', conflict);
  historyFor(host).push(areaId, label, edit);
}

/**
 * Saves a new mark under its creation identity, as one undo step. A retry after an unconfirmed save
 * finds the same mark on the board and only records the step, so it never adds a second mark.
 */
export async function createMark(host: AnnotationHost, areaId: string, annotation: Annotation): Promise<void> {
  const after = structuredClone(annotation);
  await patchMarks(host, board => {
    const present = board.annotations.find(value => value.annotationId === after.annotationId);
    if (present) return canonicalJson(present) === canonicalJson(after) ? [] : undefined;
    return [{ kind: 'upsert_annotation', annotation: structuredClone(after) }];
  }, annotationEditsText.anotherEditorChangedThisAnnotationTheirChanges2);
  historyFor(host).push(areaId, annotationEditsText.addAnnotation, { kind: 'annotations', changes: [{ annotationId: after.annotationId, after }] });
}
/**
 * Replaces the text of a mark as it was when editing started (`mark` is that snapshot, not the latest
 * board value); a mark changed meanwhile is reported, never overwritten.
 */
export function editMark(host: AnnotationHost, areaId: string, mark: Annotation, value: string): Promise<void> {
  const text = markText(value); if (!text) return Promise.reject(new Error(MARK_TEXT_REQUIRED));
  if (text === mark.text) return Promise.resolve();
  return recordMarkEdit(host, areaId, annotationEditsText.editAnnotation, { kind: 'annotations', changes: [{ annotationId: mark.annotationId, before: structuredClone(mark), after: { ...structuredClone(mark), text } }] }, EDIT_CONFLICT);
}
/** Deletes a mark; undo puts it back before the marks of its page that followed it. */
export function removeMark(host: AnnotationHost, areaId: string, mark: Annotation): Promise<void> {
  const board = host.state.board?.annotations ?? [], index = board.findIndex(value => value.annotationId === mark.annotationId);
  const followers = index < 0 ? [] : board.slice(index + 1).filter(value => value.artifactRef.artifactId === mark.artifactRef.artifactId && value.artifactRef.version === mark.artifactRef.version && value.pageId === mark.pageId).map(value => value.annotationId);
  return recordMarkEdit(host, areaId, annotationEditsText.deleteAnnotation, { kind: 'annotations', changes: [{ annotationId: mark.annotationId, before: structuredClone(mark), ...(followers.length ? { followers } : {}) }] });
}

/** Where a drawn mark belongs: the exact version and page shown when it was drawn, and its creation identity. */
export interface MarkCreation { objectRefs?: Annotation['objectRefs']; annotationId: string; target: { artifactRef: ArtifactRef; pageId: string } }
/** The mark is saved (one undo step) but the card did not become an input; a retry only attaches it. */
export class MarkSavedNotInput extends Error { readonly saved = true }

type MarkSaver = {
  markReference(placementId: string, point: Point2D, text: string, areaId?: string, creation?: MarkCreation): Promise<void>;
  markReferenceRegion(placementId: string, first: Point2D, second: Point2D, text: string, areaId?: string, creation?: MarkCreation): Promise<void>;
  markReferenceStroke(placementId: string, points: readonly Point2D[], text: string, areaId?: string, creation?: MarkCreation): Promise<void>;
};
type DrawnShape = { kind: 'point'; point: Point2D } | { kind: 'region'; first: Point2D; second: Point2D } | { kind: 'stroke'; points: Point2D[] };
/** Saves a drawn mark with its text through the controller: a point, a region box, or a drawn line or shape. */
export function savePendingMark(controller: MarkSaver, placementId: string, mark: DrawnShape & { objectRefs?: Annotation['objectRefs'] }, text: string, areaId?: string, creation?: MarkCreation): Promise<void> {
  if (creation && mark.objectRefs !== undefined) creation = { ...creation, objectRefs: mark.objectRefs };
  if (mark.kind === 'point') return controller.markReference(placementId, mark.point, text, areaId, creation);
  return mark.kind === 'region' ? controller.markReferenceRegion(placementId, mark.first, mark.second, text, areaId, creation) : controller.markReferenceStroke(placementId, mark.points, text, areaId, creation);
}
/** A drawn mark as the point and optional far corner a local draft keeps; a line or shape keeps its bounding box. */
export function markExtent(mark: DrawnShape): { point: Point2D; end?: Point2D } {
  if (mark.kind === 'point') return { point: mark.point };
  const { first, second } = mark.kind === 'region' ? mark : outlineBounds(mark.points);
  return { point: first, end: second };
}

/** Removing a resolved object is a snapshot edit, with the same conflict and undo semantics as text. */
export function editMarkObjectRefs(host: AnnotationHost, areaId: string, mark: Annotation, objectRefs: NonNullable<Annotation['objectRefs']>): Promise<void> {
  return recordMarkEdit(host, areaId, annotationEditsText.editAnnotation, { kind: 'annotations', changes: [{ annotationId: mark.annotationId, before: structuredClone(mark), after: { ...structuredClone(mark), objectRefs: structuredClone(objectRefs) } }] }, EDIT_CONFLICT);
}
