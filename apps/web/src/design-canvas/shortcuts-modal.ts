// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { shortcutsModalText } from './shortcuts-modal.text.js';
import { createElement as h } from 'react';
import { Dialog, DialogContent } from '../ui/dialog.js';
import { MODIFIER_LABEL, ALT_LABEL, SHIFT_LABEL } from './keyboard-shortcuts.js';
import { canvasTools } from './canvas-tools.js';

export interface ShortcutItem {
  keys: string[];
  description: string;
}

export interface ShortcutCategory {
  title: string;
  items: ShortcutItem[];
}

export function getShortcutCategories(): ShortcutCategory[] {
  const mod = MODIFIER_LABEL;
  const alt = ALT_LABEL;
  const shift = SHIFT_LABEL;

  return [
    {
      title: shortcutsModalText.canvasTools,
      items: [
        ...canvasTools.map(tool => ({ keys: [tool.key], description: shortcutsModalText.toolDescription(tool.label, tool.hint) })),
        { keys: ['Esc'], description: shortcutsModalText.selectTool },
      ],
    },
    {
      title: shortcutsModalText.canvasView,
      items: [
        { keys: [shortcutsModalText.space, shortcutsModalText.drag], description: shortcutsModalText.pan },
        { keys: [shortcutsModalText.doubleClick], description: shortcutsModalText.openClose },
        { keys: ['F'], description: shortcutsModalText.focus },
        { keys: [shift, '1'], description: shortcutsModalText.showAll },
        { keys: [mod, '+'], description: shortcutsModalText.zoomIn },
        { keys: [mod, '-'], description: shortcutsModalText.zoomOut },
        { keys: [mod, '0'], description: shortcutsModalText.resetZoom },
        { keys: ['X'], description: shortcutsModalText.connections },
      ],
    },
    {
      title: shortcutsModalText.cards,
      items: [
        { keys: ['I'], description: shortcutsModalText.cardDetails },
        { keys: [shift, 'P'], description: shortcutsModalText.preview },
        { keys: [alt, 'C'], description: shortcutsModalText.useInput },
        { keys: [alt, 'V'], description: shortcutsModalText.compare },
        { keys: [mod, 'C'], description: shortcutsModalText.copy },
        { keys: [mod, 'V'], description: shortcutsModalText.paste },
        { keys: [mod, 'D'], description: shortcutsModalText.duplicate },
        { keys: [shift, shortcutsModalText.click], description: shortcutsModalText.selectMore },
        { keys: [shift, shortcutsModalText.dragBackground], description: shortcutsModalText.boxSelect },
        { keys: ['Delete'], description: shortcutsModalText.remove },
        { keys: ['↑', '↓', '←', '→'], description: shortcutsModalText.nudge },
        { keys: ['Esc'], description: shortcutsModalText.deselect },
      ],
    },
    {
      title: shortcutsModalText.conversationTasks,
      items: [
        { keys: ['/'], description: shortcutsModalText.focusInput },
        { keys: [mod, 'K'], description: shortcutsModalText.focusInput },
        { keys: ['Enter'], description: shortcutsModalText.sendIntent },
        { keys: [shift, 'Enter'], description: shortcutsModalText.newLine },
        { keys: [mod, shift, 'E'], description: shortcutsModalText.export },
      ],
    },
    {
      title: shortcutsModalText.general,
      items: [
        { keys: [mod, 'Z'], description: shortcutsModalText.undo },
        { keys: [mod, shift, 'Z'], description: shortcutsModalText.redo },
        { keys: [mod, 'Y'], description: shortcutsModalText.redo },
        { keys: ['?'], description: shortcutsModalText.openGuide },
      ],
    },
  ];
}

export function ShortcutsModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  return h(Dialog, { open: isOpen, onOpenChange: (open: boolean) => { if (!open) onClose(); } },
    h(DialogContent, { title: shortcutsModalText.title, closeLabel: shortcutsModalText.closeGuide, 'aria-label': shortcutsModalText.guide, size: 'md' },
      h('div', { className: 'stitch-shortcuts-body' },
        ...getShortcutCategories().map(category => h('section', { key: category.title, className: 'stitch-shortcuts-section' },
          h('h4', { className: 'stitch-shortcuts-section-title' }, category.title),
          h('div', { className: 'stitch-shortcuts-list' },
            ...category.items.map((item, index) => h('div', { key: index, className: 'stitch-shortcuts-row' },
              h('span', { className: 'stitch-shortcuts-desc' }, item.description),
              h('div', { className: 'stitch-shortcuts-keys' }, ...item.keys.map((key, keyIndex) => h('kbd', { key: keyIndex, className: 'stitch-shortcut-key' }, key)))))))))));
}
