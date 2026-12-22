// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { nextRowColumn, placeRow, COLUMN_GAP, ROW_GAP, PRIMARY_WIDTH, type RowBox, type RowItem } from './row-layout.js';
export { nextRowColumn } from './row-layout.js';
import type { Run, DesignResource, Message, Artifact } from '@aimo/contracts/web';
import { rowSlots, rowDelivery, isRequestedTextDeliverable, composedOutputs, projectTaskOutputs, type RowSlot } from './task-outputs.js';
import type { CanvasTaskArea, CanvasWorkflowGroup, CanvasWorkflowLayout } from '@aimo/contracts/web';

export type WorkflowViewAddress = Pick<CanvasWorkflowLayout, 'workflowId' | 'version' | 'instancePath'>;
export const workflowViewKey = (address: WorkflowViewAddress): string => JSON.stringify([address.workflowId, address.version ?? null, address.instancePath]);
const groupLayout = new Map<string, boolean>();
const groupLayoutStorageKey = (key: string, groupId: string): string => `aimo.canvas.groupLayout.${key}.${groupId}`;

export function workflowGroupCollapsed(key: string, groupId: string): boolean {
  const storageKey = groupLayoutStorageKey(key, groupId), current = groupLayout.get(storageKey);
  if (current !== undefined) return current;
  try { return localStorage.getItem(storageKey) !== 'expanded'; } catch { return true; }
}

export function storeWorkflowGroupCollapsed(key: string, groupId: string, collapsed: boolean): void {
  const storageKey = groupLayoutStorageKey(key, groupId); groupLayout.set(storageKey, collapsed);
  try { localStorage.setItem(storageKey, collapsed ? 'stacked' : 'expanded'); } catch { /* view preferences are optional */ }
}

/** View state is separate from the published graph and cannot change its contents. */
/** Fields of the saved view this change does not name (viewport, groups) are kept as they were. */
export function editWorkflowLayout(area: CanvasTaskArea, address: WorkflowViewAddress, change: { node?: { instanceId: string; position: { x: number; y: number } }; viewport?: CanvasWorkflowLayout['viewport']; groups?: (groups: CanvasWorkflowGroup[]) => CanvasWorkflowGroup[] }): CanvasTaskArea {
  const layouts = area.workflowLayouts ?? [], key = workflowViewKey(address);
  const old = layouts.find(layout => workflowViewKey(layout) === key);
  const next: CanvasWorkflowLayout = { ...old, ...address, nodes: old?.nodes ?? [] };
  if (change.node) next.nodes = [...next.nodes.filter(node => node.instanceId !== change.node!.instanceId), change.node];
  if (change.viewport) next.viewport = change.viewport;
  if (change.groups) { const groups = change.groups(old?.groups ?? []); if (groups.length) next.groups = groups; else delete next.groups; }
  return { ...area, workflowLayouts: [...layouts.filter(layout => workflowViewKey(layout) !== key), next] };
}

type Placement = CanvasTaskArea['placements'][number];

/** What the canvas shows beyond saved placements; every field is derived view state and never written back. */
export interface RowProjectionOptions {
  /** Shown heights by card id (fitted text, grown intent cards, slots). */
  heights?: ReadonlyMap<string, number>;
  messagesFor?: (run: Run) => readonly Message[];
  artifacts?: readonly Artifact[];
  /** Cards folded out of sight: neither obstacles nor part of a row's footprint. */
  hidden?: ReadonlySet<string>;
  /** Turns shown as one fold strip at their intent card's place (person/AI folds, attention-fold heads). */
  strips?: ReadonlySet<string>;
  /** Turns merged into an earlier turn's strip (run id → that turn's run id): drawn there, occupying nothing. */
  merged?: ReadonlyMap<string, string>;
  /** Shown cards that are not placements (local drafts, uploads in progress): fixed obstacles. */
  extra?: readonly RowBox[];
}
/** The strip a folded turn is drawn as. */
export const FOLD_STRIP = { width: 550, height: 76 } as const;
export interface RowProjection { placements: Placement[]; slots: RowSlot[] }

/** Local drafts as obstacles: one inside a group box is covered by the box; one folded away blocks nothing. */
export function localDraftObstacles(drafts: ReadonlyArray<{ draftId: string; position: { x: number; y: number }; width: number; height: number }>, inGroup: (id: string) => boolean, hidden: ReadonlySet<string>): RowBox[] {
  return drafts.filter(record => !inGroup(`local-${record.draftId}`) && !hidden.has(`local-${record.draftId}`)).map(record => ({ ...record.position, width: record.width, height: record.height }));
}

