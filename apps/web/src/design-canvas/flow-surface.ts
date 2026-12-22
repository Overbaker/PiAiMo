// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow } from '@xyflow/react';
import type { Node, ReactFlowProps, XYPosition } from '@xyflow/react';
import { dragScope } from './selection.js';

/**
 * Gesture coordinates are ephemeral presentation state, never workflow/run state. A drag moves every
 * card in its scope (all selected cards, or only the grabbed one); the drag handlers receive exactly
 * those cards, so one drop can be saved as one edit.
 */
export function FlowSurface<NodeType extends Node>(props: ReactFlowProps<NodeType>) {
  const [positions, setPositions] = useState<Record<string, XYPosition>>({});
  const frame = useRef<number | undefined>(undefined);
  const pending = useRef<Record<string, XYPosition> | undefined>(undefined);
  const scope = useRef<Set<string> | undefined>(undefined);
  useEffect(() => () => { if (frame.current !== undefined) cancelAnimationFrame(frame.current); }, []);
  useEffect(() => {
    const authoritative = new Map(props.nodes?.map(node => [node.id, node.position]));
    setPositions(previous => {
      const next = { ...previous }; let changed = false;
      for (const [id, position] of Object.entries(previous)) {
        const saved = authoritative.get(id);
        if (!saved || saved.x === position.x && saved.y === position.y) { delete next[id]; changed = true; }
      }
      return changed ? next : previous;
    });
  }, [props.nodes]);
  const nodes = useMemo(() => props.nodes?.map(node => positions[node.id] ? { ...node, position: positions[node.id]! } : node), [props.nodes, positions]);
  // React Flow gathers drag items from the selection it was last given, which may predate this press.
  const inScope = (node: NodeType, dragged: NodeType[]): NodeType[] => { const ids = scope.current ?? new Set([node.id]); return dragged.filter(value => ids.has(value.id)); };
  const place = (moved: NodeType[]): Record<string, XYPosition> => Object.fromEntries(moved.map(value => [value.id, { ...value.position }]));
  return h(ReactFlow<NodeType>, {
    ...props, nodes,
    onNodeDragStart: (event, node, dragged) => {
      const wasSelected = !!props.nodes?.find(value => value.id === node.id)?.selected;
      const additive = event.shiftKey || event.metaKey || event.ctrlKey;
      scope.current = new Set(dragScope(node.id, wasSelected, additive, dragged.map(value => value.id)));
      props.onNodeDragStart?.(event, node, inScope(node, dragged));
    },
    onNodeDrag: (event, node, dragged) => {
      const moved = inScope(node, dragged);
      pending.current = { ...pending.current, ...place(moved) };
      if (frame.current === undefined) frame.current = requestAnimationFrame(() => {
        frame.current = undefined; const next = pending.current; pending.current = undefined;
        if (next) setPositions(previous => ({ ...previous, ...next }));
      });
      props.onNodeDrag?.(event, node, moved);
    },
    onNodeDragStop: (event, node, dragged) => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined; pending.current = undefined;
      const moved = inScope(node, dragged); scope.current = undefined;
      setPositions(previous => ({ ...previous, ...place(moved) }));
      props.onNodeDragStop?.(event, node, moved);
    },
  });
}
