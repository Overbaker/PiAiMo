// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'react';
import { useNodesInitialized, useReactFlow } from '@xyflow/react';

export interface LinkFocusRequest { scope: string; nodeId: string; epoch: number }

/** One navigation focus, consumed after the viewport and node geometry are ready. */
export function LinkFocus({ request, done }: { request: LinkFocusRequest; done(): void }) {
  const ready = useNodesInitialized({ includeHiddenNodes: true });
  const flow = useReactFlow();
  useEffect(() => {
    if (!ready || !flow.viewportInitialized) return;
    let current = true;
    const frame = requestAnimationFrame(() => {
      if (!flow.getNode(request.nodeId)) { done(); return; }
      void flow.fitView({ nodes: [{ id: request.nodeId }], includeHiddenNodes: true, maxZoom: 1, padding: .3 }).then(() => { if (current) done(); });
    });
    return () => { current = false; cancelAnimationFrame(frame); };
  }, [ready, flow, request]);
  return null;
}
