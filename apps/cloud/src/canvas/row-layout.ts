/** Browser-safe geometry: all boxes must already be in absolute canvas coordinates. */
export interface RowBox { x: number; y: number; width: number; height: number }

/** A new column clears every occupied row, including wide primary cards, with the normal 30-unit gap. */
export function nextRowColumn(boxes: readonly RowBox[], minimum = 0, gap = 30): number {
  return boxes.reduce((right, box) => Math.max(right, box.x + box.width + gap), minimum);
}
