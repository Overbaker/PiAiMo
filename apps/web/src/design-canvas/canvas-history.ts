// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canvasHistoryText } from './canvas-history.text.js';
import type { Annotation, BoardOperation, CanvasPlacement, CanvasTaskArea, CanvasWorkflowGroup, DesignGraphRelation } from '@aimo/contracts/web';
import { canonicalJson } from '@aimo/contracts/web';
import { absoluteBoxes } from './container-nodes.js';
import { editWorkflowLayout, workflowViewKey, type WorkflowViewAddress } from './layout.js';
import type { LocalDraftRecord } from '../local-drafts/store.js';

type Point = { x: number; y: number };

/**
 * A user action on the canvas, stored as the data it changed so it can be replayed in either
 * direction on the latest saved area. Each direction touches only the ids named here, so changes
 * made meanwhile by others (or by later runs) survive an undo.
 */
export type CanvasEdit =
  | { kind: 'move'; moves: Array<{ placementId: string; before: Point; after: Point }> }
  | { kind: 'remove'; removed: Array<{ index: number; placement: CanvasPlacement }> }
  /** `before` absent: the node had no saved position, so undo returns it to automatic placement. */
  | { kind: 'layout'; address: WorkflowViewAddress; moves: Array<{ instanceId: string; before?: Point; after: Point }> }
  /** Whole placements before and after, by id: absent means the card does not exist on that side (grouping adds a box). */
  | { kind: 'patch'; changes: Array<{ placementId: string; index: number; before?: CanvasPlacement; after?: CanvasPlacement }> }
  /** Workflow-view group boxes before and after, by id. */
  | { kind: 'groups'; address: WorkflowViewAddress; changes: Array<{ groupId: string; before?: CanvasWorkflowGroup; after?: CanvasWorkflowGroup }> }
  /**
   * Board marks before and after, by id: absent means the mark does not exist on that side. Saved on the board, never the area.
   * `followers`: ids of the same page's marks that came after a removed mark, so restoring it puts it back in its place.
   */
  | { kind: 'annotations'; changes: Array<{ annotationId: string; before?: Annotation; after?: Annotation; followers?: string[] }> }
  | { kind: 'relations'; changes: Array<{ relationId: string; before?: DesignGraphRelation; after?: DesignGraphRelation }> }
  /** Where local drafts (kept on this browser only) are drawn and which group box holds them, before and after. */
  | { kind: 'local'; changes: Array<{ draftId: string; before: LocalPlace; after: LocalPlace }> }
  /** Marks of one local draft (kept on this browser only), by id before and after: absent means the mark does not exist on that side. */
  | { kind: 'localMarks'; draftId: string; changes: Array<{ annotationId: string; before?: LocalMarks[number]; after?: LocalMarks[number] }> }
  /** Several edits saved as one step; undo replays them in reverse order. */
  | { kind: 'batch'; edits: CanvasEdit[] };
export type LocalMarks = NonNullable<LocalDraftRecord['annotations']>;
export type LocalPlace = { position: Point; groupPlacementId?: string; groupOrigin?: Point };
export type HistoryDirection = 'undo' | 'redo';
export interface HistoryEntry { readonly id: number; readonly areaId: string; readonly label: string; readonly edit: CanvasEdit }

const samePoint = (a: Point | undefined, b: Point | undefined): boolean => !!a && !!b && a.x === b.x && a.y === b.y;

/** True when replaying the edit would change nothing, so it is not worth an undo step. */
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
export function isEmptyEdit(edit: CanvasEdit): boolean {
  if (edit.kind === 'remove') return !edit.removed.length;
  if (edit.kind === 'patch' || edit.kind === 'groups' || edit.kind === 'annotations' || edit.kind === 'relations' || edit.kind === 'local') return edit.changes.every(change => same(change.before, change.after));
  if (edit.kind === 'batch') return edit.edits.every(isEmptyEdit);
  if (edit.kind === 'localMarks') return edit.changes.every(change => same(change.before, change.after));
  return edit.moves.every(move => samePoint(move.before, move.after));
}

/**
 * A card whose container is gone stands on its own rather than failing the save. With the placements from before the
 * edit, it stays where it was drawn: its position becomes the canvas position it had inside the container.
 */
