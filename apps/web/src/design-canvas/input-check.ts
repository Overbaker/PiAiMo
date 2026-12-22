// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createElement as h } from 'react';

/** Whether a card is part of this run's input, and the one action that flips it. */
export interface InputToggle { checked: boolean; label: string; toggle(): void }

/**
 * The tick at a card's top-left corner: checked while the card is an input of the next run. It replaces the
 * separate "Use as input / Remove input" buttons; opening is a double-click and every other action is on the right-click menu.
 */
export function InputCheck({ input }: { input: InputToggle }) {
  return h('button', {
    type: 'button', role: 'checkbox', 'aria-checked': input.checked, className: `card-input-check nodrag nopan${input.checked ? ' is-checked' : ''}`,
    'aria-label': input.label, title: input.label,
    onClick: (event: React.MouseEvent) => { event.stopPropagation(); input.toggle(); },
    onDoubleClick: (event: React.MouseEvent) => event.stopPropagation(),
    onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
  }, h('svg', { viewBox: '0 0 16 16', width: 12, height: 12, 'aria-hidden': true }, h('path', { d: 'M3.5 8.5l3 3 6-7', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' })));
}
