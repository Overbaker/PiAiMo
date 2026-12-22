// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
/** Browser-safe geometry: all boxes must already be in absolute canvas coordinates. */
export interface RowBox { x: number; y: number; width: number; height: number }

/** A new column clears every occupied row, including wide primary cards, with the normal 30-unit gap. */
export function nextRowColumn(boxes: readonly RowBox[], minimum = 0, gap = 30): number {
  return boxes.reduce((right, box) => Math.max(right, box.x + box.width + gap), minimum);
}

/** Room kept between a new row and the floating dock (D16 4). */
export const DOCK_CLEARANCE = 24;
/**
 * How far to pan the view up so a newly placed row's intent card clears the dock band (dock top − 24 px down to
 * the window bottom). Cards above the band, or entirely below the window, need no pan (0).
 */
export function dockClearancePan(cardBottom: number, dockTop: number, windowHeight: number): number {
  const band = dockTop - DOCK_CLEARANCE;
  return cardBottom > band && cardBottom <= windowHeight ? Math.ceil(cardBottom - band) : 0;
}

/**
 * How far to pan the view left (positive) or right (negative) so a new row's intent card is fully on screen with the
 * dock clearance as margin: a branch takes a whole new column and can land past the window edge. 0 when it shows.
 */
export function rowRevealPan(cardLeft: number, cardRight: number, windowWidth: number, visibleLeft = DOCK_CLEARANCE): number {
  if (cardRight > windowWidth - DOCK_CLEARANCE) return Math.ceil(Math.min(cardRight - (windowWidth - DOCK_CLEARANCE), cardLeft - visibleLeft));
  return cardLeft < visibleLeft ? Math.floor(cardLeft - visibleLeft) : 0;
}

/** A box with the card id it stands for; the id is carried through placement unchanged. */
export interface RowItem extends RowBox { id: string }

/** Gaps of the row grammar: rows of one column 60 apart, columns and cards of one row 30 apart. */
export const ROW_GAP = 60, COLUMN_GAP = 30;
/** The first result position of a row always reserves the primary card's width, before and after delivery. */
export const PRIMARY_WIDTH = 750;

/** Positive-area intersection; touching edges and empty boxes never collide. */
export function boxesOverlap(a: RowBox, b: RowBox): boolean {
  return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0
    && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * One row's collision rule (row-collision D1). `envelope` is the row relative to its origin (the intent card's top
 * left); the row moves as one piece. `continue` keeps x and moves down below whatever it meets; `fork` keeps y and
 * moves right. One-dimensional only, so a row never jumps somewhere unexpected. Returns absolute boxes.
 */
export function placeRow(envelope: readonly RowItem[], preferred: { x: number; y: number }, obstacles: readonly RowBox[], mode: 'continue' | 'fork'): RowItem[] {
  let { x, y } = preferred;
  // Each step moves the row past at least one (box, obstacle) pair for good, so the loop is bounded by their count.
  for (let step = 0; step <= envelope.length * obstacles.length; step++) {
    let next: number | undefined;
    for (const box of envelope) {
      const placed = { ...box, x: x + box.x, y: y + box.y };
      for (const obstacle of obstacles) {
        if (!boxesOverlap(placed, obstacle)) continue;
        const moved = mode === 'continue' ? obstacle.y + obstacle.height + ROW_GAP - box.y : obstacle.x + obstacle.width + COLUMN_GAP - box.x;
        next = Math.max(next ?? moved, moved);
      }
    }
    if (next === undefined) break;
    if (mode === 'continue') y = next; else x = next;
  }
  return envelope.map(box => ({ ...box, x: x + box.x, y: y + box.y }));
}

/**
 * Where a new card without a position goes (row-collision D5): the first clear spot of the visible canvas in reading
 * order (top-most, then left-most; right-most for `rightToLeft`), so it appears where the person is looking and leaves
 * the middle free. `inView`
 * is false when the view has no room: the card then goes just below the view's first column and the caller brings it
 * into view. Without a view, from the origin.
 */
export function clearSpotInView(size: { width: number; height: number }, view: (RowBox & { rightToLeft?: boolean }) | undefined, obstacles: readonly RowBox[]): { x: number; y: number; inView: boolean } {
  const card: RowItem = { id: 'new', x: 0, y: 0, ...size };
  if (!view) { const [spot] = placeRow([card], { x: 0, y: 0 }, obstacles, 'continue'); return { x: spot!.x, y: spot!.y, inView: false }; }
  const left = Math.round(view.x), right = view.x + view.width - size.width, bottom = view.y + view.height, top = Math.round(view.y);
  // Candidate columns: a grid from the left edge, the right edge, and just beside each card in view.
  const columns = new Set<number>();
  for (let x = left; x <= right; x += size.width + COLUMN_GAP) columns.add(x);
  if (right >= left) columns.add(Math.round(right));
  for (const box of obstacles) if (boxesOverlap(box, view)) for (const x of [box.x + box.width + COLUMN_GAP, box.x - COLUMN_GAP - size.width]) if (x >= left && x <= right) columns.add(Math.round(x));
  let best: { x: number; y: number } | undefined;
  for (const x of columns) {
    const [spot] = placeRow([card], { x, y: top }, obstacles, 'continue');
    const nearer = (a: number, b: number) => view.rightToLeft ? a > b : a < b;
    if (spot!.y + size.height <= bottom && (!best || spot!.y < best.y || spot!.y === best.y && nearer(spot!.x, best.x))) best = { x: spot!.x, y: spot!.y };
  }
  if (best) return { ...best, inView: true };
  const [spot] = placeRow([card], { x: left, y: top }, obstacles, 'continue');
  return { x: spot!.x, y: spot!.y, inView: false };
}

/** Pairs of shown boxes that intersect; a group box never collides with the cards it contains. */
export function overlappingPairs(boxes: ReadonlyArray<RowItem & { parentId?: string }>): Array<[string, string]> {
  const parents = new Map(boxes.flatMap(box => box.parentId ? [[box.id, box.parentId] as const] : []));
  const within = (child: string, ancestor: string) => { for (let id = parents.get(child), depth = 0; id && depth <= boxes.length; id = parents.get(id), depth++) if (id === ancestor) return true; return false; };
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i]!, b = boxes[j]!;
    if (!within(a.id, b.id) && !within(b.id, a.id) && boxesOverlap(a, b)) pairs.push([a.id, b.id]);
  }
  return pairs;
}

/** Throws when any two shown boxes intersect (tests and e2e use the same rule). */
export function assertNoOverlap(boxes: ReadonlyArray<RowItem & { parentId?: string }>): void {
  const pairs = overlappingPairs(boxes);
  if (pairs.length) throw new Error(`Overlapping cards: ${pairs.map(pair => pair.join(' × ')).join(', ')}`);
}
