// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { frozenWorkspaceText } from './frozen-workspace.text.js';
import { createElement as h, type ReactNode } from 'react';
import type { DesignCanvasController } from './controller.js';

export function FrozenWorkspace({ controller, frozen, children }: { controller: DesignCanvasController; frozen: boolean; children: ReactNode }) {
  if (!frozen) return children;
  return h('fieldset', { disabled: true, className: 'frozen-workspace' },
    h('legend', { className: 'frozen-conversation-banner' },
      h('span', { role: 'status' }, controller.conversationFor()?.unavailable ?? frozenWorkspaceText.readOnly),
      h('button', { type: 'button', onClick: controller.integration.onBackToProjects }, frozenWorkspaceText.back),
      h('select', { 'aria-label': frozenWorkspaceText.browse, value: controller.active?.areaId ?? '', onChange: (event: React.ChangeEvent<HTMLSelectElement>) => controller.selectArea(event.target.value) }, ...controller.state.areas.map(area => h('option', { key: area.areaId, value: area.areaId }, area.title)))),
    children);
}
