// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { autoLayoutText } from './auto-layout.text.js';
export interface LayoutNode { id: string; width: number; height: number }
export interface LayoutEdge { id: string; source: string; target: string }
export interface LayoutPosition { id: string; x: number; y: number }

/** A bounded worker job computes geometry only; caller retains revision and undo ownership. */
export async function calculateLayout(nodes: LayoutNode[], edges: LayoutEdge[]): Promise<LayoutPosition[]> {
  if (nodes.length > 500 || edges.length > 1000) throw new Error(autoLayoutText.foldFlows);
  if (!nodes.length) return [];
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
  const engine = new (ELK as unknown as { new(options: { workerFactory: () => Worker }): import('elkjs/lib/elk-api.js').ELK })({ workerFactory: () => new Worker('/elk-layout-engine.js') });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      engine.layout({ id: 'root', layoutOptions: { 'elk.algorithm': 'layered', 'elk.direction': 'DOWN', 'elk.spacing.nodeNode': '30', 'elk.layered.spacing.nodeNodeBetweenLayers': '60' }, children: nodes, edges: edges.map(edge => ({ id: edge.id, sources: [edge.source], targets: [edge.target] })) }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(autoLayoutText.timeout)), 5000); }),
    ]);
    return (result.children ?? []).map(node => ({ id: node.id, x: node.x ?? 0, y: node.y ?? 0 }));
  } finally { clearTimeout(timer); engine.terminateWorker(); }
}

export interface LayoutCandidate { id: string; position: { x: number; y: number }; width: number; height: number; /** Saved or being dragged by the user: layout never moves it. */ placed: boolean }
export interface LocalLayoutPlan { nodes: LayoutNode[]; edges: LayoutEdge[]; origin: { x: number; y: number }; scope: 'selection' | 'unplaced' }
const GAP = 60;

/**
 * Chooses the nodes one on-demand layout may move. Only nodes without a user position are candidates.
 * With a selection the job is local: the unplaced nodes reachable from the selected node through other
 * unplaced nodes, set out beside it. Everything else keeps its position.
 */
export function planLocalLayout(candidates: LayoutCandidate[], edges: LayoutEdge[], selectedId?: string): LocalLayoutPlan | undefined {
  const byId = new Map(candidates.map(node => [node.id, node]));
  const free = new Set(candidates.filter(node => !node.placed).map(node => node.id));
  const selected = selectedId ? byId.get(selectedId) : undefined;
  let chosen = free;
  if (selected) {
    const neighbours = new Map<string, string[]>();
    for (const edge of edges) {
      if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
      neighbours.set(edge.source, [...neighbours.get(edge.source) ?? [], edge.target]);
      neighbours.set(edge.target, [...neighbours.get(edge.target) ?? [], edge.source]);
    }
    chosen = new Set(free.has(selected.id) ? [selected.id] : []);
    const queue = [selected.id], seen = new Set(queue);
    while (queue.length) for (const next of neighbours.get(queue.shift()!) ?? []) {
      if (seen.has(next) || !free.has(next)) continue;
      seen.add(next); chosen.add(next); queue.push(next);
    }
  }
  if (!chosen.size) return undefined;
  const placed = candidates.filter(node => node.placed);
  const origin = selected?.placed
    ? { x: selected.position.x, y: selected.position.y + selected.height + GAP }
    : { x: 0, y: placed.reduce((bottom, node) => Math.max(bottom, node.position.y + node.height + GAP), 0) };
  return {
    nodes: candidates.filter(node => chosen.has(node.id)).map(node => ({ id: node.id, width: node.width, height: node.height })),
    edges: edges.filter(edge => chosen.has(edge.source) && chosen.has(edge.target)),
    origin, scope: selected ? 'selection' : 'unplaced',
  };
}

/** Positions for the planned nodes only; a worker reply naming any other node is ignored. */
export function placeLayout(plan: LocalLayoutPlan, positions: LayoutPosition[]): Array<{ instanceId: string; position: { x: number; y: number } }> {
  const allowed = new Set(plan.nodes.map(node => node.id));
  return positions.filter(value => allowed.has(value.id)).map(value => ({ instanceId: value.id, position: { x: plan.origin.x + value.x, y: plan.origin.y + value.y } }));
}