const detachOrphans = (placements: CanvasPlacement[], previous: readonly CanvasPlacement[] = []): CanvasPlacement[] => {
  const present = new Set(placements.map(value => value.placementId)), drawn = absoluteBoxes(previous);
  return placements.map(value => {
    if (!value.parentPlacementId || present.has(value.parentPlacementId)) return value;
    const { parentPlacementId: _parent, ...rest } = value, at = drawn.get(value.placementId);
    return at ? { ...rest, position: { x: at.x, y: at.y } } : rest;
  });
};

/** Applies one direction of an edit to the current area; ids that no longer exist are skipped. */
export function applyCanvasEdit(area: CanvasTaskArea, edit: CanvasEdit, direction: HistoryDirection): CanvasTaskArea {
  if (edit.kind === 'batch') return (direction === 'undo' ? [...edit.edits].reverse() : edit.edits).reduce((current, part) => applyCanvasEdit(current, part, direction), area);
  if (edit.kind === 'annotations' || edit.kind === 'relations' || edit.kind === 'local' || edit.kind === 'localMarks') return area;
  if (edit.kind === 'patch') {
    const placements = [...area.placements];
    for (const change of edit.changes) {
      const target = direction === 'undo' ? change.before : change.after, index = placements.findIndex(value => value.placementId === change.placementId);
      if (!target) { if (index >= 0) placements.splice(index, 1); continue; }
      if (index >= 0) placements[index] = structuredClone(target);
      else placements.splice(Math.min(change.index, placements.length), 0, structuredClone(target));
    }
    return { ...area, placements: detachOrphans(placements, area.placements) };
  }
  if (edit.kind === 'groups') return editWorkflowLayout(area, edit.address, { groups: groups => {
    let next = [...groups];
    for (const change of edit.changes) {
      const target = direction === 'undo' ? change.before : change.after, index = next.findIndex(value => value.groupId === change.groupId);
      if (!target) { if (index >= 0) next.splice(index, 1); continue; }
      if (index >= 0) next[index] = structuredClone(target); else next = [...next, structuredClone(target)];
    }
    return next;
  } });
  if (edit.kind === 'move') {
    const target = new Map(edit.moves.map(move => [move.placementId, direction === 'undo' ? move.before : move.after]));
    return { ...area, placements: area.placements.map(placement => { const position = target.get(placement.placementId); return position ? { ...placement, position: { ...position } } : placement; }) };
  }
  if (edit.kind === 'remove') {
    const ids = new Set(edit.removed.map(entry => entry.placement.placementId));
    if (direction === 'redo') return { ...area, placements: area.placements.filter(placement => !ids.has(placement.placementId)) };
    const placements = [...area.placements];
    for (const entry of [...edit.removed].sort((a, b) => a.index - b.index)) {
      if (placements.some(value => value.placementId === entry.placement.placementId)) continue;
      placements.splice(Math.min(entry.index, placements.length), 0, structuredClone(entry.placement));
    }
    // A restored child whose container is gone since stands on its own rather than failing the save.
    return { ...area, placements: detachOrphans(placements) };
  }
  let next = area;
  for (const move of edit.moves) {
    const position = direction === 'undo' ? move.before : move.after;
    next = position ? editWorkflowLayout(next, edit.address, { node: { instanceId: move.instanceId, position: { ...position } } }) : removeLayoutNode(next, edit.address, move.instanceId);
  }
  return next;
}

/** A node returned to automatic placement also leaves any group, since a group names only placed nodes of its view. */
function removeLayoutNode(area: CanvasTaskArea, address: WorkflowViewAddress, instanceId: string): CanvasTaskArea {
  const key = workflowViewKey(address);
  if (!area.workflowLayouts?.some(layout => workflowViewKey(layout) === key && layout.nodes.some(node => node.instanceId === instanceId))) return area;
  return { ...area, workflowLayouts: area.workflowLayouts.map(layout => {
    if (workflowViewKey(layout) !== key) return layout;
    const groups = (layout.groups ?? []).map(group => ({ ...group, instanceIds: group.instanceIds.filter(id => id !== instanceId) })).filter(group => group.instanceIds.length) as CanvasWorkflowGroup[];
    const { groups: _groups, ...rest } = layout;
    return { ...rest, nodes: layout.nodes.filter(node => node.instanceId !== instanceId), ...(groups.length ? { groups } : {}) };
  }) };
}

