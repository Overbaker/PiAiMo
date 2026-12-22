// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ArtifactRef, CanvasPlacement, CanvasTaskArea, DesignResource, Run } from '@aimo/contracts/web';
import { placedArtifacts, projectTaskOutputs } from './task-outputs.js';

/**
 * Which turns own each card on a task area (card-ownership D1). Derived from the saved area and the runs only;
 * never stored. Folding, attention folds, stage strips and stage wrapping all read this one answer.
 */
export interface OwnedRow {
  runId: string;
  /** The turn's intent card(s); the first is the row's card. */
  tasks: string[];
  /** Result cards, as `projectTaskOutputs` counts them (first card per exact version, never the turn's own inputs). */
  outputs: string[];
  /** Transient row slots (`row-slot:*`) the caller drew for this turn. */
  slots: string[];
  /** Input cards this turn read; shared with every other turn that read them. */
  inputs: string[];
}
export interface CardOwnership {
  /** Card id → the turns that own it, in area order. A card with no entry is free. */
  owners: Map<string, string[]>;
  rows: Map<string, OwnedRow>;
  /** Every card id in a stable order: placements in saved order, then local drafts, then slots. */
  order: string[];
  /** Card id → the card or group box it is drawn in. */
  parents: Map<string, string>;
}

type Placement = CanvasPlacement;
/**
 * A browser-local draft card (`local-<draftId>`): a turn reads it through its synced artifact or its device
 * original, so it is an input card like any other. `parentId` is the group box it is drawn in.
 */
export interface LocalCard { id: string; parentId?: string; artifactRef?: ArtifactRef; deviceFileRef?: { deviceId: string; fileId: string; version: number } }
const fileKey = (ref: { deviceId: string; fileId: string; version: number }): string => JSON.stringify([ref.deviceId, ref.fileId, ref.version]);
const refKey = (ref: ArtifactRef): string => `${ref.artifactId}@${ref.version}`;
const NOT_INPUT_KINDS: ReadonlySet<string> = new Set(['task', 'group']);

