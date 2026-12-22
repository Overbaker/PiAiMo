// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
type Point = { x: number; y: number };

/** The selection-only part of React Flow's node changes; position and removal changes are not authority here. */
export interface SelectChange { type: string; id?: string; selected?: boolean }

/** Applies React Flow select changes to the canvas's own selection, keeping the order cards were chosen in. */
export function applySelectChanges(current: readonly string[], changes: readonly SelectChange[]): string[] {
  let next = [...current];
  for (const change of changes) {
    if (change.type !== 'select' || !change.id) continue;
    if (change.selected) { if (!next.includes(change.id)) next.push(change.id); }
    else next = next.filter(id => id !== change.id);
  }
  return next.length === current.length && next.every((id, index) => id === current[index]) ? current as string[] : next;
}

/**
 * Which cards a drag moves. Dragging a selected card, or adding to the selection with a modifier,
 * moves every dragged card together; dragging an unselected card on its own moves only that card,
 * whatever was selected before.
 */
export function dragScope(nodeId: string, nodeWasSelected: boolean, additive: boolean, draggedIds: readonly string[]): string[] {
  return nodeWasSelected || additive ? [...new Set([nodeId, ...draggedIds])] : [nodeId];
}

/** Pairs saved and dropped positions; cards that did not actually move are left out. */
export function movedPositions(saved: ReadonlyMap<string, Point>, dropped: ReadonlyArray<{ id: string; position: Point }>): Array<{ id: string; before: Point; after: Point }> {
  return dropped.flatMap(node => {
    const before = saved.get(node.id);
    if (!before || before.x === node.position.x && before.y === node.position.y) return [];
    return [{ id: node.id, before: { ...before }, after: { x: node.position.x, y: node.position.y } }];
  });
}