/**
 * The placements a remove takes out — the chosen ones and every placement nested under them at any depth
 * (a group's card and the sketch attached to that card) — with their list positions so undo puts the whole tree back in order.
 */
export function removalOf(area: CanvasTaskArea, placementIds: Iterable<string>): Extract<CanvasEdit, { kind: 'remove' }> {
  const ids = new Set(placementIds);
  for (let grew = true; grew;) {
    grew = false;
    for (const placement of area.placements) if (placement.parentPlacementId && ids.has(placement.parentPlacementId) && !ids.has(placement.placementId)) { ids.add(placement.placementId); grew = true; }
  }
  return { kind: 'remove', removed: area.placements.flatMap((placement, index) => ids.has(placement.placementId) ? [{ index, placement: structuredClone(placement) }] : []) };
}

export const HISTORY_LIMIT = 100;

/**
 * Per-area undo and redo stacks. An entry moves between the stacks only after its save is
 * confirmed; while one step is saving, further steps wait. A new action clears the redo branch.
 */
export class CanvasHistory {
  private readonly stacks = new Map<string, { undo: HistoryEntry[]; redo: HistoryEntry[] }>();
  private readonly listeners = new Set<() => void>();
  private stepping?: { entry: HistoryEntry; pushed: boolean };
  private savingActions = 0;
  private nextId = 1;
  private version = 0;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  /** Changes whenever either stack or the busy state changes. */
  snapshot = (): number => this.version;
  private changed(): void { this.version++; for (const listener of this.listeners) listener(); }
  private stack(areaId: string) { let value = this.stacks.get(areaId); if (!value) { value = { undo: [], redo: [] }; this.stacks.set(areaId, value); } return value; }
  get busy(): boolean { return !!this.stepping || this.savingActions > 0; }
  startSaving(): void { this.savingActions++; this.changed(); }
  finishSaving(): void { this.savingActions--; this.changed(); }
  peek(areaId: string, direction: HistoryDirection): HistoryEntry | undefined { const stack = this.stacks.get(areaId); return (direction === 'undo' ? stack?.undo : stack?.redo)?.at(-1); }
  push(areaId: string, label: string, edit: CanvasEdit): HistoryEntry {
    const entry: HistoryEntry = { id: this.nextId++, areaId, label, edit }, stack = this.stack(areaId);
    stack.undo.push(entry); if (stack.undo.length > HISTORY_LIMIT) stack.undo.shift();
    stack.redo = [];
    if (this.stepping) this.stepping.pushed = true;
    this.changed(); return entry;
  }
  /** Forgets an action whose own save failed; it never happened. */
  discard(entry: HistoryEntry): void {
    const stack = this.stacks.get(entry.areaId); if (!stack) return;
    stack.undo = stack.undo.filter(value => value !== entry); stack.redo = stack.redo.filter(value => value !== entry);
    this.changed();
  }
  /** Reserves the next step; undefined when there is none or another step is still saving. */
  begin(areaId: string, direction: HistoryDirection): HistoryEntry | undefined {
    if (this.busy) return undefined;
    const entry = this.peek(areaId, direction); if (!entry) return undefined;
    this.stepping = { entry, pushed: false }; this.changed(); return entry;
  }
  /** The step saved: move it to the other stack, unless a new action arrived meanwhile and cleared that branch. */
  commit(entry: HistoryEntry, direction: HistoryDirection): void {
    if (this.stepping?.entry !== entry) return;
    const pushed = this.stepping.pushed, stack = this.stack(entry.areaId);
    this.stepping = undefined;
    const [from, to] = direction === 'undo' ? [stack.undo, stack.redo] : [stack.redo, stack.undo];
    const index = from.lastIndexOf(entry); if (index >= 0) from.splice(index, 1);
    if (!pushed || direction === 'redo') to.push(entry);
    this.changed();
  }
  /** The step did not save; it stays where it was. */
  abort(entry: HistoryEntry): void { if (this.stepping?.entry === entry) { this.stepping = undefined; this.changed(); } }
}