/** Absolute boxes of placements, resolving group-relative coordinates. */
export function absoluteBoxes(placements: readonly Placement[], heights: ReadonlyMap<string, number> = new Map()): Array<RowItem & { parentId?: string }> {
  const byId = new Map(placements.map(value => [value.placementId, value]));
  return placements.map(value => {
    let x = 0, y = 0;
    for (let current: Placement | undefined = value, depth = 0; current && depth <= placements.length; current = current.parentPlacementId ? byId.get(current.parentPlacementId) : undefined, depth++) { x += current.position.x; y += current.position.y; }
    return { id: value.placementId, x, y, width: value.width, height: heights.get(value.placementId) ?? value.height, ...(value.parentPlacementId ? { parentId: value.parentPlacementId } : {}) };
  });
}

/** Geometry only; saved user positions and parent-relative group coordinates always win. */
export function projectRowPlacements(area: CanvasTaskArea, runs: readonly Run[], resources: readonly DesignResource[], userPlaced: ReadonlySet<string>, heights: ReadonlyMap<string, number> = new Map(), messagesFor: (run: Run) => readonly Message[] = () => [], artifacts: readonly Artifact[] = []): CanvasTaskArea['placements'] {
  return projectRows(area, runs, resources, userPlaced, { heights, messagesFor, artifacts }).placements;
}

/**
 * The row grammar with one collision rule (row-collision D1/D2). Turns are placed in runRefs order: turn k avoids
 * turns 1..k-1 as already placed and every card the grammar does not move (hand-placed, locked, grouped, free cards,
 * local drafts), by their shown size and only while shown. runRefs only grows, so a new turn never moves an older one.
 */
