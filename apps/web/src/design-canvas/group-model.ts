// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { groupModelText } from './group-model.text.js';
import { groupMemberBlockers, type CanvasPlacement, type CanvasTaskArea, type CanvasWorkflowGroup } from '@aimo/contracts/web';
import type { CanvasEdit } from './canvas-history.js';
import { absoluteBoxes } from './container-nodes.js';
import type { WorkflowViewAddress } from './layout.js';

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };

/** Room around the members, with a taller top edge for the group's title bar. */
export const GROUP_PADDING = { side: 24, top: 48 } as const;
export const STACK_OFFSET = 8;
export function groupStackLayout(members: readonly { width: number; height: number }[]): { width: number; height: number; layers: number } {
  const cover = members[0], layers = Math.min(3, members.length), offset = Math.max(0, layers - 1) * STACK_OFFSET;
  return { width: Math.min(380, Math.max(240, cover?.width ?? 320)) + offset, height: GROUP_PADDING.top + Math.min(230, Math.max(100, cover?.height ?? 180)) + offset, layers };
}
const MAX_SIDE = 10_000, MAX_GROUPS = 256;
export const WORKFLOW_GROUP_PREFIX = 'workflow-group:';
export const isGroupPlacement = (placement: CanvasPlacement | undefined): boolean => placement?.resourceRef.kind === 'group';
export const groupTitle = (placement: CanvasPlacement): string => placement.resourceRef.label ?? groupModelText.group;
const newGroupId = (): string => `group-${crypto.randomUUID()}`;
const cleanTitle = (title: string): string => {
  const value = title.trim().slice(0, 256);
  if (!value) throw new Error(groupModelText.nameRequired);
  return value;
};

/** `skipped` are chosen cards that cannot join a box yet (derived slots, uploads in flight, unsaved notes); never dropped silently. */
export interface GroupSelection { ids: string[]; disabledReason?: string; skipped?: string[] }
/**
 * A local draft as grouping sees it: kept on this browser only, so its group membership is too. `position` is
 * relative to its group box when it has one, like a placement's.
 */
export interface LocalMember { id: string; draftId: string; groupPlacementId?: string; groupOrigin?: Point; position: Point; width: number; height: number }

/** The local draft's container: its group box while that box is on the canvas, else the canvas itself. */
const localContainer = (area: CanvasTaskArea, local: LocalMember): string | undefined => local.groupPlacementId && area.placements.some(value => value.placementId === local.groupPlacementId) ? local.groupPlacementId : undefined;

export function placementGroupSelection(area: CanvasTaskArea, selectedIds: readonly string[], locals: readonly LocalMember[] = []): GroupSelection {
  const selected = [...new Set(selectedIds)], byId = new Map(area.placements.map(placement => [placement.placementId, placement])), localById = new Map(locals.map(local => [local.id, local]));
  const ids = selected.filter(id => byId.has(id) || localById.has(id)), skipped = selected.filter(id => !byId.has(id) && !localById.has(id));
  const containers = ids.map(id => byId.get(id)?.parentPlacementId ?? (localById.has(id) ? localContainer(area, localById.get(id)!) : undefined));
  const blockers = groupMemberBlockers(ids.map((id, index) => ({ parentPlacementId: containers[index], locked: byId.get(id)?.locked })));
  const reason = ids.length < 2 ? groupModelText.selectCards
    : blockers.includes('different_parent') ? groupModelText.sameLevel
    : blockers.includes('locked_member') ? groupModelText.locked
    : area.placements.length >= 2000 ? groupModelText.cardLimit : undefined;
  return { ids, ...(reason ? { disabledReason: reason } : {}), ...(skipped.length ? { skipped } : {}) };
}

/**
 * One answer for "can these be grouped" used by both the grouping entry points and the group action: derived cards
 * (not placements, not local drafts) that `slotCard` can turn into a real card count toward the two cards a group
 * needs; the rest are named as not ready. `kept` are the chosen ids that are already cards.
 */
export function resolveGrouping<T>(nodeIds: readonly string[], isCard: (id: string) => boolean, slotCard: (id: string) => T | undefined, select: (ids: readonly string[]) => GroupSelection): { kept: string[]; slotCards: T[]; notReady: number; chosen: GroupSelection; disabledReason?: string } {
  const derived = nodeIds.filter(id => !isCard(id)), slotCards = derived.flatMap(id => { const card = slotCard(id); return card === undefined ? [] : [card]; });
  const notReady = derived.length - slotCards.length, kept = nodeIds.filter(id => !derived.includes(id)), chosen = select(kept), total = chosen.ids.length + slotCards.length;
  const disabledReason = chosen.disabledReason && !(chosen.disabledReason === groupModelText.selectCards && total >= 2) ? (notReady && total < 2 ? groupModelText.notReady(notReady) : chosen.disabledReason) : undefined;
  return { kept, slotCards, notReady, chosen, ...(disabledReason ? { disabledReason } : {}) };
}

