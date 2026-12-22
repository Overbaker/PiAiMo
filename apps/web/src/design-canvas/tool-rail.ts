// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { toolRailText } from './tool-rail.text.js';
import { createElement as h, useRef, type ReactNode } from 'react';
import { Icon } from '../ui/icon.js';
import { Tooltip } from '../ui/tooltip.js';
import { availableTools, captureToolState, toolSpec, type CanvasTool } from './canvas-tools.js';

export interface CaptureToolAction {
  sourceCount: number;
  busy: boolean;
  disabled?: boolean;
  onClick(button: HTMLButtonElement): void;
}

export function CaptureToolButton({ action }: { action: CaptureToolAction }) {
  const spec = captureToolState(action.sourceCount, action.busy);
  return h(Tooltip, { content: spec.title },
    h('span', { title: spec.title, className: 'inline-flex' },
      h('button', {
        type: 'button', className: 'canvas-tool-btn', 'data-action': 'view-capture',
        title: spec.title, 'aria-label': spec.label, 'aria-busy': action.busy,
        'aria-haspopup': spec.hasMenu ? 'menu' : undefined,
        disabled: spec.disabled || action.disabled,
        onClick: (event: React.MouseEvent<HTMLButtonElement>) => action.onClick(event.currentTarget),
      }, h(Icon, { name: spec.icon, size: 20, className: action.busy ? 'animate-spin' : undefined }))));
}

/**
 * The vertical tool rail on the canvas's left edge: one icon button per tool (tooltip with its
 * shortcut, pressed state for the active one), the selected-card count, and the active tool's hint.
 * Arrow keys move between the buttons, so the rail never passes them on to nudge the selection.
 */
export function ToolRail({ tool, inWorkflow, selectedCount, onTool, options, capture }: { tool: CanvasTool; inWorkflow: boolean; selectedCount: number; onTool(tool: CanvasTool): void; options?: ReactNode; capture?: CaptureToolAction }) {
  const rail = useRef<HTMLDivElement>(null);
  const move = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : event.key === 'Home' ? -Infinity : event.key === 'End' ? Infinity : 0;
    if (!step) return;
    event.preventDefault();
    const buttons = [...(rail.current?.querySelectorAll<HTMLButtonElement>('button[data-tool]:not(:disabled), button[data-action]:not(:disabled)') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = step === -Infinity ? 0 : step === Infinity ? buttons.length - 1 : (Math.max(at, 0) + step + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };
  const active = toolSpec(tool);
  return h('div', { className: 'canvas-tool-rail-host nodrag' },
    h('div', { ref: rail, className: 'canvas-tool-rail', role: 'toolbar', 'aria-label': toolRailText.tools, 'aria-orientation': 'vertical', onKeyDown: move },
      ...availableTools(inWorkflow).map(spec => h(Tooltip, { key: spec.tool, content: toolRailText.tooltip(spec.label, spec.key) },
        h('button', {
          type: 'button', className: `canvas-tool-btn ${spec.tool === tool ? 'is-active' : ''}`, 'data-tool': spec.tool,
          'aria-label': spec.label, 'aria-pressed': spec.tool === tool, 'aria-keyshortcuts': spec.key,
          onClick: () => onTool(spec.tool),
        }, h(Icon, { name: spec.icon, size: 20 })))),
      !inWorkflow && capture && h(CaptureToolButton, { action: capture }),
      selectedCount > 0 && h('span', { className: 'canvas-tool-count', role: 'status', 'aria-label': toolRailText.selected(selectedCount), title: toolRailText.selected(selectedCount) }, selectedCount),
    ),
    tool !== 'select' && h('div', { className: 'canvas-tool-aside' },
      h('p', { className: 'canvas-tool-hint', role: 'status' }, h('strong', {}, active.label), toolRailText.hint(active.hint)),
      options),
  );
}

/** Actions on a multi-card selection, beside the rail: Group, Remove from task area and Clear selection. */
export function MultiSelectionPanel({ count, reference, group, groupReason, remove, clear }: { count: number; reference?: () => void; group: () => void; groupReason?: string; remove?: () => void; clear(): void }) {
  return h('section', { className: 'design-multi-selection nodrag', role: 'toolbar', 'aria-label': toolRailText.selectionActions },
    h('strong', {}, toolRailText.selected(count)),
    h('small', {}, toolRailText.moveHint),
    h('div', { className: 'design-multi-selection-actions' },
      reference && h('button', { type: 'button', onClick: reference }, toolRailText.setInput),
      h('button', { type: 'button', disabled: !!groupReason, title: groupReason, onClick: group }, toolRailText.group),
      remove && h('button', { type: 'button', onClick: remove }, toolRailText.remove),
      h('button', { type: 'button', onClick: clear }, toolRailText.clear),
    ),
    groupReason && h('small', { role: 'status' }, groupReason),
  );
}