export type AnnotationEdit = Extract<CanvasEdit, { kind: 'annotations' }>;
export type RelationEdit = Extract<CanvasEdit, { kind: 'relations' }>;
export type LocalEdit = Extract<CanvasEdit, { kind: 'local' }>;
export type LocalMarksEdit = Extract<CanvasEdit, { kind: 'localMarks' }>;
/** Another editor changed a mark since this step; the step is dropped rather than overwriting that change. */
export class AnnotationConflict extends Error {}
/**
 * A page has more marks than one board patch can re-write in order: the edit is refused rather than saved
 * with renumbered marks. Not a conflict, so an undo step that hits it stays and can be retried after marks are deleted.
 */
export class AnnotationLimit extends Error {}
export const MARK_LIMIT_MESSAGE = canvasHistoryText.markLimit;
/** The board accepts at most this many operations in one patch. */
const MAX_BOARD_OPERATIONS = 256;
const samePage = (a: Annotation, b: Annotation): boolean => a.artifactRef.artifactId === b.artifactRef.artifactId && a.artifactRef.version === b.artifactRef.version && a.pageId === b.pageId;
/**
 * The board operations that replay one direction of a mark edit, or undefined when a mark no longer
 * looks the way this step left it (someone else edited or removed it meanwhile). Throws AnnotationLimit
 * when the order-preserving rewrite does not fit in one board patch.
 *
 * The board stores an upsert as remove-and-append, and mark numbers are board order per page. So an
 * upserted mark keeps its place: it is written where it stood (or, when restored, before the first
 * of its recorded followers) and the later marks of its page are re-written after it, unchanged.
 * Other pages' order is irrelevant to numbering and is not touched.
 */
/** Callers pass one mark change per edit; several changes on one page would each re-write that page's later marks. */
export function annotationOperations(current: readonly Annotation[], edit: AnnotationEdit, direction: HistoryDirection): BoardOperation[] | undefined {
  const operations: BoardOperation[] = [];
  let board = [...current];
  for (const change of edit.changes) {
    const [expected, target] = direction === 'undo' ? [change.after, change.before] : [change.before, change.after];
    const present = board.find(value => value.annotationId === change.annotationId);
    if (canonicalJson(present ?? null) !== canonicalJson(expected ?? null)) return undefined;
    if (!target) { operations.push({ kind: 'remove_annotation', annotationId: change.annotationId }); board = board.filter(value => value.annotationId !== change.annotationId); continue; }
    const others = board.filter(value => value.annotationId !== change.annotationId), index = board.findIndex(value => value.annotationId === change.annotationId);
    const followers = new Set(change.followers ?? []), at = index >= 0 ? index : (position => position < 0 ? others.length : position)(others.findIndex(value => followers.has(value.annotationId)));
    const tail = others.slice(at).filter(value => samePage(value, target));
    operations.push({ kind: 'upsert_annotation', annotation: structuredClone(target) }, ...tail.map(value => ({ kind: 'upsert_annotation' as const, annotation: structuredClone(value) })));
    const moved = new Set(tail.map(value => value.annotationId));
    board = [...others.filter(value => !moved.has(value.annotationId)), target, ...tail];
  }
  // Writing only the changed mark would renumber its page; a page too large to re-write in one patch refuses the edit instead.
  if (operations.length > MAX_BOARD_OPERATIONS) throw new AnnotationLimit(MARK_LIMIT_MESSAGE);
  return operations;
}

interface AreaEditor {
  edit(areaId: string, mutate: (area: CanvasTaskArea) => CanvasTaskArea): Promise<void>;
  /** Replays a mark edit on the board; rejects with AnnotationConflict when it would overwrite another change. */
  applyAnnotationEdit?(edit: AnnotationEdit, direction: HistoryDirection): Promise<void>;
  applyRelationEdit?(edit: RelationEdit, direction: HistoryDirection): Promise<void>;
  applyLocalEdit?(edit: LocalEdit, direction: HistoryDirection): Promise<void>;
  applyLocalMarks?(edit: LocalMarksEdit, direction: HistoryDirection): Promise<void>;
  recoverAreaEdit?(areaId: string, edit: CanvasEdit, direction: HistoryDirection): Promise<void>;
}
const histories = new WeakMap<object, CanvasHistory>();
export function historyFor(controller: object): CanvasHistory {
  let history = histories.get(controller); if (!history) { history = new CanvasHistory(); histories.set(controller, history); }
  return history;
}