export function workflowGroupSelection(nodeIds: readonly string[], groups: readonly CanvasWorkflowGroup[], selectedIds: readonly string[]): GroupSelection {
  const nodes = new Set(nodeIds), ids = [...new Set(selectedIds)].filter(id => nodes.has(id)), grouped = new Set(groups.flatMap(group => group.instanceIds));
  const disabledReason = ids.length < 2 ? groupModelText.selectWorkflowNodes
    : groups.length >= MAX_GROUPS ? groupModelText.groupLimit
    : ids.some(id => grouped.has(id)) ? groupModelText.alreadyGrouped : undefined;
  return { ids, ...(disabledReason ? { disabledReason } : {}) };
}

/** The box around the given member boxes, padded for the title bar and bounded by the service's size limits. */
export function groupBox(members: readonly Box[]): Box {
  const left = Math.min(...members.map(value => value.x)) - GROUP_PADDING.side, top = Math.min(...members.map(value => value.y)) - GROUP_PADDING.top;
  const right = Math.max(...members.map(value => value.x + value.width)) + GROUP_PADDING.side, bottom = Math.max(...members.map(value => value.y + value.height)) + GROUP_PADDING.side;
  return { x: Math.round(left), y: Math.round(top), width: Math.min(MAX_SIDE, Math.max(80, Math.round(right - left))), height: Math.min(MAX_SIDE, Math.max(60, Math.round(bottom - top))) };
}

/**
 * Groups task-area cards under a new group box. Members keep their place on screen: their positions become
 * relative to the box, which takes the members' common container. Cards in different containers
 * and locked cards cannot be grouped together. Local drafts join the box on this browser only.
 */
export function groupPlacements(area: CanvasTaskArea, placementIds: readonly string[], title: string, groupId = newGroupId(), locals: readonly LocalMember[] = []): Extract<CanvasEdit, { kind: 'patch' }> {
  const selection = placementGroupSelection(area, placementIds, locals);
  if (selection.disabledReason) throw new Error(selection.disabledReason);
  const ids = new Set(selection.ids), members = area.placements.filter(value => ids.has(value.placementId)), localMembers = locals.filter(local => ids.has(local.id));
  const parent = members[0]?.parentPlacementId ?? (localMembers[0] && localContainer(area, localMembers[0]));
  const box = groupBox([...members, ...localMembers].map(value => ({ ...value.position, width: value.width, height: value.height })));
  const group: CanvasPlacement = { placementId: groupId, resourceRef: { kind: 'group', resourceId: groupId, label: cleanTitle(title) }, ...(parent ? { parentPlacementId: parent } : {}), position: { x: box.x, y: box.y }, width: box.width, height: box.height, collapsed: true, locked: false };
  const first = area.placements.findIndex(value => ids.has(value.placementId));
  return { kind: 'patch', changes: [
    { placementId: groupId, index: first >= 0 ? first : area.placements.length, after: group },
    ...members.map(member => ({ placementId: member.placementId, index: area.placements.indexOf(member), before: structuredClone(member), after: { ...structuredClone(member), parentPlacementId: groupId, position: { x: member.position.x - box.x, y: member.position.y - box.y } } })),
  ] };
}

/** Grouping cards and local drafts together: the box and placements on the service, the drafts on this browser, one step. */
export function groupCards(area: CanvasTaskArea, ids: readonly string[], title: string, locals: readonly LocalMember[], groupId = newGroupId()): CanvasEdit {
  const patch = groupPlacements(area, ids, title, groupId, locals), group = patch.changes[0]!.after!, box = group.position, chosen = new Set(ids);
  const groupOrigin = canvasOrigin(area, group.parentPlacementId, box);
  const changes = locals.filter(local => chosen.has(local.id)).map(local => ({ draftId: local.draftId, before: localPlace(local), after: { position: { x: local.position.x - box.x, y: local.position.y - box.y }, groupPlacementId: groupId, groupOrigin } }));
  return changes.length ? { kind: 'batch', edits: [patch, { kind: 'local', changes }] } : patch;
}