export function cardOwnership(area: Pick<CanvasTaskArea, 'runRefs' | 'placements'>, runs: readonly Run[], resources: readonly DesignResource[], slots: ReadonlyArray<{ id: string; runId: string }> = [], locals: readonly LocalCard[] = []): CardOwnership {
  const placements = area.placements, byId = new Map(placements.map(value => [value.placementId, value]));
  const order = area.runRefs, rank = (runId: string) => { const index = order.indexOf(runId); return index < 0 ? Number.MAX_SAFE_INTEGER : index; };
  const direct = new Map<string, Set<string>>(), own = (id: string, runId: string) => { const set = direct.get(id) ?? new Set<string>(); set.add(runId); direct.set(id, set); };
  const rows = new Map<string, OwnedRow>(), byRun = new Map(runs.map(run => [run.runId, run]));
  const row = (runId: string): OwnedRow => { let value = rows.get(runId); if (!value) rows.set(runId, value = { runId, tasks: [], outputs: [], slots: [], inputs: [] }); return value; };
  for (const placement of placements) if (placement.resourceRef.kind === 'task' && byRun.has(placement.resourceRef.resourceId)) {
    row(placement.resourceRef.resourceId).tasks.push(placement.placementId); own(placement.placementId, placement.resourceRef.resourceId);
  }
  const outputs = new Set<string>();
  for (const entry of projectTaskOutputs(placements, runs, resources)) for (const { placementId } of entry.placed) {
    if (direct.has(placementId)) continue;
    row(entry.runId).outputs.push(placementId); own(placementId, entry.runId); outputs.add(placementId);
  }
  // Inputs: the card showing an input artifact (first card per version, like results) or an input resource.
  const artifacts = placedArtifacts(placements, resources), byResource = new Map<string, string>();
  for (const placement of placements) if (!NOT_INPUT_KINDS.has(placement.resourceRef.kind) && placement.resourceRef.kind !== 'artifact' && !byResource.has(placement.resourceRef.resourceId)) byResource.set(placement.resourceRef.resourceId, placement.placementId);
  for (const [runId, value] of rows) {
    const run = byRun.get(runId)!, input = run.frozenInput;
    const ids = [...input.inputArtifactRefs ?? [], ...(input.selectionRefs ?? []).map(selection => selection.artifactRef)].map(ref => artifacts.get(refKey(ref)))
      .concat((input.inputResourceIds ?? []).map(id => byResource.get(id)));
    for (const id of ids) {
      if (!id || outputs.has(id) || value.inputs.includes(id) || NOT_INPUT_KINDS.has(byId.get(id)?.resourceRef.kind ?? 'task')) continue;
      value.inputs.push(id); own(id, runId);
    }
  }
  for (const local of locals) for (const [runId, value] of rows) {
    const input = byRun.get(runId)!.frozenInput;
    const read = local.artifactRef && [...input.inputArtifactRefs ?? [], ...(input.selectionRefs ?? []).map(selection => selection.artifactRef)].some(ref => refKey(ref) === refKey(local.artifactRef!))
      || local.deviceFileRef && (input.inputDeviceFileRefs ?? []).some(ref => fileKey(ref) === fileKey(local.deviceFileRef!));
    if (read && !value.inputs.includes(local.id)) { value.inputs.push(local.id); own(local.id, runId); }
  }
  for (const slot of slots) if (rows.has(slot.runId)) { row(slot.runId).slots.push(slot.id); own(slot.id, slot.runId); }
  // Attached cards follow the card they sit on; a group is owned by the turns that own all of its contents.
  const resolved = new Map<string, string[]>(), children = new Map<string, Placement[]>();
  for (const placement of placements) if (placement.parentPlacementId) children.set(placement.parentPlacementId, [...children.get(placement.parentPlacementId) ?? [], placement]);
  const localsIn = new Map<string, LocalCard[]>();
  for (const local of locals) if (local.parentId) localsIn.set(local.parentId, [...localsIn.get(local.parentId) ?? [], local]);
  const localOwners = (local: LocalCard): string[] => [...direct.get(local.id) ?? []];
  const resolve = (placement: Placement, depth: number): string[] => {
    const known = resolved.get(placement.placementId); if (known) return known;
    if (depth > placements.length) return [];
    let result: string[] = [...direct.get(placement.placementId) ?? []];
    if (placement.resourceRef.kind === 'group') {
      const inside = [...(children.get(placement.placementId) ?? []).map(child => resolve(child, depth + 1)), ...(localsIn.get(placement.placementId) ?? []).map(localOwners)];
      result = inside.length ? inside.reduce((common, next) => common.filter(id => next.includes(id))) : [];
    } else if (!result.length && placement.parentPlacementId) {
      const parent = byId.get(placement.parentPlacementId);
      if (parent && parent.resourceRef.kind !== 'group') result = resolve(parent, depth + 1);
    }
    result = [...new Set(result)].sort((a, b) => rank(a) - rank(b));
    resolved.set(placement.placementId, result);
    return result;
  };
  const owners = new Map<string, string[]>();
  for (const placement of placements) { const value = resolve(placement, 0); if (value.length) owners.set(placement.placementId, value); }
  for (const local of locals) { const value = localOwners(local).sort((a, b) => rank(a) - rank(b)); if (value.length) owners.set(local.id, value); }
  for (const slot of slots) if (direct.has(slot.id)) owners.set(slot.id, [slot.runId]);
  return { owners, rows, order: [...placements.map(value => value.placementId), ...locals.map(local => local.id), ...slots.map(slot => slot.id)], parents: new Map([...placements.flatMap(value => value.parentPlacementId ? [[value.placementId, value.parentPlacementId] as const] : []), ...locals.flatMap(local => local.parentId ? [[local.id, local.parentId] as const] : [])]) };
}

