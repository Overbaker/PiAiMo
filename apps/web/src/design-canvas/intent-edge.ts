// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { intentEdgeText } from './intent-edge.text.js';
import { createElement as h, Fragment } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type Edge, type EdgeProps } from '@xyflow/react';
import type { IntentLinkState } from './intent-links.js';

export type IntentEdgeData = { kind: 'references'; state: IntentLinkState | 'pending'; label: string; showLabel?: boolean; open?: (x: number, y: number) => void };
export type IntentEdgeType = Edge<IntentEdgeData, 'intent'>;

/** An intent link: a labelled curve whose label opens its editor. Suggestions and pending links are dashed; stale links use the attention color. */
export function IntentEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, data }: EdgeProps<IntentEdgeType>) {
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const state = data?.state ?? 'confirmed';
  return h(Fragment, {},
    h(BaseEdge, { id, path, className: `intent-edge is-${state}`, ...(markerEnd ? { markerEnd } : {}) }),
    data?.showLabel !== false && h(EdgeLabelRenderer, { children: h('button', {
        type: 'button', className: `intent-edge-label is-${state} nodrag nopan`, 'aria-label': intentEdgeText.editPurpose(data?.label ?? ''),
        style: { transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` },
        onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
          event.stopPropagation();
          // Keyboard activation reports no pointer position, so the editor opens at the label itself.
          const box = event.currentTarget.getBoundingClientRect();
          data?.open?.(event.detail ? event.clientX : box.left + box.width / 2, event.detail ? event.clientY : box.bottom);
        },
      }, data?.label ?? '') }));
}