const localPlace = (local: LocalMember) => ({ position: { ...local.position }, ...(local.groupPlacementId ? { groupPlacementId: local.groupPlacementId, ...(local.groupOrigin ? { groupOrigin: { ...local.groupOrigin } } : {}) } : {}) });
/** Where a point inside `container` (or on the canvas itself) is drawn on the canvas. */
const canvasOrigin = (area: CanvasTaskArea, container: string | undefined, at: Point = { x: 0, y: 0 }): Point => {
  const origin = container ? absoluteBoxes(area.placements).get(container) : undefined;
  return { x: (origin?.x ?? 0) + at.x, y: (origin?.y ?? 0) + at.y };
};
/** Local drafts leaving a group box: back in the box's own container, where they stay on screen. */
export function ungroupLocals(area: CanvasTaskArea, groupPlacementId: string, locals: readonly LocalMember[]): Extract<CanvasEdit, { kind: 'local' }> | undefined {
  const group = area.placements.find(value => value.placementId === groupPlacementId); if (!group) return undefined;
  const outer = group.parentPlacementId;
  const changes = locals.filter(local => local.groupPlacementId === groupPlacementId).map(local => ({ draftId: local.draftId, before: localPlace(local), after: { position: { x: local.position.x + group.position.x, y: local.position.y + group.position.y }, ...(outer ? { groupPlacementId: outer, groupOrigin: canvasOrigin(area, outer) } : {}) } }));
  return changes.length ? { kind: 'local', changes } : undefined;
}

/**
 * A copy of a card beside the original; a group is copied with everything inside it. Copies get new ids, their
 * children are re-parented to the copies, and the whole copy is one patch, so one undo removes it.
 */
export function duplicatePlacementTree(area: CanvasTaskArea, source: CanvasPlacement, offset = 30, newId = (placement: CanvasPlacement): string => isGroupPlacement(placement) ? newGroupId() : `placement-${crypto.randomUUID()}`): Extract<CanvasEdit, { kind: 'patch' }> {
  const copies: CanvasPlacement[] = [];
  const copy = (placement: CanvasPlacement, parent: string | undefined, depth: number): void => {
    if (depth > area.placements.length) return;
    const placementId = newId(placement), { parentPlacementId: _parent, ...rest } = structuredClone(placement);
    copies.push({ ...rest, placementId, ...(isGroupPlacement(placement) ? { resourceRef: { ...rest.resourceRef, resourceId: placementId } } : {}), ...(parent ? { parentPlacementId: parent } : {}), position: depth ? rest.position : { x: rest.position.x + offset, y: rest.position.y + offset } });
    for (const child of area.placements) if (child.parentPlacementId === placement.placementId) copy(child, placementId, depth + 1);
  };
  copy(source, source.parentPlacementId, 0);
  if (area.placements.length + copies.length > 2000) throw new Error(groupModelText.copyLimit);
  return { kind: 'patch', changes: copies.map((after, index) => ({ placementId: after.placementId, index: area.placements.length + index, after })) };
}

/** Removes the box and returns its members to the box's own container, where they stay on screen. */
export function ungroupPlacement(area: CanvasTaskArea, groupPlacementId: string): Extract<CanvasEdit, { kind: 'patch' }> {
  const index = area.placements.findIndex(value => value.placementId === groupPlacementId), group = area.placements[index];
  if (!group || !isGroupPlacement(group)) throw new Error(groupModelText.notGroup);
  return { kind: 'patch', changes: [
    ...area.placements.flatMap((member, memberIndex) => {
      if (member.parentPlacementId !== groupPlacementId) return [];
      const { parentPlacementId: _parent, ...rest } = member;
      const after: CanvasPlacement = { ...structuredClone(rest), ...(group.parentPlacementId ? { parentPlacementId: group.parentPlacementId } : {}), position: { x: member.position.x + group.position.x, y: member.position.y + group.position.y } };
      return [{ placementId: member.placementId, index: memberIndex, before: structuredClone(member), after }];
    }),
    { placementId: groupPlacementId, index, before: structuredClone(group) },
  ] };
}

export function renameGroupPlacement(area: CanvasTaskArea, groupPlacementId: string, title: string): Extract<CanvasEdit, { kind: 'patch' }> {
  const index = area.placements.findIndex(value => value.placementId === groupPlacementId), group = area.placements[index];
  if (!group || !isGroupPlacement(group)) throw new Error(groupModelText.notGroup);
  return { kind: 'patch', changes: [{ placementId: groupPlacementId, index, before: structuredClone(group), after: { ...structuredClone(group), resourceRef: { ...group.resourceRef, label: cleanTitle(title) } } }] };
}