/**
 * Saves a user action through the controller's edit queue and records it as one undo step.
 * `alongside` carries non-undoable view state (such as the viewport after an auto-panned drag).
 */
export function recordCanvasEdit(controller: AreaEditor, areaId: string, label: string, edit: CanvasEdit, alongside?: (area: CanvasTaskArea) => CanvasTaskArea): Promise<void> {
  if (isEmptyEdit(edit)) return alongside ? controller.edit(areaId, alongside) : Promise.resolve();
  const history = historyFor(controller), external = externalEdit(edit);
  if (external && history.busy) return Promise.reject(new Error(canvasHistoryText.saving));
  if (external) history.startSaving();
  const entry = history.push(areaId, label, edit);
  return saveHistoryEdit(controller, areaId, edit, 'redo', alongside)
    .catch(error => { history.discard(entry); throw error; })
    .finally(() => { if (external) history.finishSaving(); });
}

/** Undoes or redoes the latest step of one area as a normal area edit; it never dispatches a run. */
export async function stepCanvasHistory(controller: AreaEditor, areaId: string, direction: HistoryDirection): Promise<HistoryEntry | undefined> {
  const history = historyFor(controller), entry = history.begin(areaId, direction);
  if (!entry) return undefined;
  try {
    await saveHistoryEdit(controller, areaId, entry.edit, direction);
  }
  catch (error) { history.abort(entry); if (error instanceof AnnotationConflict) history.discard(entry); throw error; }
  history.commit(entry, direction);
  return entry;
}

const externalEdit = (edit: CanvasEdit): boolean => edit.kind === 'relations' || edit.kind === 'annotations' || edit.kind === 'local' || edit.kind === 'localMarks' || edit.kind === 'batch' && edit.edits.some(externalEdit);
async function saveHistoryEdit(controller: AreaEditor, areaId: string, edit: CanvasEdit, direction: HistoryDirection, alongside?: (area: CanvasTaskArea) => CanvasTaskArea): Promise<void> {
  if (!externalEdit(edit)) return controller.edit(areaId, area => { const next = applyCanvasEdit(area, edit, direction); return alongside ? alongside(next) : next; });
  if (edit.kind === 'annotations') {
    if (!controller.applyAnnotationEdit) throw new Error(canvasHistoryText.annotationUndo);
    return controller.applyAnnotationEdit(edit, direction);
  }
  if (edit.kind === 'relations') {
    if (!controller.applyRelationEdit) throw new Error(canvasHistoryText.relationUndo);
    return controller.applyRelationEdit(edit, direction);
  }
  if (edit.kind === 'local') {
    if (!controller.applyLocalEdit) throw new Error(canvasHistoryText.localUndo);
    return controller.applyLocalEdit(edit, direction);
  }
  if (edit.kind === 'localMarks') {
    if (!controller.applyLocalMarks) throw new Error(canvasHistoryText.localMarkUndo);
    return controller.applyLocalMarks(edit, direction);
  }
  if (edit.kind !== 'batch') return;
  const parts = direction === 'undo' ? [...edit.edits].reverse() : edit.edits, completed: CanvasEdit[] = [];
  let attempted: CanvasEdit | undefined;
  try {
    for (const part of parts) { attempted = part; await saveHistoryEdit(controller, areaId, part, direction); completed.push(part); attempted = undefined; }
    if (alongside) await controller.edit(areaId, alongside);
  } catch (error) {
    const rollback: unknown[] = [];
    if (attempted && !externalEdit(attempted) && controller.recoverAreaEdit) {
      try { await controller.recoverAreaEdit(areaId, attempted, direction); } catch (failure) { rollback.push(failure); }
    }
    for (const part of completed.reverse()) {
      try { await saveHistoryEdit(controller, areaId, part, direction === 'undo' ? 'redo' : 'undo'); } catch (failure) { rollback.push(failure); }
    }
    if (rollback.length) throw new AggregateError([error, ...rollback], canvasHistoryText.restoreFailed);
    throw error;
  }
}