const asSet = (runIds: Iterable<string>): ReadonlySet<string> => runIds instanceof Set ? runIds : new Set(runIds);

/**
 * Cards hidden by folded turns: owned, and every owner folded. A card several turns read stays where it is until
 * all of them are folded. Cards inside a hidden group box go with the box; a box whose contents include a card
 * that some unfolded turn still owns stays visible, since a group's owners are only the turns its contents share.
 */
export function hiddenByFolds(ownership: CardOwnership, folded: Iterable<string>): Set<string> {
  const runs = asSet(folded), hidden = new Set<string>();
  if (!runs.size) return hidden;
  const allFolded = (id: string): boolean => { const owners = ownership.owners.get(id); return !!owners?.length && owners.every(runId => runs.has(runId)); };
  for (const id of ownership.order) if (allFolded(id)) hidden.add(id);
  if (hidden.size) {
    const children = new Map<string, string[]>();
    for (const [child, parent] of ownership.parents) children.set(parent, [...children.get(parent) ?? [], child]);
    const keeps = (id: string, depth: number): boolean => depth <= ownership.order.length && (children.get(id) ?? []).some(child => (!!ownership.owners.get(child)?.length && !allFolded(child)) || keeps(child, depth + 1));
    for (const id of [...hidden]) if (keeps(id, 0)) hidden.delete(id);
  }
  if (hidden.size) for (const id of ownership.order) {
    let parent = ownership.parents.get(id), depth = 0;
    while (parent && depth++ <= ownership.order.length) { if (hidden.has(parent)) { hidden.add(id); break; } parent = ownership.parents.get(parent); }
  }
  return hidden;
}

/** What wrapping these turns takes: owned cards whose owners are all among them, in a stable order. */
export function wrapMembers(ownership: CardOwnership, runIds: Iterable<string>): string[] {
  const runs = asSet(runIds);
  return ownership.order.filter(id => { const owners = ownership.owners.get(id); return !!owners?.length && owners.every(runId => runs.has(runId)); });
}

/** A turn's own row cards for the row grammar: its intent card, results and slots (inputs keep their place). */
export function rowCards(ownership: CardOwnership, runId: string): string[] {
  const row = ownership.rows.get(runId);
  return row ? [...row.tasks.slice(0, 1), ...row.outputs, ...row.slots] : [];
}

/**
 * Lifts cards to the canvas level for one new box: a card inside a group box or sitting on another card is
 * replaced by its outermost container, so the box never splits a container. Order is kept, duplicates removed.
 */
export function liftToCanvas(placements: readonly Placement[], ids: readonly string[]): string[] {
  const byId = new Map(placements.map(value => [value.placementId, value])), result: string[] = [];
  for (const id of ids) {
    let top = byId.get(id); if (!top) { if (!result.includes(id)) result.push(id); continue; }
    for (let depth = 0; top.parentPlacementId && byId.has(top.parentPlacementId) && depth <= placements.length; depth++) top = byId.get(top.parentPlacementId)!;
    if (!result.includes(top.placementId)) result.push(top.placementId);
  }
  return result;
}

/**
 * Attention for input cards (card-ownership D4): attention rows stay one turn each, and every input card takes the
 * highest level among its owners' rows (or keeps its own, if higher). Free cards are left as attention set them.
 */
export function inputAttention<L extends string>(levels: Map<string, L>, ownership: CardOwnership | undefined, taskOf: (runId: string) => string | undefined, rank: Readonly<Record<L, number>>): Map<string, L> {
  for (const row of ownership?.rows.values() ?? []) for (const id of row.inputs) {
    let best = levels.get(id);
    for (const runId of ownership!.owners.get(id) ?? []) { const task = taskOf(runId), level = task === undefined ? undefined : levels.get(task); if (level && (!best || rank[level] > rank[best])) best = level; }
    if (best) levels.set(id, best);
  }
  return levels;
}
