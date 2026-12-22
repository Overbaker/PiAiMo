// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, Fragment } from 'react';
import { BaseEdge, getBezierPath, type EdgeProps } from '@xyflow/react';

/** The browser sizes relation labels without one synchronous SVG getBBox/read +
 * React state update per label whenever a workflow layer mounts. */
export function RelationEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition,
  markerStart, markerEnd, style, interactionWidth, label, labelStyle, labelShowBg = true,
  labelBgStyle, labelBgPadding = [2, 4], labelBgBorderRadius = 2, data }: EdgeProps) {
  const [path, x, y] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return h(Fragment, {},
    h(BaseEdge, { id, path, markerStart, markerEnd, style, interactionWidth }),
    label && h('foreignObject', { x, y, width: 1, height: 1, overflow: 'visible', className: 'react-flow__edge-textwrapper' },
      h('div', { className: 'react-flow__edge-text', style: {
        display: 'inline-block', whiteSpace: 'nowrap', transform: 'translate(-50%, -50%)',
        color: labelStyle?.fill ?? (data?.kind === 'lineage' ? style?.stroke : undefined) ?? 'var(--xy-edge-label-color, var(--xy-edge-label-color-default))',
        ...(labelShowBg ? { background: labelBgStyle?.fill ?? 'var(--xy-edge-label-background-color, var(--xy-edge-label-background-color-default))',
          padding: `${labelBgPadding[1]}px ${labelBgPadding[0]}px`, borderRadius: labelBgBorderRadius } : {}),
        ...labelStyle,
      } }, label)),
  );
}
