// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h, type ReactElement } from 'react';
import type { ApiClient } from './api.js';
import { DesignCanvasController, type CanvasIntegration } from './design-canvas/controller.js';
import { Workspace } from './design-canvas/root.js';
import { TooltipProvider } from './ui/tooltip.js';

export interface CanvasView { controller: DesignCanvasController; element: ReactElement }

/** The design canvas as an element for the shared app root; it mirrors mountDesignCanvas without owning a root. */
export function createCanvasView(api: ApiClient, projectId: string, boardId: string, integration: CanvasIntegration = {}): CanvasView {
  for (const name of ['design-canvas-vendor', 'design-canvas']) if (!document.querySelector(`link[data-design-style="${name}"]`)) {
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = `/${name}.css`; link.dataset.designStyle = name; document.head.append(link);
  }
  const controller = new DesignCanvasController(api, projectId, boardId, integration);
  return { controller, element: h(TooltipProvider, { children: h(Workspace, { controller }) }) };
}