/** React Flow draws a container before its contents; the stored order is not significant to the service. */
export function parentsFirst<T extends { id: string; parentId?: string }>(nodes: readonly T[]): T[] {
  const byId = new Map(nodes.map(node => [node.id, node])), placed = new Set<string>(), ordered: T[] = [];
  const visit = (node: T, depth: number): void => {
    if (placed.has(node.id) || depth > 64) return;
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (parent) visit(parent, depth + 1);
    placed.add(node.id); ordered.push(node);
  };
  for (const node of nodes) visit(node, 0);
  return ordered;
}

/**
 * Where a workflow group is drawn: its saved box, like a task-area group box; a group saved without one
 * (by another client) is drawn around its members where they are shown.
 */
export function workflowGroupBox(group: CanvasWorkflowGroup, members: ReadonlyMap<string, Box>): Box | undefined {
  if (group.position && group.size) return { ...group.position, ...group.size };
  const boxes = group.instanceIds.flatMap(id => members.get(id) ?? []);
  return boxes.length ? groupBox(boxes) : undefined;
}

/**
 * Groups workflow nodes of one view. Group members must be saved nodes of the view, so members still in
 * automatic placement are saved where they are shown, in the same step.
 */
export function groupWorkflowNodes(address: WorkflowViewAddress, groups: readonly CanvasWorkflowGroup[], saved: ReadonlyMap<string, Point>, shown: ReadonlyMap<string, Box>, instanceIds: readonly string[], title: string, groupId = newGroupId()): CanvasEdit {
  const ids = [...new Set(instanceIds)].filter(id => shown.has(id));
  if (ids.length < 2) throw new Error(groupModelText.selectNodes);
  if (groups.length >= MAX_GROUPS) throw new Error(groupModelText.groupLimit);
  const grouped = new Set(groups.flatMap(group => group.instanceIds));
  if (ids.some(id => grouped.has(id))) throw new Error(groupModelText.alreadyGrouped);
  const box = groupBox(ids.map(id => shown.get(id)!));
  const group: CanvasWorkflowGroup = { groupId, title: cleanTitle(title), instanceIds: ids as [string, ...string[]], position: { x: box.x, y: box.y }, size: { width: box.width, height: box.height } };
  const unplaced = ids.filter(id => !saved.has(id));
  return { kind: 'batch', edits: [
    ...(unplaced.length ? [{ kind: 'layout' as const, address, moves: unplaced.map(id => ({ instanceId: id, after: { x: shown.get(id)!.x, y: shown.get(id)!.y } })) }] : []),
    { kind: 'groups', address, changes: [{ groupId, after: group }] },
  ] };
}

export function ungroupWorkflow(address: WorkflowViewAddress, group: CanvasWorkflowGroup): CanvasEdit {
  return { kind: 'groups', address, changes: [{ groupId: group.groupId, before: structuredClone(group) }] };
}

export function renameWorkflowGroup(address: WorkflowViewAddress, group: CanvasWorkflowGroup, title: string): CanvasEdit {
  return { kind: 'groups', address, changes: [{ groupId: group.groupId, before: structuredClone(group), after: { ...structuredClone(group), title: cleanTitle(title) } }] };
}

/** Dragging a workflow group box moves its members by the same amount, as one step. */
export function moveWorkflowGroup(address: WorkflowViewAddress, group: CanvasWorkflowGroup, box: Box, to: Point, saved: ReadonlyMap<string, Point>, shown: ReadonlyMap<string, Box>): CanvasEdit {
  const dx = to.x - box.x, dy = to.y - box.y;
  const moves = group.instanceIds.flatMap(id => { const at = shown.get(id); if (!at) return []; const before = saved.get(id); return [{ instanceId: id, ...(before ? { before: { ...before } } : {}), after: { x: at.x + dx, y: at.y + dy } }]; });
  const expanded = group.size ?? groupBox(group.instanceIds.flatMap(id => shown.get(id) ?? []));
  const after: CanvasWorkflowGroup = { ...structuredClone(group), position: { x: to.x, y: to.y }, size: { width: expanded.width, height: expanded.height } };
  return { kind: 'batch', edits: [{ kind: 'layout', address, moves }, { kind: 'groups', address, changes: [{ groupId: group.groupId, before: structuredClone(group), after }] }] };
}