export function projectRows(area: CanvasTaskArea, runs: readonly Run[], resources: readonly DesignResource[], userPlaced: ReadonlySet<string>, options: RowProjectionOptions = {}): RowProjection {
  const heights = options.heights ?? new Map<string, number>(), messagesFor = options.messagesFor ?? (() => []), artifacts = options.artifacts ?? [], hidden = options.hidden ?? new Set<string>();
  const outputRows = projectTaskOutputs(area.placements, runs, resources), byRun = new Map(runs.map(run => [run.runId, run]));
  const placements = area.placements.map(value => ({ ...value, position: { ...value.position } }));
  const byId = new Map(placements.map(value => [value.placementId, value]));
  const taskByRun = new Map<string, Placement>();
  for (const value of placements) if (value.resourceRef.kind === 'task' && !taskByRun.has(value.resourceRef.resourceId)) taskByRun.set(value.resourceRef.resourceId, value);
  const movable = (value: Placement) => !userPlaced.has(value.placementId) && !value.parentPlacementId && !value.locked;
  const absolute = (value: Placement): { x: number; y: number } => {
    let x = 0, y = 0;
    for (let current: Placement | undefined = value, depth = 0; current && depth <= placements.length; current = current.parentPlacementId ? byId.get(current.parentPlacementId) : undefined, depth++) { x += current.position.x; y += current.position.y; }
    return { x, y };
  };
  const shown = (value: Placement): RowItem => ({ id: value.placementId, ...absolute(value), width: value.width, height: heights.get(value.placementId) ?? value.height });
  const orderedRuns = area.runRefs.flatMap(id => byRun.get(id) ?? []);

  // Each turn's row content first: which cards the grammar lays out, which it leaves alone, and its slots.
  const plans = new Map<string, { task: Placement; outputs: Placement[]; fixed: Placement[]; slots: RowSlot[] }>(), moving = new Set<string>(), ownNotes = new Set<string>();
  for (const run of orderedRuns) {
    const task = taskByRun.get(run.runId); if (!task || plans.has(run.runId)) continue;
    const placed = outputRows.find(row => row.runId === run.runId)?.placed ?? [], delivery = rowDelivery(run, messagesFor(run));
    const cards = placed.flatMap(output => byId.get(output.placementId) ?? []);
    const textOutputs = placed.flatMap(output => artifacts.find(artifact => artifact.artifactId === output.ref.artifactId && artifact.version === output.ref.version) ?? []);
    const outputs: Placement[] = [], fixed: Placement[] = [];
    for (const output of composedOutputs(run, placed, messagesFor(run))) {
      const card = byId.get(output.placementId); if (!card) continue;
      const requestedText = isRequestedTextDeliverable(run, delivery, artifacts.find(artifact => artifact.artifactId === output.ref.artifactId && artifact.version === output.ref.version));
      // A row's incidental notes travel with its notes strip; they neither take a result position nor block one.
      if (output.role === 'notes' && !requestedText) { if (movable(card)) ownNotes.add(card.placementId); continue; }
      if (!movable(card)) { fixed.push(card); continue; }
      if (output.role === 'primary') card.width = 750; else if (card.width === 750) card.width = 360;
      outputs.push(card); moving.add(card.placementId);
    }
    if (movable(task)) moving.add(task.placementId);
    plans.set(run.runId, { task, outputs, fixed, slots: rowSlots(run, { ...absolute(task), width: task.width, height: task.height }, cards.length, delivery, textOutputs) });
  }

  // Cards attached to a card the grammar moves (a sketch drawn on it) are saved relative to it and travel with it.
  const children = new Map<string, Placement[]>();
  for (const value of placements) if (value.parentPlacementId) children.set(value.parentPlacementId, [...children.get(value.parentPlacementId) ?? [], value]);
  const attached = (hostId: string): RowItem[] => {
    const result: RowItem[] = [], seen = new Set<string>([hostId]);
    const walk = (id: string, x: number, y: number) => { for (const child of children.get(id) ?? []) {
      if (seen.has(child.placementId)) continue; seen.add(child.placementId);
      const cx = x + child.position.x, cy = y + child.position.y;
      if (!hidden.has(child.placementId)) result.push({ id: child.placementId, x: cx, y: cy, width: child.width, height: heights.get(child.placementId) ?? child.height });
      walk(child.placementId, cx, cy);
    } };
    walk(hostId, 0, 0); return result;
  };
  const travelling = new Set<string>();
  for (const id of moving) { const walk = (host: string) => { for (const child of children.get(host) ?? []) if (!travelling.has(child.placementId) && child.placementId !== id) { travelling.add(child.placementId); walk(child.placementId); } }; walk(id); }
  /**
   * A row relative to its intent card's top left. While the first result position may still take the primary (an
   * awaited slot) or holds it, it steps by the primary width, so results, slots and branches keep their columns when
   * the primary arrives (D1). A first result that is not the primary steps by its own width: no empty gap.
   */
  const rowLayout = (plan: { task: Placement; outputs: Placement[]; slots: RowSlot[] }) => {
    const items: RowItem[] = [];
    let x = plan.task.width + COLUMN_GAP;
    const step = (width: number, mayBePrimary: boolean) => { x += (items.length === 1 && mayBePrimary ? Math.max(width, PRIMARY_WIDTH) : width) + COLUMN_GAP; };
    for (const card of plan.outputs) { items.push({ id: card.placementId, x, y: 0, width: card.width, height: heights.get(card.placementId) ?? card.height }); step(card.width, card.width >= PRIMARY_WIDTH); }
    for (const slot of plan.slots) { items.push({ id: slot.id, x, y: 0, width: slot.width, height: heights.get(slot.id) ?? slot.height }); step(slot.width, slot.kind === 'pending'); }
    const first = items[0];
    const reserve: RowItem[] = first ? [{ id: `row-reserve:${plan.task.resourceRef.resourceId}`, x: plan.task.width + COLUMN_GAP, y: 0, width: PRIMARY_WIDTH, height: first.height }] : [];
    // A fold only shrinks a row's height: it keeps the row's full width, so folding and unfolding never move columns.
    const extent = Math.max(plan.task.width, ...items.map(item => item.x + item.width), ...reserve.map(item => item.x + item.width));
    return { items, reserve, extent };
  };
  const stripBox = (task: Placement, origin: { x: number; y: number }): RowItem => {
    const plan = plans.get(task.resourceRef.resourceId);
    return { id: task.placementId, ...origin, width: Math.max(FOLD_STRIP.width, plan ? rowLayout(plan).extent : task.width), height: FOLD_STRIP.height };
  };

  // Everything the grammar does not move is a fixed obstacle while it is shown.
  // A folded turn's intent card is hidden behind its strip, and the strip stands where the card was.
  const stripTask = (value: Placement) => value.resourceRef.kind === 'task' && !!options.strips?.has(value.resourceRef.resourceId) && taskByRun.get(value.resourceRef.resourceId) === value;
  const fixedBox = (value: Placement): RowItem => {
    const run = value.resourceRef.kind === 'task' ? value.resourceRef.resourceId : undefined;
    return run && options.strips?.has(run) && taskByRun.get(run) === value ? stripBox(value, absolute(value)) : shown(value);
  };
  // An automatic intent card whose turn has not loaded yet is about to become a row; it blocks nothing meanwhile.
  const pending = (value: Placement) => value.resourceRef.kind === 'task' && movable(value) && !plans.has(value.resourceRef.resourceId);
  const occupied: RowItem[] = [...placements.filter(value => !moving.has(value.placementId) && !travelling.has(value.placementId) && !ownNotes.has(value.placementId) && (!hidden.has(value.placementId) || stripTask(value)) && !pending(value)).map(fixedBox), ...(options.extra ?? []).map((box, index) => ({ ...box, id: `extra:${index}` }))];
  const placedRows = new Map<string, RowItem[]>();
  const slots: RowSlot[] = [];
  for (const [index, run] of orderedRuns.entries()) {
    const plan = plans.get(run.runId); if (!plan || placedRows.has(run.runId)) continue;
    const { task } = plan;
    const head = options.merged?.get(run.runId), headTask = head ? taskByRun.get(head) : undefined;
    const strip = !!options.strips?.has(run.runId);
    const { items, reserve, extent } = rowLayout(plan), shownItems = items.filter(item => !hidden.has(item.id));
    const taskItem: RowItem = strip ? { ...stripBox(task, { x: 0, y: 0 }) } : { id: task.placementId, x: 0, y: 0, width: task.width, height: heights.get(task.placementId) ?? task.height };
    // Sketches attached to the moving cards are part of the row; a row never avoids its own attachments.
    const riders = strip ? [] : [...movable(task) ? attached(task.placementId) : [], ...shownItems.flatMap(item => byId.has(item.id) ? attached(item.id).map(box => ({ ...box, x: box.x + item.x, y: box.y + item.y })) : [])];
    const visible = strip ? [] : [...shownItems, ...shownItems.length ? reserve : [], ...riders];
    // `base` is where the row's relative content starts; `footprint` is what the row now occupies.
    let base: { x: number; y: number }, footprint: RowItem[];
    if (head && headTask && placedRows.has(head)) {
      // Merged into an earlier strip: drawn at that strip and occupying nothing of its own.
      if (movable(task)) task.position = absolute(headTask);
      base = absolute(task); footprint = [{ id: `row-span:${run.runId}`, ...base, width: extent, height: 0 }];
    } else if (movable(task)) {
      const previous = orderedRuns.slice(0, index).filter(value => value.conversationId === run.conversationId).at(-1);
      const sourceId = run.continuationOfRunId ?? run.lineage?.sourceRunId ?? run.frozenInput.previousRunId ?? previous?.runId;
      const sourceRun = sourceId && taskByRun.has(sourceId) ? sourceId : previous && taskByRun.has(previous.runId) ? previous.runId : undefined;
      let preferred = { ...task.position }, mode: 'continue' | 'fork' = 'continue';
      if (sourceRun) {
        const source = taskByRun.get(sourceRun)!, sourceBoxes = placedRows.get(sourceRun) ?? [shown(source)];
        // A branch takes a whole new column at its source's height; a continuation goes below the whole source row.
        if (run.lineage?.mode === 'fork') { preferred = { x: nextRowColumn(occupied), y: absolute(source).y }; mode = 'fork'; }
        else preferred = { x: absolute(source).x, y: Math.max(...sourceBoxes.map(box => box.y + box.height)) + ROW_GAP };
      } else if (index > 0 && previous === undefined) { preferred = { x: nextRowColumn(occupied), y: 0 }; mode = 'fork'; }
      footprint = placeRow([taskItem, ...visible], preferred, occupied, mode);
      task.position = { x: footprint[0]!.x, y: footprint[0]!.y }; base = { ...task.position };
    } else {
      // A hand-placed intent card keeps its place; only its laid-out results slide right past what they meet.
      // The group boxes holding the intent card hold its results too.
      const ancestors = new Set<string>();
      for (let id = task.parentPlacementId; id && !ancestors.has(id); id = byId.get(id)?.parentPlacementId) ancestors.add(id);
      // The intent card stays, so its own attachments stay with it (fixed obstacles); its results' riders slide too.
      const origin = absolute(task), placed = placeRow(visible, origin, occupied.filter(box => !ancestors.has(box.id)), 'fork');
      base = { x: placed.length ? placed[0]!.x - visible[0]!.x : origin.x, y: origin.y };
      footprint = placed;
    }
    for (const item of items) {
      const position = { x: base.x + item.x, y: base.y + item.y }, card = byId.get(item.id);
      if (card) card.position = position;
      else { const slot = plan.slots.find(value => value.id === item.id); if (slot) slots.push({ ...slot, position }); }
    }
    occupied.push(...footprint);
    // A continuation goes below everything the row shows: its laid-out cards, its intent card or strip, and its
    // hand-placed or grouped results with their group boxes.
    if (head && headTask && placedRows.has(head)) placedRows.set(run.runId, placedRows.get(head)!);
    else {
      const own = plan.fixed.filter(card => !hidden.has(card.placementId));
      const groups = [...new Set(own.flatMap(card => card.parentPlacementId ? [card.parentPlacementId] : []))].flatMap(id => byId.get(id) ?? []).filter(group => !hidden.has(group.placementId));
      placedRows.set(run.runId, [...footprint, ...movable(task) ? [] : [fixedBox(task)], ...[...own, ...groups].map(shown)]);
    }
  }
  return { placements, slots };
}
